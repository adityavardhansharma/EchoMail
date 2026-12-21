package com.echomail.android.data

import android.content.Context
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import okhttp3.Cache
import okhttp3.ConnectionPool
import okhttp3.Dispatcher
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import java.io.File
import java.util.concurrent.TimeUnit

/**
 * Shared OkHttp client for the entire mobile app.
 *
 * Consolidates connection pools (HTTP/2 multiplexing + TLS session reuse) across Convex HTTP calls,
 * Cloudflare Edge R2 body fetches, attachment downloads, and uploads, with a 32 MB on-disk HTTP
 * cache for everything but bodies ([bodies]).
 */
object Http {
  private const val CACHE_BYTES = 32L * 1024 * 1024

  /**
   * OkHttp's default allows 5 calls per host at once. Every Convex query, mutation and action goes to one host,
   * so background prefetch could hold all 5 and make a tap, a mark-read or a Done wait behind it. HTTP/2
   * multiplexes these on one connection anyway, so a higher cap costs nothing on the wire.
   */
  private fun dispatcher() = Dispatcher().apply {
    maxRequests = 64
    maxRequestsPerHost = 24
  }

  @Volatile
  private var _client: OkHttpClient? = null

  val client: OkHttpClient
    get() = _client ?: synchronized(this) {
      _client ?: OkHttpClient.Builder()
        .dispatcher(dispatcher())
        .connectionPool(ConnectionPool(8, 5, TimeUnit.MINUTES))
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .build()
        .also { _client = it }
    }

  /**
   * For message bodies: the same connections, no HTTP cache. Each body is saved in [EchoDb], and its link changes
   * every couple of hours, so a second copy here was written every time and never read.
   */
  val bodies: OkHttpClient by lazy { client.newBuilder().cache(null).build() }

  fun init(context: Context) {
    synchronized(this) {
      if (_client != null) return
      val dir = File(context.cacheDir, "http").apply { mkdirs() }
      _client = OkHttpClient.Builder()
        .cache(Cache(dir, CACHE_BYTES))
        .dispatcher(dispatcher())
        .connectionPool(ConnectionPool(8, 5, TimeUnit.MINUTES))
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .build()
    }
  }

  private const val BLOB_ORIGIN = "blobOrigin"
  /** The pool drops idle connections after 5 minutes; asking again before this would find one still open. */
  private const val WARM_EVERY_MS = 4 * 60_000L
  private val warming = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  @Volatile private var warmedAt = 0L
  @Volatile private var origin: String? = null

  /** Remembers where bodies come from (threadMeta's links name it), for [warmBlobs]. */
  fun sawBlobUrl(url: String) {
    val o = url.toHttpUrlOrNull()?.resolve("/")?.toString() ?: return
    if (o == origin) return
    origin = o
    Prefs.putString(BLOB_ORIGIN, o)
  }

  /**
   * Opens a connection to the host bodies come from, before anything is needed from it. DNS, TCP and TLS are three
   * trips there and back, more than the body itself takes, and on a phone each can be 50-150 ms. The answer doesn't
   * matter (it's a 404), only the connection left open.
   */
  fun warmBlobs() {
    val now = android.os.SystemClock.elapsedRealtime()
    if (warmedAt != 0L && now - warmedAt < WARM_EVERY_MS) return
    val o = origin ?: Prefs.string(BLOB_ORIGIN)?.also { origin = it } ?: return
    warmedAt = now
    if (Quic.available) {
      warming.launch { if (Quic.get(o) == null) warmedAt = 0L }
      return
    }
    client.newCall(okhttp3.Request.Builder().url(o).cacheControl(okhttp3.CacheControl.FORCE_NETWORK).build()).enqueue(object : okhttp3.Callback {
      override fun onResponse(call: okhttp3.Call, response: okhttp3.Response) { runCatching { response.use { it.body?.bytes() } } }
      override fun onFailure(call: okhttp3.Call, e: java.io.IOException) { warmedAt = 0L }
    })
  }

  fun clearCache() {
    runCatching { _client?.cache?.evictAll() }
  }
}
