package com.echomail.android.screens

/**
 * About how tall a message's page will be, before it has been laid out. A page starts at this height instead of a
 * fixed one, so what's under it moves less when the real height arrives.
 */
object HeightGuess {
  private const val MIN = 80
  /** More than a screen: past this, being wrong is off-screen anyway. */
  private const val MAX = 1600
  private const val LINE_DP = 24
  private const val CHARS_PER_LINE = 44

  private val HIDDEN = Regex("<!--[\\s\\S]*?-->|<(style|title|script)\\b[\\s\\S]*?</\\1>", RegexOption.IGNORE_CASE)
  private val IMG = Regex("<img\\b[^>]*>", RegexOption.IGNORE_CASE)
  private val HEIGHT = Regex("\\bheight\\s*[=:]\\s*[\"']?\\s*(\\d+)(?!\\d*\\s*%)", RegexOption.IGNORE_CASE)
  private val BLOCK = Regex("<(?:p|div|tr|li|h[1-6]|br|blockquote)\\b[^>]*>", RegexOption.IGNORE_CASE)
  private val TAG = Regex("<[^>]*>")
  private val SPACE = Regex("(?:\\s|&nbsp;|&#\\d+;|&zwnj;)+")

  fun dp(html: String): Int {
    val visible = HIDDEN.replace(html, "")
    var images = 0
    for (img in IMG.findAll(visible)) images += (HEIGHT.find(img.value)?.groupValues?.get(1)?.toIntOrNull() ?: 0).coerceAtMost(600)
    // One block with text in it takes at least a line; empty layout blocks take none.
    var lines = 0
    for (block in BLOCK.split(visible)) {
      val chars = SPACE.replace(TAG.replace(block, ""), " ").trim().length
      if (chars > 0) lines += (chars + CHARS_PER_LINE - 1) / CHARS_PER_LINE
      if (lines * LINE_DP + images > MAX) return MAX
    }
    return (lines * LINE_DP + images).coerceIn(MIN, MAX)
  }
}
