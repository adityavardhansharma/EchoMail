package com.echomail.android

import com.echomail.android.screens.HeightGuess
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class HeightGuessTest {
  @Test fun shortMailIsShort() = assertEquals(80, HeightGuess.dp("<table><tr><td>Your code is 1234</td></tr></table>"))

  @Test fun hiddenPartsDoNotCount() =
    assertEquals(80, HeightGuess.dp("<style>${"a{color:red}".repeat(500)}</style><!--[if mso]>${"x".repeat(5000)}<![endif]--><p>Hi</p>"))

  @Test fun imagesAndTextAddUp() {
    val h = HeightGuess.dp("<img src=\"a.png\" width=\"600\" height=\"300\"><p>${"word ".repeat(88)}</p>")
    assertEquals(300 + 10 * 24, h)
  }

  @Test fun percentHeightsAreNotPixels() = assertEquals(80, HeightGuess.dp("<img height=\"100%\" src=\"a\"><p>Hi</p>"))

  @Test fun longMailStopsAtTheCapQuickly() {
    val html = "<tr><td>Some words here</td></tr>".repeat(20_000)
    val t = System.nanoTime()
    assertEquals(1600, HeightGuess.dp(html))
    assertTrue((System.nanoTime() - t) / 1_000_000 < 2_000)
  }
}
