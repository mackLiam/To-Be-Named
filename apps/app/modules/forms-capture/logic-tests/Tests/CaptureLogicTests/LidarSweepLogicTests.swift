import XCTest
import simd

@testable import CaptureLogic

final class LidarSweepLogicTests: XCTestCase {
  private let leg = SIMD3<Float>(0.1, 0.3, -0.4)

  /// A phone moving round the leg from `from` to `to` degrees, `pitch` above it.
  private func sweep(_ from: Float, _ to: Float, pitch: Float = 20) -> LidarSweep {
    var s = LidarSweep()
    var t: TimeInterval = 0
    let p = pitch * .pi / 180
    for a in stride(from: from, through: to, by: 0.5) {
      let r = a * .pi / 180
      let d = SIMD3<Float>(cos(p) * cos(r), sin(p), cos(p) * sin(r))
      _ = s.offer(camera: leg + d * 0.45, leg: leg, now: t)
      t += 0.03
    }
    return s
  }

  func testHoldingStillKeepsOneFrame() {
    var s = LidarSweep()
    XCTAssertTrue(s.offer(camera: leg + SIMD3(0.4, 0, 0), leg: leg, now: 0))
    XCTAssertFalse(s.offer(camera: leg + SIMD3(0.4, 0.01, 0), leg: leg, now: 1))
    XCTAssertFalse(s.canFinish)
    XCTAssertFalse(s.shouldStop(now: 100))
  }

  func testFrontSweepAloneIsEnough() {
    let s = sweep(-70, 70)
    XCTAssertTrue(s.canFinish)
    XCTAssertEqual(s.progress, 1)
    XCTAssertEqual(s.mode, "solo")
    XCTAssertGreaterThanOrEqual(s.directions.count, 8)
    XCTAssertEqual(s.frontAzimuth, 0, accuracy: 0.1)
  }

  func testFullCircleIsInferredAsAHelperAndNeverCutOffWhileMoving() {
    let s = sweep(-170, 170)
    XCTAssertEqual(s.mode, "helper")
    XCTAssertLessThanOrEqual(s.directions.count, LidarTuning.maxFrames)
  }

  func testAtTheCapRedundantViewsMakeRoomForNewOnes() {
    let half = sweep(-170, -10, pitch: 0)
    let all = sweep(-170, 170, pitch: 0)
    XCTAssertEqual(half.directions.count, LidarTuning.maxFrames)
    XCTAssertEqual(all.directions.count, LidarTuning.maxFrames)
    XCTAssertGreaterThan(all.arcRad, half.arcRad)
    // Every part of the circle stays within reach of a kept view.
    for a in stride(from: Float(-165), through: 165, by: 5) {
      let d = SIMD3<Float>(cos(a * .pi / 180), 0, sin(a * .pi / 180))
      let nearest = all.directions.map { acos(max(-1, min(1, simd_dot($0, d)))) }.min() ?? 9
      XCTAssertLessThan(nearest * 180 / .pi, 16)
    }
  }

  func testStopsOnlyAfterNoNewViews() {
    let s = sweep(-70, 70)
    let end = 0.03 * 281
    XCTAssertFalse(s.shouldStop(now: end))
    XCTAssertTrue(s.shouldStop(now: end + 5))
  }

  func testShortSweepCannotFinish() {
    XCTAssertFalse(sweep(-15, 15).canFinish)
  }

  func testCameraOnTheLegPointIsIgnored() {
    var s = LidarSweep()
    XCTAssertFalse(s.offer(camera: leg, leg: leg, now: 0))
  }

  func testHints() {
    func hint(_ tracking: Bool, _ view: Bool, _ d: Float?, _ v: Float) -> LidarHint? {
      LidarSweep.hint(tracking: tracking, legInView: view, distance: d, speed: v)
    }
    XCTAssertNil(hint(true, true, 0.45, 0.1))
    XCTAssertEqual(hint(false, true, 0.45, 0), .tracking)
    XCTAssertEqual(hint(true, false, 0.45, 0), .aim)
    XCTAssertEqual(hint(true, true, nil, 0), .aim)
    XCTAssertEqual(hint(true, true, 0.1, 0), .tooClose)
    XCTAssertEqual(hint(true, true, 1.4, 0), .tooFar)
    XCTAssertEqual(hint(true, true, 0.45, 2), .tooFast)
  }

  func testCopyNeverCountsFramesOrAssumesWhoseLeg() {
    let lines = LidarHint.allCases.map(\.text) + [
      LidarSweep().message(hint: nil), sweep(-70, 70).message(hint: nil), sweep(-40, 40).message(hint: nil),
    ]
    for line in lines {
      XCTAssertNil(line.rangeOfCharacter(from: .decimalDigits), line)
      XCTAssertFalse(line.lowercased().contains("your"), line)
    }
  }
}
