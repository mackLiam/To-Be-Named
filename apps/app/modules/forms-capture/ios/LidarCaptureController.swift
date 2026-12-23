import ARKit
import CoreImage
import ExpoModulesCore
import SceneKit
import UIKit

/*
 LiDAR shin scan: ARKit scene depth recorded while the phone moves round the leg,
 written as a capture.json v3 bundle (docs/SCAN-V3-PLAN.md 5.5) the pipeline
 fuses itself. Rules live in LidarSweepLogic.swift. Captured surface is painted
 on the leg live, so the person can see what is still missing.

 DEBUG builds also keep the whole recording (depth, poses, small photos) under
 Documents/lidar-raw for tuning. Body data: never in release builds, never uploaded.
*/
@MainActor
final class LidarCaptureController: UIViewController, ARSessionDelegate {
  private enum Phase { case aim, recording }

  private struct Snapshot {
    let width: Int
    let height: Int
    let depthMM: [UInt16]
    let confidence: [UInt8]
    let transform: simd_float4x4
    /// fx, fy, cx, cy at the depth map's size.
    let intrinsics: SIMD4<Float>
    let timestamp: TimeInterval

    /// World point of a depth pixel; nil when there is no confident depth.
    func world(_ u: Int, _ v: Int, minConfidence: UInt8 = 2) -> SIMD3<Float>? {
      let i = v * width + u
      guard depthMM[i] > 0, confidence[i] >= minConfidence else { return nil }
      let z = Float(depthMM[i]) / 1000
      let p = SIMD4<Float>(
        (Float(u) - intrinsics.z) / intrinsics.x * z, -(Float(v) - intrinsics.w) / intrinsics.y * z,
        -z, 1)
      let w = transform * p
      return SIMD3(w.x, w.y, w.z)
    }
  }

