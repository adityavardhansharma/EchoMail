package com.echomail.android

import android.os.SystemClock
import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.echomail.android.data.Quic
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Needs the internet. Checks the platform client reaches Cloudflare and decodes gzip; logs protocol and times. */
@RunWith(AndroidJUnit4::class)
class QuicTest {
  @Test fun fetchesFromCloudflare() = runBlocking {
    assumeTrue(Quic.available)
    val times = (1..4).map {
      val t = SystemClock.elapsedRealtime()
      val a = Quic.get("https://www.cloudflare.com/robots.txt")!!
      assertEquals(200, a.code)
      assertTrue(a.text().contains("User-agent", ignoreCase = true))
      "${a.protocol} ${SystemClock.elapsedRealtime() - t}ms"
    }
    Log.w("MailPageOpen", "quic: $times")
    Unit
  }
}
