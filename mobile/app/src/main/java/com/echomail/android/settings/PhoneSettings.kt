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
}

@Composable
fun PhoneSectionPage(s: PhoneSection) {
  when (s) {
    PhoneSection.Notifications -> NotificationsPage()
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