  static var isSupported: Bool {
    ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth)
  }

  private let arView = ARSCNView()
  private let messageLabel = UILabel()
  private let messagePanel = UIView()
  private let progressBar = UIProgressView(progressViewStyle: .bar)
  private let cancelButton = UIButton(type: .system)
  private let mainButton = UIButton(type: .system)
  private let haptic = UIImpactFeedbackGenerator(style: .light)

  private let writer = DispatchQueue(label: "forms.lidar.writer")
  private let sessionId = UUID().uuidString
  private let sessionDir: URL
  private var promise: Promise?
  private var finished = false
  private var writeFailed = false
  private var previousIdleTimerDisabled = false

  private var phase: Phase = .aim
  private var sweep = LidarSweep()
  private var aim: SIMD3<Float>?
  private var leg = SIMD3<Float>.zero
  private var floorY: Float?
  private var images: [[String: Any]] = []
  private var nextId = 0
  private var lastCamera: (SIMD3<Float>, TimeInterval)?
  private var speed: Float = 0
  #if DEBUG
    private var raw: LidarRawRecorder?
  #endif

  init() {
    let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    sessionDir = documents.appendingPathComponent("captures/\(sessionId)", isDirectory: true)
    super.init(nibName: nil, bundle: nil)
    modalPresentationStyle = .fullScreen
    modalTransitionStyle = .crossDissolve
  }

  required init?(coder: NSCoder) { nil }

  func start(promise: Promise) {
    self.promise = promise
    Task { @MainActor in
      guard await AVCaptureDevice.requestAccess(for: .video) else {
        self.settle { $0.reject(CaptureCameraDeniedException()) }
        return
      }
      guard self.promise != nil else { return }
      guard let root = PhotoCaptureController.topViewController() else {
        self.settle { $0.reject(CaptureUnknownException("no view controller available to present capture UI")) }
        return
      }
      do {
        for dir in ["masks", "depth", "depth_conf"] {
          try FileManager.default.createDirectory(
            at: self.sessionDir.appendingPathComponent(dir), withIntermediateDirectories: true)
        }
      } catch {
        self.settle { $0.reject(CaptureWriteFailedException("could not create session directory")) }
        return
      }
      root.present(self, animated: true)
    }
  }

  func cancel() { teardown(deleteFiles: true) { $0.reject(CaptureCancelledException()) } }

  override func viewDidLoad() {
    super.viewDidLoad()
    buildOverlay()
    previousIdleTimerDisabled = UIApplication.shared.isIdleTimerDisabled
    UIApplication.shared.isIdleTimerDisabled = true
    arView.automaticallyUpdatesLighting = false
    arView.session.delegate = self
    let configuration = ARWorldTrackingConfiguration()
    configuration.planeDetection = [.horizontal]
    configuration.frameSemantics = .sceneDepth
    arView.session.run(configuration, options: [.resetTracking, .removeExistingAnchors])
  }

  // The session has no delegateQueue, so ARKit calls these on the main queue.
  nonisolated func session(_ session: ARSession, didUpdate frame: ARFrame) {
    MainActor.assumeIsolated { handle(frame) }
  }

  nonisolated func session(_ session: ARSession, didFailWithError error: Error) {
    let denied = (error as? ARError)?.code == .cameraUnauthorized
    let reason = error.localizedDescription
    MainActor.assumeIsolated {
      teardown(deleteFiles: true) {
        if denied {
          $0.reject(CaptureCameraDeniedException())
        } else {
          $0.reject(CaptureUnknownException("camera session failed: \(reason)"))
        }
      }
    }
  }

  // MARK: - Frames

  private func handle(_ frame: ARFrame) {
    guard !finished, let shot = Self.snapshot(frame) else { return }
    let now = frame.timestamp
    let t = frame.camera.transform.columns.3
    let camera = SIMD3<Float>(t.x, t.y, t.z)
    if let (p, at) = lastCamera, now > at {
      speed += (simd_distance(camera, p) / Float(now - at) - speed) * 0.2
    }
    lastCamera = (camera, now)
    let tracking: Bool
    if case .normal = frame.camera.trackingState { tracking = true } else { tracking = false }
    let hit = Self.centerPoint(shot)
    noteFloor(frame.anchors, below: hit ?? camera)

    switch phase {
    case .aim:
      let high = hit.map { p in floorY.map { p.y - $0 > LidarTuning.minAimAboveFloorM } ?? true } ?? false
      let hint = LidarSweep.hint(
        tracking: tracking, legInView: high, distance: hit.map { simd_distance($0, camera) }, speed: 0)
      aim = hint == nil ? hit : nil
      show(hint?.text ?? "That's the spot. Tap Start.")
      style(mainButton, title: "Start", filled: true, enabled: aim != nil)
    case .recording:
      #if DEBUG
        raw?.offer(
          depthMM: shot.depthMM, confidence: shot.confidence, width: shot.width, height: shot.height,
          transform: shot.transform, intrinsics: shot.intrinsics, timestamp: now, image: frame.capturedImage)
      #endif
      let hint = LidarSweep.hint(
        tracking: tracking, legInView: legInView(shot), distance: simd_distance(leg, camera), speed: speed)
      if hint == nil, nextId < 1000, sweep.offer(camera: camera, leg: leg, now: now) { keep(shot) }
      progressBar.setProgress(sweep.progress, animated: true)
      show(sweep.message(hint: hint))
      style(mainButton, title: "Done", filled: sweep.canFinish, enabled: sweep.canFinish)
      if sweep.shouldStop(now: now) { finish(early: false) }
    }
  }

  /// The leg point must project inside the middle of the depth map.
  private func legInView(_ shot: Snapshot) -> Bool {
    let p = shot.transform.inverse * SIMD4<Float>(leg, 1)
    guard p.z < -0.05 else { return false }
    let u = shot.intrinsics.z + shot.intrinsics.x * p.x / -p.z
    let v = shot.intrinsics.w - shot.intrinsics.y * p.y / -p.z
    let w = Float(shot.width), h = Float(shot.height)
    return u > w * 0.12 && u < w * 0.88 && v > h * 0.12 && v < h * 0.88
  }

  private func keep(_ shot: Snapshot) {
    if let replaced = sweep.replaced, let old = images.remove(at: replaced)["id"] as? String {
      let dir = sessionDir
      writer.async {
        for kind in ["masks", "depth", "depth_conf"] {
          try? FileManager.default.removeItem(at: dir.appendingPathComponent("\(kind)/\(old).png"))
        }
      }
    }
    let id = String(format: "%03d", nextId)
    nextId += 1
    let m = shot.transform
    let columns = [m.columns.0, m.columns.1, m.columns.2, m.columns.3]
    let k = shot.intrinsics
    images.append([
      "id": id, "photo": NSNull(), "mask": "\(id).png", "depth": "\(id).png",
      "depth_confidence": "\(id).png", "timestamp": shot.timestamp,
      "camera_to_world": columns.flatMap { [Double($0.x), Double($0.y), Double($0.z), Double($0.w)] },
      "intrinsics": [Double(k.x), Double(k.y), Double(k.z), Double(k.w)],
      "width": shot.width, "height": shot.height, "tracking": "normal",
      "sharpness": 0, "azimuth_rad": 0, "joints": NSNull(),
    ])
    haptic.impactOccurred(intensity: 0.5)
    paint(shot)
    let dir = sessionDir
    writer.async { [weak self] in
      // No leg outline is made here: the server finds the leg in the depth. A
      // full mask also makes its silhouette fallback refuse instead of guess.
      let mask = [UInt8](repeating: 255, count: shot.width * shot.height)
      let ok =
        SilhouetteMasking.writePNG(
          mask, width: shot.width, height: shot.height, to: dir.appendingPathComponent("masks/\(id).png")) != nil
        && SilhouetteMasking.writePNG(
          shot.confidence, width: shot.width, height: shot.height,
          to: dir.appendingPathComponent("depth_conf/\(id).png")) != nil
        && Self.writeDepthPNG(shot, to: dir.appendingPathComponent("depth/\(id).png"))
      if !ok { Task { @MainActor in self?.writeFailed = true } }
    }
  }

  /// Paint the captured surface round the leg point.
  private func paint(_ shot: Snapshot) {
    var points: [SCNVector3] = []
    for v in stride(from: 0, to: shot.height, by: 2) {
      for u in stride(from: 0, to: shot.width, by: 2) {
        guard let p = shot.world(u, v) else { continue }
        let d = p - leg
        guard simd_length(SIMD2(d.x, d.z)) < 0.2, abs(d.y) < 0.3 else { continue }
        if let floorY, p.y - floorY < 0.03 { continue }
        points.append(SCNVector3(p.x, p.y, p.z))
      }
    }
    guard !points.isEmpty else { return }
    let element = SCNGeometryElement(
      data: nil, primitiveType: .point, primitiveCount: points.count, bytesPerIndex: 0)
    element.pointSize = 5
    element.minimumPointScreenSpaceRadius = 2
    element.maximumPointScreenSpaceRadius = 6
    let geometry = SCNGeometry(sources: [SCNGeometrySource(vertices: points)], elements: [element])
    let material = SCNMaterial()
    material.lightingModel = .constant
    // Card yellow, the brand color (src/theme/tokens.ts).
    material.diffuse.contents = UIColor(red: 0xED / 255, green: 0xD2 / 255, blue: 0x7A / 255, alpha: 0.85)
    geometry.materials = [material]
    arView.scene.rootNode.addChildNode(SCNNode(geometry: geometry))
  }

  /// Lowest horizontal plane under the leg.
  private func noteFloor(_ anchors: [ARAnchor], below point: SIMD3<Float>) {
    let ys = anchors.compactMap { anchor -> Float? in
      guard let plane = anchor as? ARPlaneAnchor, plane.alignment == .horizontal else { return nil }
      let y = (plane.transform * SIMD4<Float>(plane.center, 1)).y
      return y < point.y ? y : nil
    }
    if let y = ys.min() { floorY = y }
  }

  private static func centerPoint(_ shot: Snapshot) -> SIMD3<Float>? {
    let r = 6
    var hits: [SIMD3<Float>] = []
    for v in (shot.height / 2 - r)...(shot.height / 2 + r) {
      for u in (shot.width / 2 - r)...(shot.width / 2 + r) {
        if let p = shot.world(u, v, minConfidence: 1) { hits.append(p) }
      }
    }
    guard hits.count > 40 else { return nil }
    let c = shot.transform.columns.3
    let camera = SIMD3<Float>(c.x, c.y, c.z)
    return hits.sorted { simd_distance($0, camera) < simd_distance($1, camera) }[hits.count / 2]
  }

  private static func snapshot(_ frame: ARFrame) -> Snapshot? {
    guard let depth = frame.sceneDepth, let conf = depth.confidenceMap else { return nil }
    let map = depth.depthMap
    let w = CVPixelBufferGetWidth(map), h = CVPixelBufferGetHeight(map)
    guard CVPixelBufferGetWidth(conf) == w, CVPixelBufferGetHeight(conf) == h else { return nil }
    CVPixelBufferLockBaseAddress(map, .readOnly)
    CVPixelBufferLockBaseAddress(conf, .readOnly)
    defer {
      CVPixelBufferUnlockBaseAddress(map, .readOnly)
      CVPixelBufferUnlockBaseAddress(conf, .readOnly)
    }
    guard let db = CVPixelBufferGetBaseAddress(map), let cb = CVPixelBufferGetBaseAddress(conf) else { return nil }
    let dRow = CVPixelBufferGetBytesPerRow(map), cRow = CVPixelBufferGetBytesPerRow(conf)
    var mm = [UInt16](repeating: 0, count: w * h)
    var levels = [UInt8](repeating: 0, count: w * h)
    for y in 0..<h {
      let d = (db + y * dRow).assumingMemoryBound(to: Float32.self)
      let c = (cb + y * cRow).assumingMemoryBound(to: UInt8.self)
      for x in 0..<w {
        let v = d[x] * 1000
        if v.isFinite, v > 0, v < 65535 { mm[y * w + x] = UInt16(v.rounded()) }
        levels[y * w + x] = min(2, c[x])
      }
    }
    // Pixel centers sit at integer coordinates in both images, as in the
    // pipeline's depth_intrinsics, hence the half pixel shifts.
    let k = frame.camera.intrinsics, size = frame.camera.imageResolution
    let sx = Float(w) / Float(size.width), sy = Float(h) / Float(size.height)
    return Snapshot(
      width: w, height: h, depthMM: mm, confidence: levels, transform: frame.camera.transform,
      intrinsics: SIMD4(
        k[0][0] * sx, k[1][1] * sy, (k[2][0] + 0.5) * sx - 0.5, (k[2][1] + 0.5) * sy - 0.5),
      timestamp: frame.timestamp)
  }

  private nonisolated static func writeDepthPNG(_ shot: Snapshot, to url: URL) -> Bool {
    let data = shot.depthMM.withUnsafeBufferPointer { Data(buffer: $0) }
    let info = CGBitmapInfo(rawValue: CGImageAlphaInfo.none.rawValue | CGBitmapInfo.byteOrder16Little.rawValue)
    guard let provider = CGDataProvider(data: data as CFData),
      let image = CGImage(
        width: shot.width, height: shot.height, bitsPerComponent: 16, bitsPerPixel: 16,
        bytesPerRow: shot.width * 2, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: info,
        provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent),
      let out = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil)
    else { return false }
    CGImageDestinationAddImage(out, image, nil)
    return CGImageDestinationFinalize(out)
  }

  // MARK: - Actions

  @objc private func mainTapped() {
    switch phase {
    case .aim:
      guard let aim, let camera = lastCamera?.0 else { return }
      // The hit is on the skin; the leg's middle is a few centimeters behind it.
      var inward = aim - camera
      inward.y = 0
      leg = simd_length(inward) > 1e-3 ? aim + simd_normalize(inward) * 0.04 : aim
      phase = .recording
      progressBar.isHidden = false
      #if DEBUG
        raw = LidarRawRecorder(sessionId: sessionId)
      #endif
    case .recording:
      if sweep.canFinish { finish(early: sweep.progress < 1) }
    }
  }

  @objc private func cancelTapped() { cancel() }

  private func finish(early: Bool) {
    guard !finished else { return }
    finished = true
    arView.session.pause()
    UINotificationFeedbackGenerator().notificationOccurred(.success)
    show("Saving your scan.")
    mainButton.isHidden = true
    cancelButton.isHidden = true
    #if DEBUG
      raw?.close()
    #endif
    let front = sweep.frontAzimuth
    for i in images.indices {
      let a = LidarSweep.azimuth(sweep.directions[i]) - front
      images[i]["azimuth_rad"] = Double(atan2(sin(a), cos(a)))
    }
    let manifest: [String: Any] = [
      "format": "forms.photo-capture", "version": 3, "method": "sweep",
      "device": [
        "model": PhotoCaptureController.deviceModel(), "os": UIDevice.current.systemVersion, "lidar": true,
      ] as [String: Any],
      "floor_y": floorY.map { Double($0) } ?? NSNull(),
      "capture": [
        "mode": sweep.mode, "anchor_world": [Double(leg.x), Double(leg.y), Double(leg.z)],
        "front_azimuth_rad": Double(front), "coverage": Double(sweep.progress), "finished_early": early,
      ] as [String: Any],
      "images": images,
    ]
    let url = sessionDir.appendingPathComponent("capture.json")
    let result: [String: Any] = [
      "method": "lidar", "sessionId": sessionId, "bundleDir": sessionDir.path, "manifestPath": url.path,
      "imageCount": images.count, "coverage": Double(sweep.progress), "mode": sweep.mode,
      "finishedEarly": early, "floorFound": floorY != nil,
    ]
    let data = try? JSONSerialization.data(withJSONObject: manifest)
    // Behind every pending frame on the serial queue, so the bundle is complete.
    writer.async {
      let wrote = data.map { (try? $0.write(to: url, options: .atomic)) != nil } ?? false
      Task { @MainActor in
        let ok = wrote && !self.writeFailed
        self.close(deleteFiles: !ok) {
          if ok {
            $0.resolve(result)
          } else {
            $0.reject(CaptureWriteFailedException("could not write the scan"))
          }
        }
      }
    }
  }

  private func teardown(deleteFiles: Bool, _ body: @escaping (Promise) -> Void) {
    guard !finished else { return }
    finished = true
    arView.session.pause()
    #if DEBUG
      raw?.close()
    #endif
    close(deleteFiles: deleteFiles, body)
  }

  private func close(deleteFiles: Bool, _ body: @escaping (Promise) -> Void) {
    if isViewLoaded { UIApplication.shared.isIdleTimerDisabled = previousIdleTimerDisabled }
    if deleteFiles {
      let dir = sessionDir
      writer.async { try? FileManager.default.removeItem(at: dir) }
    }
    if presentingViewController != nil {
      dismiss(animated: true) { MainActor.assumeIsolated { self.settle(body) } }
    } else {
      settle(body)
    }
  }

  private func settle(_ body: (Promise) -> Void) {
    guard let promise else { return }
    self.promise = nil
    body(promise)
  }

  // MARK: - Overlay

  private func buildOverlay() {
    arView.frame = view.bounds
    arView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(arView)
    messagePanel.backgroundColor = UIColor.black.withAlphaComponent(0.55)
    messagePanel.layer.cornerRadius = 12
    messageLabel.font = .preferredFont(forTextStyle: .headline)
    messageLabel.adjustsFontForContentSizeCategory = true
    messageLabel.textColor = .white
    messageLabel.textAlignment = .center
    messageLabel.numberOfLines = 0
    progressBar.progressTintColor = UIColor(red: 0xED / 255, green: 0xD2 / 255, blue: 0x7A / 255, alpha: 1)
    progressBar.trackTintColor = UIColor.white.withAlphaComponent(0.3)
    progressBar.isHidden = true
    progressBar.accessibilityLabel = "Scan progress"
    style(cancelButton, title: "Cancel", filled: false, enabled: true)
    style(mainButton, title: "Start", filled: true, enabled: false)
    cancelButton.addTarget(self, action: #selector(cancelTapped), for: .touchUpInside)
    mainButton.addTarget(self, action: #selector(mainTapped), for: .touchUpInside)
    for v in [messagePanel, progressBar, cancelButton, mainButton] {
      v.translatesAutoresizingMaskIntoConstraints = false
      view.addSubview(v)
    }
    messageLabel.translatesAutoresizingMaskIntoConstraints = false
    messagePanel.addSubview(messageLabel)
    let g = view.safeAreaLayoutGuide
    NSLayoutConstraint.activate([
      cancelButton.topAnchor.constraint(equalTo: g.topAnchor, constant: 8),
      cancelButton.leadingAnchor.constraint(equalTo: g.leadingAnchor, constant: 16),
      cancelButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
      messagePanel.topAnchor.constraint(equalTo: cancelButton.bottomAnchor, constant: 12),
      messagePanel.leadingAnchor.constraint(equalTo: g.leadingAnchor, constant: 16),
      messagePanel.trailingAnchor.constraint(equalTo: g.trailingAnchor, constant: -16),
      messageLabel.topAnchor.constraint(equalTo: messagePanel.topAnchor, constant: 14),
      messageLabel.bottomAnchor.constraint(equalTo: messagePanel.bottomAnchor, constant: -14),
      messageLabel.leadingAnchor.constraint(equalTo: messagePanel.leadingAnchor, constant: 14),
      messageLabel.trailingAnchor.constraint(equalTo: messagePanel.trailingAnchor, constant: -14),
      progressBar.leadingAnchor.constraint(equalTo: g.leadingAnchor, constant: 16),
      progressBar.trailingAnchor.constraint(equalTo: g.trailingAnchor, constant: -16),
      progressBar.bottomAnchor.constraint(equalTo: mainButton.topAnchor, constant: -16),
      progressBar.heightAnchor.constraint(equalToConstant: 8),
      mainButton.leadingAnchor.constraint(equalTo: g.leadingAnchor, constant: 16),
      mainButton.trailingAnchor.constraint(equalTo: g.trailingAnchor, constant: -16),
      mainButton.bottomAnchor.constraint(equalTo: g.bottomAnchor, constant: -16),
      mainButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 52),
    ])
  }

  private func show(_ text: String) {
    guard messageLabel.text != text else { return }
    messageLabel.text = text
    UIAccessibility.post(notification: .announcement, argument: text)
  }

  private func style(_ button: UIButton, title: String, filled: Bool, enabled: Bool) {
    guard button.configuration?.title != title || button.isEnabled != enabled else { return }
    var c: UIButton.Configuration = filled ? .filled() : .gray()
    c.title = title
    c.cornerStyle = .medium
    c.baseBackgroundColor = filled ? .white : UIColor.black.withAlphaComponent(0.55)
    c.baseForegroundColor = filled ? .black : .white
    button.configuration = c
    button.isEnabled = enabled
  }
}

