import Foundation
import simd

/*
 Pure rules for the LiDAR shin scan: which frames to keep, how complete the scan
 is and what to tell the person holding the phone. Tested on macOS under
 ../logic-tests. One flow for everyone: someone alone covers the front and both
 sides, a helper can keep going round, and the app infers which from the arc.
 Values are UNVERIFIED on real legs: tune them against raw recordings.
*/

enum LidarTuning {
  /// Minimum change of viewing direction between kept frames.
  /// Small on purpose: the leg moves while its owner reaches round it, and the
  /// pipeline follows it from frame to frame. On the first real legs (2026-12-22)
  /// shin widths held within 5 mm with 36 frames and were up to 17 mm off with 24.
  static let stepRad: Float = 3.5 * .pi / 180
  /// capture.json v3 accepts 8 to 36 images.
  static let maxFrames = 36
  static let doneFrames = 20
  static let doneSpanRad: Float = 70 * .pi / 180
  static let fullFrames = 30
  static let fullSpanRad: Float = 120 * .pi / 180
  /// Once full, stop after this long without a new view: whoever can go
  /// further round is still adding views and is not cut off.
  static let idleStop: TimeInterval = 1.2
  static let minDistanceM: Float = 0.20
  static let maxDistanceM: Float = 0.90
  static let maxSpeedMPerS: Float = 0.6
  /// Aiming this close to the floor is aiming at the foot or the floor.
  static let minAimAboveFloorM: Float = 0.10
  static let azimuthBins = 36
  static let helperArcRad: Float = 200 * .pi / 180
}

enum LidarHint: Equatable, CaseIterable {
  case tracking, aim, tooClose, tooFar, tooFast

  var text: String {
    switch self {
    case .tracking: return "Move the phone slowly to get started."
    case .aim: return "Point at the middle of the shin."
    case .tooClose: return "Move back a little."
    case .tooFar: return "Move closer."
    case .tooFast: return "Slow down."
    }
  }
}

struct LidarSweep {
  /// Unit vectors from the leg to the camera, one per kept frame.
  private(set) var directions: [SIMD3<Float>] = []
  private(set) var spanRad: Float = 0
  private var lastKept: TimeInterval = 0
  /// Position of the older frame the last kept one replaced, once the scan is at
  /// maxFrames; the caller must drop its own frame at the same position.
  private(set) var replaced: Int?

  /// Keep this view? True when it differs enough from every view kept so far. At
  /// maxFrames the most redundant older view makes room, so a helper who goes all
  /// the way round still ends with evenly spread views.
  mutating func offer(camera: SIMD3<Float>, leg: SIMD3<Float>, now: TimeInterval) -> Bool {
    let d = camera - leg
    let length = simd_length(d)
    guard length > 1e-4 else { return false }
    let unit = d / length
    let angles = directions.map { acos(max(-1, min(1, simd_dot($0, unit)))) }
    guard angles.allSatisfy({ $0 >= LidarTuning.stepRad }) else { return false }
    replaced = nil
    if directions.count >= LidarTuning.maxFrames {
      guard let victim = mostRedundant(closerThan: angles.min() ?? 0) else { return false }
      directions.remove(at: victim)
      replaced = victim
    }
    spanRad = max(spanRad, angles.max() ?? 0)
    directions.append(unit)
    lastKept = now
    return true
  }

  /// The later view of the closest kept pair, if that pair is closer than `limit`.
  private func mostRedundant(closerThan limit: Float) -> Int? {
    var best = limit
    var victim: Int?
    for j in directions.indices.dropFirst() {
      for i in 0..<j {
        let angle = acos(max(-1, min(1, simd_dot(directions[i], directions[j]))))
        if angle < best { (best, victim) = (angle, j) }
      }
    }
    return victim
  }

  var progress: Float {
    min(1, spanRad / LidarTuning.fullSpanRad,
      Float(directions.count) / Float(LidarTuning.fullFrames))
  }

  var canFinish: Bool {
    directions.count >= LidarTuning.doneFrames && spanRad >= LidarTuning.doneSpanRad
  }

  func shouldStop(now: TimeInterval) -> Bool {
    progress >= 1 && now - lastKept >= LidarTuning.idleStop
  }

  static func azimuth(_ d: SIMD3<Float>) -> Float { atan2(d.z, d.x) }

  /// Mean horizontal viewing direction, the front as far as the scan knows.
  var frontAzimuth: Float {
    let sum = directions.reduce(SIMD3<Float>.zero) { $0 + $1 }
    return Self.azimuth(sum)
  }

  /// Arc covered round the leg. Bins, because a helper may pass 180 degrees,
  /// where the widest angle between two views stops growing.
  var arcRad: Float {
    let n = LidarTuning.azimuthBins
    let filled = Set(directions.map { d -> Int in
      let turn = (Self.azimuth(d) + .pi) / (2 * .pi)
      return min(n - 1, max(0, Int(turn * Float(n))))
    })
    return Float(filled.count) * 2 * .pi / Float(n)
  }

  /// capture.json mode, inferred: nobody gets most of the way round their own leg.
  var mode: String { arcRad >= LidarTuning.helperArcRad ? "helper" : "solo" }

  static func hint(
    tracking: Bool, legInView: Bool, distance: Float?, speed: Float
  ) -> LidarHint? {
    if !tracking { return .tracking }
    guard legInView, let distance else { return .aim }
    if distance < LidarTuning.minDistanceM { return .tooClose }
    if distance > LidarTuning.maxDistanceM { return .tooFar }
    if speed > LidarTuning.maxSpeedMPerS { return .tooFast }
    return nil
  }

  func message(hint: LidarHint?) -> String {
    if let hint { return hint.text }
    if progress >= 1 { return "Got it. Hold still, or keep going round." }
    if canFinish { return "Looking good. Keep going round the other side." }
    return "Move slowly from one side of the shin to the other."
  }
}
