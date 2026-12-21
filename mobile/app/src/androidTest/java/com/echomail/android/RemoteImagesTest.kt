package com.echomail.android

import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.echomail.android.data.EdgeAccess
import com.echomail.android.screens.MailWebView
import com.echomail.android.screens.RemoteImages
import com.echomail.android.screens.mailDocument
import com.echomail.android.ui.EchoTheme
import com.echomail.android.ui.LightPalette
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CopyOnWriteArrayList

/** Remote images go through the proxy, and only once the reader lets them load. No network needed. */
@RunWith(AndroidJUnit4::class)
class RemoteImagesTest {
  private val real = RemoteImages.send

  @After fun restore() {
    RemoteImages.send = real
    EdgeAccess.set(null, null)
  }

  @Test fun heldBackImagesAskNobodyAndAllowedOnesAskTheProxy() {
    val asked = CopyOnWriteArrayList<String>()
    RemoteImages.send = { req ->
      asked += req.url.toString()
      Response.Builder().request(req).protocol(Protocol.HTTP_2).code(200).message("OK").body(ByteArray(0).toResponseBody("image/png".toMediaType())).build()
    }
    EdgeAccess.set("https://blobs.example.com", "p=u1&exp=${System.currentTimeMillis() / 1000 + 3600}&sig=s")
    var allow by mutableStateOf(false)
    val src = "https://cdn.example.com/a.png?x=1&y=2"
    ActivityScenario.launch(ComponentActivity::class.java).use { scenario ->
      scenario.onActivity { a ->
        a.setContent { EchoTheme { MailWebView(mailDocument("<p>Hi</p><img src=\"${src.replace("&", "&amp;")}\">", LightPalette, emptyMap()), allowImages = allow, dark = false) } }
      }
      Thread.sleep(2_000)
      assertEquals(emptyList<String>(), asked.toList())
      scenario.onActivity { allow = true }
      Thread.sleep(1_500)
    }
    assertEquals(1, asked.size)
    val u = android.net.Uri.parse(asked[0])
    assertEquals("blobs.example.com", u.host)
    assertEquals("/i", u.path)
    assertEquals(src, u.getQueryParameter("u"))
    assertEquals("u1", u.getQueryParameter("p"))
    assertTrue(u.getQueryParameter("w")!!.toInt() > 0)
  }
}
