package com.echomail.android.data

import kotlinx.serialization.json.JsonObject

/** Signed links to the Cloudflare Worker (convex/lib/edgeBlob.ts): `…?exp=<seconds>&sig=…`, good for 2 to 4 hours. */
object EdgeUrl {
  private val EXP = Regex("[?&]exp=(\\d+)")

  /** True when [url] has run out, or will within [marginSec]. A link that names no expiry never does. */
  fun expired(url: String, nowMs: Long = System.currentTimeMillis(), marginSec: Long = 30): Boolean {
    val exp = EXP.find(url)?.groupValues?.get(1)?.toLongOrNull() ?: return false
    return nowMs / 1000 >= exp - marginSec
  }

  /** A message's inline images: content id to signed link. */
  fun inlineOf(m: JsonObject): Map<String, String> =
    m.os("attachments").filter { it.str("contentId") != null && it.str("url") != null }
      .associate { it.s("contentId").trim('<', '>') to it.s("url") }
}
