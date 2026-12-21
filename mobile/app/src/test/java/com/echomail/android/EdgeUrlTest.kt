package com.echomail.android

import com.echomail.android.data.EdgeUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class EdgeUrlTest {
  private val now = 1_000_000_000L
  private fun url(expSec: Long, sig: String = "s") = "https://b.example.com/b/att/u/1?exp=$expSec&fn=a.png&sig=$sig"

  @Test fun expiryUsesTheLinkAndAMargin() {
    assertFalse(EdgeUrl.expired(url(1_000_100), now))
    assertTrue(EdgeUrl.expired(url(1_000_020), now))
    assertTrue(EdgeUrl.expired(url(999_000), now))
    assertFalse(EdgeUrl.expired("https://example.com/a.png", now))
  }

  @Test fun reSignedLinksDoNotReplaceWorkingOnes() {
    val inUse = mapOf("logo" to url(1_003_600, "old"))
    assertSame(inUse, EdgeUrl.keepOrRefresh(inUse, mapOf("logo" to url(1_007_200, "new")), now))
  }

  @Test fun expiredOrChangedImagesAreReplaced() {
    val fresh = mapOf("logo" to url(1_007_200, "new"))
    assertEquals(fresh, EdgeUrl.keepOrRefresh(mapOf("logo" to url(999_000)), fresh, now))
    assertEquals(fresh, EdgeUrl.keepOrRefresh(mapOf("other" to url(1_003_600)), fresh, now))
    assertEquals(fresh, EdgeUrl.keepOrRefresh(null, fresh, now))
  }
}
