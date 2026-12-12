package com.margelo.nitro.app.haptics

import android.content.Context
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.view.HapticFeedbackConstants
import com.margelo.nitroui.runtime.NitroActivity
import com.margelo.nitroui.runtime.NitroActivityInitializer
import java.lang.ref.WeakReference

/** Keeps the current activity so effects can use the window's own haptic feedback. */
object HapticsHost : NitroActivityInitializer {
  @Volatile
  var activity: WeakReference<NitroActivity>? = null

  override fun onCreate(activity: NitroActivity) {
    this.activity = WeakReference(activity)
  }
}

class HybridHaptics : HybridHapticsSpec() {
  override fun play(effect: String) {
    val act = HapticsHost.activity?.get() ?: return
    act.runOnUiThread {
      if (!playComposed(act, effect)) {
        act.window?.decorView?.performHapticFeedback(constantFor(effect))
      }
    }
  }

  /** Platform constants: they follow the user's touch feedback setting and need no permission. */
  private fun constantFor(effect: String): Int {
    val v34 = Build.VERSION.SDK_INT >= 34
    val v30 = Build.VERSION.SDK_INT >= 30
    return when (effect) {
      "tick", "low", "tick2", "low2" -> if (v34) HapticFeedbackConstants.GESTURE_THRESHOLD_ACTIVATE else HapticFeedbackConstants.CLOCK_TICK
      "back" -> if (v34) HapticFeedbackConstants.SEGMENT_TICK else HapticFeedbackConstants.CLOCK_TICK
      "deactivate" -> if (v34) HapticFeedbackConstants.GESTURE_THRESHOLD_DEACTIVATE else HapticFeedbackConstants.CLOCK_TICK
      "confirm" -> if (v30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.VIRTUAL_KEY
      "reject" -> if (v30) HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS
      "toggleOn" -> if (v34) HapticFeedbackConstants.TOGGLE_ON else HapticFeedbackConstants.CLOCK_TICK
      "toggleOff" -> if (v34) HapticFeedbackConstants.TOGGLE_OFF else HapticFeedbackConstants.CLOCK_TICK
      "longpress", "thud" -> HapticFeedbackConstants.LONG_PRESS
      else -> HapticFeedbackConstants.CLOCK_TICK
    }
  }

  /**
   * Lane signatures: a crisp click on the right, a low soft tick on the left, two of them 50 ms apart for the
   * far lane. Only when the phone has these primitives; otherwise the platform constant plays instead.
   */
  private fun playComposed(context: Context, effect: String): Boolean {
    if (Build.VERSION.SDK_INT < 31) return false
    if (Settings.System.getInt(context.contentResolver, Settings.System.HAPTIC_FEEDBACK_ENABLED, 1) == 0) return true
    val primitive = when (effect) {
      "tick", "tick2" -> VibrationEffect.Composition.PRIMITIVE_CLICK
      "low", "low2" -> VibrationEffect.Composition.PRIMITIVE_LOW_TICK
      "thud" -> VibrationEffect.Composition.PRIMITIVE_THUD
      else -> return false
    }
    val vibrator = vibrator(context) ?: return false
    if (!vibrator.areAllPrimitivesSupported(primitive)) return false
    val scale = when (effect) {
      "tick", "tick2" -> 0.7f
      else -> 1.0f
    }
    val composition = VibrationEffect.startComposition().addPrimitive(primitive, scale)
    if (effect == "tick2" || effect == "low2") composition.addPrimitive(primitive, scale, 50)
    vibrator.vibrate(composition.compose())
    return true
  }

  private fun vibrator(context: Context): Vibrator? =
    if (Build.VERSION.SDK_INT >= 31) {
      (context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
    } else {
      @Suppress("DEPRECATION")
      context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
    }

  companion object : HybridHapticsSpec.Companion {
    override fun constructor() = HybridHaptics()
  }
}
