import RealityKit
import SwiftUI

/// Apple's guided capture view plus the controls it does not ship. What to show
/// is decided in ObjectCaptureLogic; this only maps the session onto it.
@available(iOS 17.0, *)
struct ObjectCaptureScreen: View {
  let session: ObjectCaptureSession
  let onCancel: () -> Void
  @State private var detectFailed = false

  var body: some View {
    let prompt = ObjectCaptureLogic.prompt(
      stage: stage, hints: hints, shots: session.numberOfShotsTaken,
      passComplete: session.userCompletedScanPass, detectFailed: detectFailed)
    ZStack {
      ObjectCaptureView(session: session)
        .ignoresSafeArea()
      VStack(spacing: 12) {
        HStack {
          button("Cancel", filled: false, action: onCancel)
          Spacer()
        }
        Text(prompt.message)
          .font(.headline)
          .foregroundStyle(.white)
          .multilineTextAlignment(.center)
          .padding(12)
          .frame(maxWidth: .infinity)
          .background(.black.opacity(0.55), in: RoundedRectangle(cornerRadius: 12))
          .accessibilityAddTraits(.updatesFrequently)
        Spacer()
        HStack(spacing: 12) {
          if let secondary = prompt.secondary {
            button(secondary.title, filled: false) { run(secondary.action) }
              .disabled(!secondary.enabled)
          }
          if let primary = prompt.primary {
            button(primary.title, filled: true) { run(primary.action) }
              .disabled(!primary.enabled)
              .opacity(primary.enabled ? 1 : 0.5)
          }
        }
      }
      .padding(16)
    }
  }

  private var stage: ObjectCaptureStage {
    switch session.state {
    case .initializing: return .starting
    case .ready: return .ready
    case .detecting: return .detecting
    case .capturing: return .capturing
    case .finishing, .completed, .failed: return .finishing
    @unknown default: return .finishing
    }
  }

  private var hints: Set<ObjectCaptureHint> {
    var out = Set<ObjectCaptureHint>()
    for item in session.feedback {
      switch item {
      case .environmentTooDark: out.insert(.tooDark)
      case .environmentLowLight: out.insert(.lowLight)
      case .outOfFieldOfView: out.insert(.outOfView)
      case .movingTooFast: out.insert(.tooFast)
      case .objectTooClose: out.insert(.tooClose)
      case .objectTooFar: out.insert(.tooFar)
      default:
        if #available(iOS 17.4, *), item == .objectNotDetected { out.insert(.notDetected) }
      }
    }
    return out
  }

  private func run(_ action: ObjectCaptureAction) {
    switch action {
    case .detect: detectFailed = !session.startDetecting()
    case .startCapture: session.startCapturing()
    case .resetBox: _ = session.resetDetection()
    case .anotherPass: session.beginNewScanPass()
    case .finish: session.finish()
    }
  }

  private func button(_ title: String, filled: Bool, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(title)
        .font(.body.weight(.semibold))
        .foregroundStyle(filled ? .black : .white)
        .padding(.horizontal, 18)
        .frame(minHeight: 48)
        .background(filled ? .white : .black.opacity(0.55), in: RoundedRectangle(cornerRadius: 12))
    }
  }
}
