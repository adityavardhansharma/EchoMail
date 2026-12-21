package com.echomail.android.settings

import android.Manifest
import android.content.Intent
import android.os.Build
import android.provider.Settings as AndroidSettings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.horizontalScroll
import com.echomail.android.data.Notifier
import com.echomail.android.ui.Note
import com.echomail.android.ui.Pill
import com.echomail.android.ui.SettingRow
import com.echomail.android.ui.Switch
import com.echomail.android.ui.T
import com.echomail.android.ui.c

/** Settings that exist only on the phone. */
enum class PhoneSection(val key: String, val title: String, val note: String, val icon: Int) {
  Notifications("notifications", "Notifications", "New mail while the app is closed", com.echomail.android.R.drawable.ic_bell),
  Swipes("swipes", "Swipes", "What each lane does, in every place", com.echomail.android.R.drawable.ic_finger),
  Haptics("haptics", "Haptics", "How much the phone buzzes as you swipe", com.echomail.android.R.drawable.ic_gauge),
  Appearance("appearance", "Appearance", "System, light or dark", com.echomail.android.R.drawable.ic_sun),
  Speed("speed", "Speed", "How fast mail opens on this phone", com.echomail.android.R.drawable.ic_gauge),
}

@Composable
fun PhoneSectionPage(s: PhoneSection) {
  when (s) {
    PhoneSection.Notifications -> NotificationsPage()
    PhoneSection.Swipes -> SwipesPage()
    PhoneSection.Haptics -> HapticsPage()
    PhoneSection.Speed -> SpeedPage()
    PhoneSection.Appearance -> {
      com.echomail.android.ui.Segments(listOf("system" to "System", "light" to "Light", "dark" to "Dark"), com.echomail.android.ui.Appearance.mode, { com.echomail.android.ui.Appearance.set(it) }, Modifier.padding(horizontal = 16.dp))
      T("System follows the phone’s dark theme, including its schedule.", Modifier.padding(horizontal = 20.dp, vertical = 12.dp), size = 13f, color = c.inkSoft)
    }
  }
}

