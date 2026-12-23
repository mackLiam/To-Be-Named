import XCTest

@testable import CaptureLogic

final class ObjectCaptureLogicTests: XCTestCase {
  private func prompt(
    _ stage: ObjectCaptureStage, hints: Set<ObjectCaptureHint> = [], shots: Int = 0,
    passComplete: Bool = false, detectFailed: Bool = false
  ) -> ObjectCapturePrompt {
    ObjectCaptureLogic.prompt(
      stage: stage, hints: hints, shots: shots, passComplete: passComplete,
      detectFailed: detectFailed)
  }

  /// The session waits for the app in these stages: no button is a dead end.
  func testEveryWaitingStageHasAWayForward() {
    XCTAssertEqual(prompt(.ready).primary?.action, .detect)
    XCTAssertEqual(prompt(.detecting).primary?.action, .startCapture)
    XCTAssertEqual(prompt(.capturing).primary?.action, .finish)
  }

  func testFinishUnlocksAtTheMinimum() {
    let minimum = ObjectCaptureLogic.minimumImages
    XCTAssertEqual(prompt(.capturing, shots: minimum - 1).primary?.enabled, false)
    XCTAssertEqual(prompt(.capturing, shots: minimum).primary?.enabled, true)
    XCTAssertEqual(prompt(.capturing, shots: 0, passComplete: true).primary?.enabled, false)
  }

  func testLockedFinishExplainsItselfWithoutPhotoCounts() {
    let locked = prompt(.capturing, shots: 5)
    XCTAssertNotEqual(locked.message, prompt(.capturing, shots: 40).message)
    XCTAssertNil(locked.message.rangeOfCharacter(from: .decimalDigits))
  }

  func testAnotherPassOnlyAfterAFullCircle() {
    XCTAssertNil(prompt(.capturing, shots: 50).secondary)
    XCTAssertEqual(prompt(.capturing, shots: 50, passComplete: true).secondary?.action, .anotherPass)
  }

  func testFailedDetectionSaysSoAndCanRetry() {
    let failed = prompt(.ready, detectFailed: true)
    XCTAssertNotEqual(failed.message, prompt(.ready).message)
    XCTAssertEqual(failed.primary?.action, .detect)
  }

  func testMostBlockingHintWins() {
    XCTAssertEqual(
      prompt(.capturing, hints: [.lowLight, .tooFar, .tooDark]).message,
      ObjectCaptureLogic.hint([.tooDark]))
    XCTAssertNil(ObjectCaptureLogic.hint([]))
  }

  func testNoButtonsWhileTheSessionIsBusy() {
    for stage in [ObjectCaptureStage.starting, .finishing] {
      XCTAssertNil(prompt(stage).primary)
      XCTAssertNil(prompt(stage).secondary)
    }
  }
}
