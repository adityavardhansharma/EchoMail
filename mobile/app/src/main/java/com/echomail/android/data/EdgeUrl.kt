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

  /**
   * The inline image links to render with, given the ones in use. Links are re-signed every couple of hours, and
   * swapping them reloads the page, so the ones in use stay until one has expired or the images themselves change.
   */
  fun keepOrRefresh(inUse: Map<String, String>?, fresh: Map<String, String>, nowMs: Long = System.currentTimeMillis()): Map<String, String> =
    if (inUse != null && inUse.keys == fresh.keys && inUse.values.none { expired(it, nowMs) }) inUse else fresh

  /** A message's inline images: content id to signed link. */
  fun inlineOf(m: JsonObject): Map<String, String> =
    m.os("attachments").filter { it.str("contentId") != null && it.str("url") != null }
      .associate { it.s("contentId").trim('<', '>') to it.s("url") }
}
