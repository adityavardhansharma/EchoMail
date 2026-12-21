package com.echomail.android.data

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * The Cloudflare Worker, as the server describes it (files:edgeAccess): where it is, and a pass for its image proxy.
 * Kept on the phone, so a cold start can connect before the server has answered anything.
 */
object EdgeAccess {
  private const val ORIGIN = "blobOrigin"
  private const val PASS = "imagePass"
  private const val EVERY_MS = 6 * 3600_000L
  @Volatile private var askedAt = 0L

  @Volatile var origin: String? = null
    private set
  @Volatile private var pass: String? = null

  fun init() {
    origin = Prefs.string(ORIGIN)
    pass = Prefs.string(PASS)
  }

  fun set(newOrigin: String?, newPass: String?) {
    origin = newOrigin?.trimEnd('/')
    pass = newPass
  }

  /** Remembers where bodies come from when a link names it, for servers without files:edgeAccess. */
  fun saw(url: String) {
    val o = url.toHttpUrlOrNull()?.resolve("/")?.toString()?.trimEnd('/') ?: return
    if (o == origin) return
    origin = o
    Prefs.putString(ORIGIN, o)
  }

  suspend fun refresh() {
    if (Session.t.isEmpty()) return
    val now = System.currentTimeMillis()
    if (now - askedAt < EVERY_MS) return
    askedAt = now
    try {
      val r = Api.q("files:edgeAccess").obj ?: return
      set(r.str("origin") ?: origin, r.str("imagePass"))
      Prefs.putString(ORIGIN, origin)
      Prefs.putString(PASS, pass)
    } catch (e: OfflineException) {
      askedAt = 0L
    } catch (e: ConvexException) {
      // A server from before this function: images load from their own hosts, as they always have.
    }
  }

  /** Where to get [image] through the Worker, no wider than [widthPx]; null when there's no proxy to use. */
  fun imageUrl(image: String, widthPx: Int): String? {
    val o = origin ?: return null
    val p = pass?.takeUnless { EdgeUrl.expired("?$it") } ?: return null
    if (image.startsWith("$o/")) return null
    return "$o/i".toHttpUrlOrNull()?.newBuilder()?.encodedQuery(p)?.addQueryParameter("w", "$widthPx")?.addQueryParameter("u", image)?.build()?.toString()
  }

  fun clear() {
    set(null, null)
    askedAt = 0L
    Prefs.putString(ORIGIN, null)
    Prefs.putString(PASS, null)
  }
}
