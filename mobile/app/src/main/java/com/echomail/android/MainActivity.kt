package com.echomail.android

import android.os.Bundle
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import com.echomail.android.screens.WebViewPool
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
    // Pre-warm one Chromium WebView once the first frame settles so opening the first HTML email is instant.
    Looper.myQueue().addIdleHandler {
      WebViewPool.prewarm(applicationContext)
      false
    }
    setContent {
      EchoTheme {
        // Status and gesture bar icons follow the app's own light or dark, not only the system's.
        val dark = com.echomail.android.ui.c.dark
        androidx.compose.runtime.LaunchedEffect(dark) {
          val style = if (dark) SystemBarStyle.dark(android.graphics.Color.TRANSPARENT) else SystemBarStyle.light(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT)
          enableEdgeToEdge(statusBarStyle = style, navigationBarStyle = style)
        }
        App()
      }
    }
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
