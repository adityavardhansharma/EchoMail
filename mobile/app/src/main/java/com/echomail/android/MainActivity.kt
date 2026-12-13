package com.echomail.android

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import com.echomail.android.ui.EchoTheme
import com.echomail.android.ui.Haptics

class MainActivity : ComponentActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.auto(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.auto(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)
    Haptics.attach(this)
    takeOpen(intent)
    setContent { EchoTheme { App() } }
  }

  override fun onNewIntent(intent: android.content.Intent) {
    super.onNewIntent(intent)
    takeOpen(intent)
  }

  /** A tapped new-mail notification names the thread to open. */
  private fun takeOpen(intent: android.content.Intent?) {
    intent?.getStringExtra(com.echomail.android.data.Notifier.EXTRA_THREAD)?.let { com.echomail.android.data.PendingOpen.threadId = it }
  }
}
