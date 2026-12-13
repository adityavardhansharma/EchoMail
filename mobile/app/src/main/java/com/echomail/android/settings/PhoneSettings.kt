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
}

@Composable
fun PhoneSectionPage(s: PhoneSection) {
  when (s) {
    PhoneSection.Notifications -> NotificationsPage()
    PhoneSection.Swipes -> SwipesPage()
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
