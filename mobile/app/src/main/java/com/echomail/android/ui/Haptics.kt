package com.echomail.android.ui

import android.app.Activity
import android.content.Context
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.view.HapticFeedbackConstants
import java.lang.ref.WeakReference

/**
 * The haptic language (canvas: Haptic language). Count is the lane (one or two pulses), texture is the side
 * (a crisp click on the right, a low soft tick on the left), pulling back under a line gives a faint
 * "cancelled" tick, and outcomes use the platform's confirm and reject.
 */
enum class Haptic { Tick, Tick2, Low, Low2, Back, Deactivate, Confirm, Reject, LongPress, Thud, ToggleOn, ToggleOff, Select }

object Haptics {
  private var activity: WeakReference<Activity>? = null

  fun attach(a: Activity) {
    activity = WeakReference(a)
  }

  /** Full: lanes and textures. Simple: one plain tick per line, no textures. Off: none. */
  var level: String
    get() = com.echomail.android.data.Prefs.string("haptics") ?: "full"
    set(v) = com.echomail.android.data.Prefs.putString("haptics", v)

  fun play(effect: Haptic) {
    val act = activity?.get() ?: return
    when (level) {
      "off" -> return
      "simple" -> {
        if (effect == Haptic.Deactivate || effect == Haptic.Back || effect == Haptic.Select) return
        act.window?.decorView?.performHapticFeedback(if (effect == Haptic.Reject) constant(effect) else HapticFeedbackConstants.CLOCK_TICK)
      }
      else -> if (!composed(act, effect)) act.window?.decorView?.performHapticFeedback(constant(effect))
    }
  }

  /** Platform constants: they follow the user's touch feedback setting and need no permission. */
  private fun constant(e: Haptic): Int {
    val v34 = Build.VERSION.SDK_INT >= 34
    val v30 = Build.VERSION.SDK_INT >= 30
    val v27 = Build.VERSION.SDK_INT >= 27
    return when (e) {
      Haptic.Tick, Haptic.Low, Haptic.Tick2, Haptic.Low2 -> if (v34) HapticFeedbackConstants.GESTURE_THRESHOLD_ACTIVATE else HapticFeedbackConstants.CLOCK_TICK
      Haptic.Back -> if (v34) HapticFeedbackConstants.SEGMENT_TICK else HapticFeedbackConstants.CLOCK_TICK
      Haptic.Deactivate -> if (v34) HapticFeedbackConstants.GESTURE_THRESHOLD_DEACTIVATE else HapticFeedbackConstants.CLOCK_TICK
      Haptic.Confirm -> if (v30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.VIRTUAL_KEY
      Haptic.Reject -> if (v30) HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS
      Haptic.ToggleOn -> if (v34) HapticFeedbackConstants.TOGGLE_ON else HapticFeedbackConstants.CLOCK_TICK
      Haptic.ToggleOff -> if (v34) HapticFeedbackConstants.TOGGLE_OFF else HapticFeedbackConstants.CLOCK_TICK
      Haptic.Select -> if (v27) HapticFeedbackConstants.KEYBOARD_PRESS else HapticFeedbackConstants.VIRTUAL_KEY
      Haptic.LongPress, Haptic.Thud -> HapticFeedbackConstants.LONG_PRESS
    }
  }

  /** Lane signatures from primitives, when the phone has them; otherwise the platform constant plays. */
  private fun composed(context: Context, e: Haptic): Boolean {
    if (Build.VERSION.SDK_INT < 31) return false
    if (Settings.System.getInt(context.contentResolver, Settings.System.HAPTIC_FEEDBACK_ENABLED, 1) == 0) return true
    val primitive = when (e) {
      Haptic.Tick, Haptic.Tick2 -> VibrationEffect.Composition.PRIMITIVE_CLICK
      Haptic.Low, Haptic.Low2 -> VibrationEffect.Composition.PRIMITIVE_LOW_TICK
      Haptic.Thud -> VibrationEffect.Composition.PRIMITIVE_THUD
      else -> return false
    }
    val vibrator = (context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator ?: return false
    if (!vibrator.areAllPrimitivesSupported(primitive)) return false
    val scale = if (e == Haptic.Tick || e == Haptic.Tick2) 0.7f else 1f
    val c = VibrationEffect.startComposition().addPrimitive(primitive, scale)
    if (e == Haptic.Tick2 || e == Haptic.Low2) c.addPrimitive(primitive, scale, 50)
    vibrator.vibrate(c.compose())
    return true
  }
}

fun haptic(e: Haptic) = Haptics.play(e)

@Suppress("unused")
private fun legacyVibrator(context: Context): Vibrator? =
  @Suppress("DEPRECATION") (context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator)
