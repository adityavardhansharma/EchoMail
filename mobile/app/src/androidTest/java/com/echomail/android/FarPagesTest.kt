package com.echomail.android

import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.echomail.android.screens.MailWebView
import com.echomail.android.screens.mailDocument
import com.echomail.android.ui.EchoTheme
import com.echomail.android.ui.LightPalette
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** A long thread with every message open keeps WebViews only near the screen, and stays the same length. */
@RunWith(AndroidJUnit4::class)
class FarPagesTest {
  private fun webViews(v: View): Int = if (v is WebView) 1 else if (v is ViewGroup) (0 until v.childCount).sumOf { webViews(v.getChildAt(it)) } else 0

  @Test fun onlyPagesNearTheScreenAreKept() {
    val scroll = ScrollState(0)
    ActivityScenario.launch(ComponentActivity::class.java).use { scenario ->
      lateinit var ui: kotlinx.coroutines.CoroutineScope
      scenario.onActivity { a ->
        a.setContent {
          ui = androidx.compose.runtime.rememberCoroutineScope()
          EchoTheme {
            Column(Modifier.verticalScroll(scroll)) {
              for (i in 1..8) MailWebView(mailDocument("<h1>Message $i</h1>" + "<p>${"Some words. ".repeat(40)}</p>".repeat(14), LightPalette, emptyMap()), allowImages = false, dark = false, messageId = "far$i")
            }
          }
        }
      }
      fun count(): Int { var n = 0; scenario.onActivity { n = webViews(it.window.decorView) }; return n }
      Thread.sleep(6_000)
      val length = scroll.maxValue
      val atTop = count()
      assertTrue("$atTop WebViews at the top", atTop in 1..5)
      scenario.onActivity { ui.launch { scroll.scrollTo(scroll.maxValue) } }
      Thread.sleep(3_000)
      val atEnd = count()
      assertTrue("$atEnd WebViews at the end", atEnd in 1..5)
      scenario.onActivity { ui.launch { scroll.scrollTo(0) } }
      Thread.sleep(3_000)
      assertTrue(count() in 1..5)
      assertEquals(length.toFloat(), scroll.maxValue.toFloat(), 60f)
    }
  }
}
