package com.echomail.android.screens

/**
 * Takes out of a message what a phone never shows but still pays for: scripts, Outlook's conditional blocks (often
 * a second copy of the layout), and images that exist to report the message was opened. The list of trackers
 * follows desktop's (src/renderer/src/lib/sanitize.ts). The stored message isn't changed.
 */
object MailClean {
  private val SCRIPT = Regex("<script\\b[\\s\\S]*?</script\\s*>", RegexOption.IGNORE_CASE)
  // Style sheets are matched first and kept whole: old templates wrap their CSS in <!-- -->.
  private val STYLE_OR_COMMENT = Regex("(<style\\b[\\s\\S]*?</style\\s*>)|<!--[\\s\\S]*?-->|<!\\[(?:if[^\\]]*|endif)]>", RegexOption.IGNORE_CASE)
  private val IMG = Regex("<img\\b[^>]*>", RegexOption.IGNORE_CASE)
  private val SRC = Regex("\\bsrc\\s*=\\s*[\"']?([^\"'\\s>]+)", RegexOption.IGNORE_CASE)
  private val TINY = Regex("\\s(?:width|height)\\s*=\\s*[\"']?\\s*[0-2](?:px)?\\s*(?=[\"'\\s/>])", RegexOption.IGNORE_CASE)
  private val HIDDEN = Regex("display\\s*:\\s*none|visibility\\s*:\\s*hidden|[\"';\\s](?:width|height)\\s*:\\s*[0-2]px", RegexOption.IGNORE_CASE)
  private val OPEN_PATH = Regex("/(open|track|pixel|beacon|wf/open|e/o)(\\.gif|\\.png|/|\\?|$)", RegexOption.IGNORE_CASE)
  private val HOSTS = listOf(
    "list-manage.com", "mandrillapp.com", "hubspot", "hs-analytics", "mailtrack", "mixmax", "yesware", "superhuman",
    "google-analytics", "doubleclick", "exct.net", "rs6.net", "klclick", "substack.com/o/",
  )

  fun isTracker(img: String): Boolean {
    val src = SRC.find(img)?.groupValues?.get(1) ?: return false
    if (!src.startsWith("http", ignoreCase = true)) return false
    if (TINY.containsMatchIn(img) || HIDDEN.containsMatchIn(img.replace(src, ""))) return true
    return OPEN_PATH.containsMatchIn(src) || HOSTS.any { src.contains(it, ignoreCase = true) }
  }

  fun clean(html: String): String {
    var out = SCRIPT.replace(html, "")
    out = STYLE_OR_COMMENT.replace(out) { it.groupValues[1] }
    return IMG.replace(out) { if (isTracker(it.value)) "" else it.value }
  }
}
