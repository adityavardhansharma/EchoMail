import NitroModules

// iOS is not shipped yet; Android implements the haptic language.
class HybridHaptics: HybridHapticsSpec {
  func play(effect: String) throws {}
}