@Composable
private fun NotificationsPage() {
  val ctx = LocalContext.current
  var on by remember { mutableStateOf(Notifier.enabled) }
  var allowed by remember { mutableStateOf(Notifier.allowed(ctx)) }
  val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
    allowed = ok
    if (ok) Notifier.setEnabled(ctx, true)
  }
  SettingRow("New mail", "A notification for mail that lands in your inbox, checked about every 15 minutes. Nothing shows while the app is open.") {
    Switch(on && allowed, { v ->
      on = v
      if (v && !allowed && Build.VERSION.SDK_INT >= 33) ask.launch(Manifest.permission.POST_NOTIFICATIONS) else Notifier.setEnabled(ctx, v)
    })
  }
  if (on && !allowed) {
    Note("Android is blocking EchoMail’s notifications.", "Open settings") {
      ctx.startActivity(Intent(AndroidSettings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(AndroidSettings.EXTRA_APP_PACKAGE, ctx.packageName))
    }
  }
  T("Sound, vibration and the lock screen are set per app in Android’s notification settings.", Modifier.padding(horizontal = 20.dp, vertical = 8.dp), size = 12.5f, color = c.inkSoft, lineHeight = 18f)
  Pill("Android notification settings") {
    ctx.startActivity(Intent(AndroidSettings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(AndroidSettings.EXTRA_APP_PACKAGE, ctx.packageName))
  }
}

/** Tap to visible, for the last opens on this phone. */
@Composable
private fun SpeedPage() {
  val times = com.echomail.android.data.OpenTiming.times
  val typical = com.echomail.android.data.OpenTiming.percentile(times, 0.5)
  val slow = com.echomail.android.data.OpenTiming.percentile(times, 0.9)
  if (typical == null || slow == null) {
    T("Open a few emails, then come back: this page shows how long they took.", Modifier.padding(horizontal = 20.dp, vertical = 12.dp), size = 13f, color = c.inkSoft, lineHeight = 19f)
    return
  }
  SettingRow("Typical open", "From the tap until the message is on screen.") { T("$typical ms", size = 15f, mono = true) }
  SettingRow("Slow open", "Nine in ten opens are faster than this.") { T("$slow ms", size = 15f, mono = true) }
  T("From the last ${times.size} emails opened. These numbers stay on this phone.", Modifier.padding(horizontal = 20.dp, vertical = 12.dp), size = 12.5f, color = c.inkSoft, lineHeight = 18f)
}

/** Swipes: pick a place, then what each of its four lanes does. */
@Composable
private fun SwipesPage() {
  val p = c
  var place by remember { mutableStateOf(com.echomail.android.data.Box.Inbox) }
  com.echomail.android.screens.SwipePrefs.version
  val lanes = com.echomail.android.screens.swipesFor(place)
  val places = listOf(com.echomail.android.data.Box.Inbox, com.echomail.android.data.Box.Later, com.echomail.android.data.Box.Aside, com.echomail.android.data.Box.Pinned, com.echomail.android.data.Box.Sent, com.echomail.android.data.Box.Archive)
  androidx.compose.foundation.layout.Row(Modifier.padding(horizontal = 20.dp).androidx_horizontalScroll(), horizontalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(8.dp)) {
    places.forEach { pl -> com.echomail.android.ui.Chip(pl.label, on = pl == place) { place = pl } }
  }
  listOf("Right, short" to 0, "Right, far" to 1, "Left, short" to 2, "Left, far" to 3).forEach { (label, i) ->
    com.echomail.android.ui.Caption(label + (if (i % 2 == 1) " · two pulses" else " · one pulse"))
    androidx.compose.foundation.layout.Row(Modifier.padding(horizontal = 20.dp).androidx_horizontalScroll(), horizontalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(8.dp)) {
      com.echomail.android.screens.SwipePrefs.choices.forEach { a ->
        com.echomail.android.ui.Chip(a.label, on = lanes[i] == a) {
          com.echomail.android.ui.haptic(if (i < 2) (if (i == 1) com.echomail.android.ui.Haptic.Tick2 else com.echomail.android.ui.Haptic.Tick) else if (i == 3) com.echomail.android.ui.Haptic.Low2 else com.echomail.android.ui.Haptic.Low)
          com.echomail.android.screens.SwipePrefs.set(place, lanes.toMutableList().also { it[i] = a })
        }
      }
    }
  }
  T("The Screener, Snoozed, Spam and Trash keep their own lanes.", Modifier.padding(horizontal = 20.dp, vertical = 14.dp), size = 12.5f, color = p.inkSoft)
  androidx.compose.foundation.layout.Row(Modifier.padding(horizontal = 20.dp)) {
    Pill("Back to the defaults for ${place.label}") { com.echomail.android.screens.SwipePrefs.reset(place) }
  }
}

@Composable
private fun Modifier.androidx_horizontalScroll() = this.then(Modifier.horizontalScroll(androidx.compose.foundation.rememberScrollState()))

@Composable
private fun HapticsPage() {
  val p = c
  var level by remember { mutableStateOf(com.echomail.android.ui.Haptics.level) }
  com.echomail.android.ui.Segments(listOf("full" to "Full", "simple" to "Simple", "off" to "Off"), level, { level = it; com.echomail.android.ui.Haptics.level = it; com.echomail.android.ui.haptic(com.echomail.android.ui.Haptic.Tick) }, Modifier.padding(horizontal = 16.dp))
  T(
    when (level) {
      "full" -> "Lanes and textures: a crisp click on the right, a soft low tick on the left, two pulses for the far action, a faint tick when you pull back."
      "simple" -> "One plain tick each time a swipe crosses a line. No textures."
      else -> "No buzzing. The picture still shows every lane."
    },
    Modifier.padding(horizontal = 20.dp, vertical = 12.dp), size = 13f, color = p.inkSoft, lineHeight = 19f,
  )
  com.echomail.android.ui.Caption("Try them")
  androidx.compose.foundation.layout.Row(Modifier.padding(horizontal = 20.dp), horizontalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(8.dp)) {
    Pill("Right") { com.echomail.android.ui.haptic(com.echomail.android.ui.Haptic.Tick) }
    Pill("Right, far") { com.echomail.android.ui.haptic(com.echomail.android.ui.Haptic.Tick2) }
    Pill("Left") { com.echomail.android.ui.haptic(com.echomail.android.ui.Haptic.Low) }
    Pill("Left, far") { com.echomail.android.ui.haptic(com.echomail.android.ui.Haptic.Low2) }
  }
}
