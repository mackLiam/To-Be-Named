import AVFoundation
import ExpoModulesCore
import RealityKit
import SwiftUI

/*
 Owns one guided ObjectCaptureSession lifecycle: create the session, point it
 at a fresh session directory inside the app sandbox, present the SwiftUI
 ObjectCaptureView, and resolve the JS promise with the collected images once
 the user finishes (or reject if they cancel).

 Sandbox rule (CLAUDE.md gotcha 5): all files live under the app's Documents
 directory. Nothing is written to shared/App Group/temporary-public locations.
*/
@available(iOS 17.0, *)
@MainActor
final class CaptureSessionController: NSObject {
  private let onStateChange: ([String: Any]) -> Void
  private var session: ObjectCaptureSession?
  private var hostingController: UIViewController?
  private var promise: Promise?
  private let sessionId: String
  private let sessionDir: URL
  private let imagesDir: URL
  private var previousIdleTimerDisabled = false

  init(onStateChange: @escaping ([String: Any]) -> Void) {
    self.onStateChange = onStateChange
    self.sessionId = UUID().uuidString
    // Per-session folder under Documents. UNVERIFIED: confirm Documents is the
    // right sandbox root vs. Application Support; Documents is user-visible in
    // Files if UIFileSharingEnabled is set (it is not, so this is fine), but
    // Application Support is the more conventional home for app-managed data.
    let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    self.sessionDir = documents.appendingPathComponent("captures/\(sessionId)", isDirectory: true)
    self.imagesDir = sessionDir.appendingPathComponent("images", isDirectory: true)
    super.init()
  }

  /// Create the session and present the guided capture UI.
  func start(promise: Promise) {
    self.promise = promise
    // Without access the session sits in .initializing with a black camera.
    Task { @MainActor in
      guard await AVCaptureDevice.requestAccess(for: .video) else {
        self.settle { $0.reject(CaptureCameraDeniedException()) }
        return
      }
      // cancel() may have settled the promise while the permission prompt was up.
      if self.promise != nil { self.startSession() }
    }
  }

  private func startSession() {
    guard let root = Self.topViewController() else {
      settle { $0.reject(CaptureUnknownException("no view controller available to present capture UI")) }
      return
    }
    let checkpointDir = sessionDir.appendingPathComponent("checkpoint", isDirectory: true)
    do {
      try FileManager.default.createDirectory(at: imagesDir, withIntermediateDirectories: true)
      try FileManager.default.createDirectory(at: checkpointDir, withIntermediateDirectories: true)
    } catch {
      let reason = error.localizedDescription
      settle { $0.reject(CaptureUnknownException("could not create session directory: \(reason)")) }
      return
    }

    let session = ObjectCaptureSession()
    self.session = session
    emit(state: "initializing")

    // UNVERIFIED: ObjectCaptureSession.Configuration options (checkpoint
    // directory, bounding box, over-capture). We start with defaults and only
    // set the images output. Confirm whether a checkpointDirectory is required
    // for PhotogrammetrySession to resume, and whether we want it.
    var configuration = ObjectCaptureSession.Configuration()
    configuration.checkpointDirectory = checkpointDir
    session.start(imagesDirectory: imagesDir, configuration: configuration)

    // CaptureState cases mapped 1:1 from the SDK (initializing, ready,
    // detecting, capturing, finishing, completed, failed(Error)) onto the
    // string states in modules/forms-capture/src/types.ts.
    observeState(session)

    presentCaptureView(for: session, over: root)
  }

  private func observeState(_ session: ObjectCaptureSession) {
    Task { @MainActor [weak self] in
      for await state in session.stateUpdates {
        // A settled promise means cancel() already tore this down.
        guard let self, self.promise != nil else { return }
        switch state {
        case .initializing:
          self.emit(state: "initializing")
        case .ready:
          self.emit(state: "ready")
        case .detecting:
          self.emit(state: "detecting")
        case .capturing:
          self.emit(state: "capturing")
        case .finishing:
          self.emit(state: "finishing")
        case .completed:
          self.emit(state: "completed")
          await self.finish(failure: nil)
          return
        case .failed(let error):
          self.emit(state: "failed", message: error.localizedDescription)
          await self.finish(failure: error)
          return
        @unknown default:
          break
        }
      }
    }
  }

  private func presentCaptureView(for session: ObjectCaptureSession, over root: UIViewController) {
    let screen = ObjectCaptureScreen(session: session, onCancel: { [weak self] in self?.cancel() })
    let hosting = UIHostingController(rootView: screen)
    hosting.modalPresentationStyle = .fullScreen
    hosting.modalTransitionStyle = .crossDissolve
    self.hostingController = hosting
    // A slow circle has no touches, so the phone would dim and lock mid-scan.
    previousIdleTimerDisabled = UIApplication.shared.isIdleTimerDisabled
    UIApplication.shared.isIdleTimerDisabled = true
    root.present(hosting, animated: true)
  }

  /// Settle the JS promise at most once.
  private func settle(_ body: (Promise) -> Void) {
    guard let promise else { return }
    self.promise = nil
    body(promise)
  }

  /// Tear down the UI, then resolve or reject the JS promise.
  private func finish(failure: Error?) async {
    await dismiss()
    // Reconstruction runs next and needs the memory the session holds.
    session = nil

    if let failure {
      settle { $0.reject(CaptureUnknownException("capture session failed: \(failure.localizedDescription)")) }
      return
    }

    let imageCount = (try? FileManager.default.contentsOfDirectory(atPath: imagesDir.path).count) ?? 0
    if imageCount < ObjectCaptureLogic.minimumImages {
      settle { $0.reject(CaptureNoImagesException()) }
      return
    }

    settle {
      $0.resolve([
        "sessionId": sessionId,
        "imageDir": imagesDir.path,
        "imageCount": imageCount,
      ])
    }
  }

  func cancel() {
    // Settle first: session.cancel() also reports .failed, which must not win.
    settle { $0.reject(CaptureCancelledException()) }
    session?.cancel()
    session = nil
    Task { await self.dismiss() }
  }

  private func dismiss() async {
    await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
      guard let hosting = hostingController else {
        continuation.resume()
        return
      }
      UIApplication.shared.isIdleTimerDisabled = previousIdleTimerDisabled
      hosting.dismiss(animated: true) {
        continuation.resume()
      }
    }
    hostingController = nil
  }

  private func emit(state: String, message: String? = nil) {
    var payload: [String: Any] = ["state": state]
    if let message {
      payload["message"] = message
    }
    onStateChange(payload)
  }

  /// Walk from the key window's root to the top-most presented controller.
  /// UNVERIFIED: multi-scene handling. Fine for a single-window app; revisit if
  /// the app ever supports multiple UIWindowScenes.
  private static func topViewController() -> UIViewController? {
    let scenes = UIApplication.shared.connectedScenes
    let windowScene = scenes.first { $0.activationState == .foregroundActive } as? UIWindowScene
    let keyWindow = windowScene?.windows.first { $0.isKeyWindow }
    var top = keyWindow?.rootViewController
    while let presented = top?.presentedViewController {
      top = presented
    }
    return top
  }
}
