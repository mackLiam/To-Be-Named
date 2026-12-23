import Foundation

/*
 Pure rules for the guided LiDAR capture overlay: which instruction and buttons
 each capture stage shows. ObjectCaptureView draws the camera, box and dial but
 has no controls, and the session waits forever in .ready until the app calls
 startDetecting(), so a stage without a way forward is a dead end. No RealityKit
 here: tested on macOS under ../logic-tests.
*/

enum ObjectCaptureStage: Equatable {
  case starting, ready, detecting, capturing, finishing
}

enum ObjectCaptureHint: Equatable, CaseIterable {
  // Most blocking first: only the first active one is shown.
  case tooDark, notDetected, outOfView, tooFast, tooClose, tooFar, lowLight
}

enum ObjectCaptureAction: Equatable {
  case detect, startCapture, resetBox, anotherPass, finish
}

struct ObjectCaptureButton: Equatable {
  let title: String
  let action: ObjectCaptureAction
  var enabled = true
}

struct ObjectCapturePrompt: Equatable {
  let message: String
  var primary: ObjectCaptureButton?
  var secondary: ObjectCaptureButton?
}

enum ObjectCaptureLogic {
  /// Fewest photos worth reconstructing. UNVERIFIED on real legs: tune it
  /// against on-device reconstructions.
  static let minimumImages = 10

  static func prompt(
    stage: ObjectCaptureStage, hints: Set<ObjectCaptureHint>, shots: Int, passComplete: Bool,
    detectFailed: Bool
  ) -> ObjectCapturePrompt {
    switch stage {
    case .starting:
      return ObjectCapturePrompt(message: "Starting the camera.")
    case .ready:
      return ObjectCapturePrompt(
        message: detectFailed
          ? "Could not find the leg. Aim at the middle of the shin and try again."
          : hint(hints) ?? "Aim at the middle of the shin.",
        primary: ObjectCaptureButton(title: "Find the leg", action: .detect))
    case .detecting:
      return ObjectCapturePrompt(
        message: hint(hints) ?? "Drag the box to fit the leg, from the ankle to above the knee.",
        primary: ObjectCaptureButton(title: "Start scan", action: .startCapture),
        secondary: ObjectCaptureButton(title: "Reset box", action: .resetBox))
    case .capturing:
      let finish = ObjectCaptureButton(
        title: "Finish", action: .finish, enabled: shots >= minimumImages)
      if passComplete {
        return ObjectCapturePrompt(
          message: "Full circle done. Finish, or go around once more from a different height.",
          primary: finish,
          secondary: ObjectCaptureButton(title: "Go around again", action: .anotherPass))
      }
      return ObjectCapturePrompt(
        message: hint(hints)
          ?? (finish.enabled
            ? "Get the front and both sides, then tap Finish."
            : "Move slowly around the leg. Keep the leg still."),
        primary: finish)
    case .finishing:
      return ObjectCapturePrompt(message: "Saving photos.")
    }
  }

  static func hint(_ hints: Set<ObjectCaptureHint>) -> String? {
    guard let first = ObjectCaptureHint.allCases.first(where: hints.contains) else { return nil }
    switch first {
    case .tooDark: return "Too dark to scan. Turn on more lights."
    case .notDetected: return "Cannot see the leg. Aim at the middle of the shin."
    case .outOfView: return "Keep the leg in the middle of the screen."
    case .tooFast: return "Slow down."
    case .tooClose: return "Move back a little."
    case .tooFar: return "Move closer."
    case .lowLight: return "More light will give a better scan."
    }
  }
}