#if DEBUG
  /// About 10 frames a second: frames.bin holds uint16 depth (mm) then uint8
  /// confidence per frame, frames.jsonl one line of pose per frame, NNNN.jpg a photo.
  private final class LidarRawRecorder {
    private let dir: URL
    private let queue = DispatchQueue(label: "forms.lidar.raw", qos: .utility)
    private let ciContext = CIContext()
    private var bin: FileHandle?
    private var lines: FileHandle?
    private var count = 0
    private var last: TimeInterval = 0
    private var pending = 0
    private let maxFrames = 600

    init?(sessionId: String) {
      let fm = FileManager.default
      let documents = fm.urls(for: .documentDirectory, in: .userDomainMask)[0]
      dir = documents.appendingPathComponent("lidar-raw/\(sessionId)", isDirectory: true)
      guard (try? fm.createDirectory(at: dir, withIntermediateDirectories: true)) != nil else { return nil }
      let b = dir.appendingPathComponent("frames.bin"), l = dir.appendingPathComponent("frames.jsonl")
      fm.createFile(atPath: b.path, contents: nil)
      fm.createFile(atPath: l.path, contents: nil)
      bin = try? FileHandle(forWritingTo: b)
      lines = try? FileHandle(forWritingTo: l)
    }

    /// Main thread only. Drops frames rather than holding ARKit's camera buffers.
    func offer(
      depthMM: [UInt16], confidence: [UInt8], width: Int, height: Int, transform m: simd_float4x4,
      intrinsics k: SIMD4<Float>, timestamp: TimeInterval, image: CVPixelBuffer
    ) {
      guard timestamp - last >= 0.095, pending < 3, count < maxFrames else { return }
      last = timestamp
      let n = count
      count += 1
      pending += 1
      let pose = [m.columns.0, m.columns.1, m.columns.2, m.columns.3].flatMap { [$0.x, $0.y, $0.z, $0.w] }
      let row: [String: Any] = [
        "n": n, "t": timestamp, "w": width, "h": height, "camera_to_world": pose.map(Double.init),
        "intrinsics": [Double(k.x), Double(k.y), Double(k.z), Double(k.w)],
      ]
      queue.async { [self] in
        try? bin?.write(contentsOf: depthMM.withUnsafeBufferPointer { Data(buffer: $0) } + Data(confidence))
        if let line = try? JSONSerialization.data(withJSONObject: row) {
          try? lines?.write(contentsOf: line + Data([10]))
        }
        let scaled = CIImage(cvPixelBuffer: image).transformed(by: CGAffineTransform(scaleX: 0.5, y: 0.5))
        if let space = CGColorSpace(name: CGColorSpace.sRGB) {
          try? ciContext.writeJPEGRepresentation(
            of: scaled, to: dir.appendingPathComponent(String(format: "%04d.jpg", n)), colorSpace: space)
        }
        DispatchQueue.main.async { self.pending -= 1 }
      }
    }

    func close() {
      queue.async { [self] in
        try? bin?.close()
        try? lines?.close()
      }
    }
  }
#endif
