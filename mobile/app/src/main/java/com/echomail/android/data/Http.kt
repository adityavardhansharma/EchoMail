package com.echomail.android.data

import android.content.Context
import okhttp3.Cache
import okhttp3.ConnectionPool
import okhttp3.OkHttpClient
import java.io.File
import java.util.concurrent.TimeUnit

/**
 * Shared OkHttp client for the entire mobile app.
 *
 * Consolidates connection pools (HTTP/2 multiplexing + TLS session reuse) across Convex HTTP calls,
 * Cloudflare Edge R2 body fetches, attachment downloads, and uploads, backed by a 32 MB on-disk HTTP
 * cache so immutable R2 bodies survive app restarts with zero network round-trips.
 */
object Http {
  private const val CACHE_BYTES = 32L * 1024 * 1024

  @Volatile
  private var _client: OkHttpClient? = null

  val client: OkHttpClient
    get() = _client ?: synchronized(this) {
      _client ?: OkHttpClient.Builder()
        .connectionPool(ConnectionPool(8, 5, TimeUnit.MINUTES))
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .build()
        .also { _client = it }
    }

  fun init(context: Context) {
    synchronized(this) {
      if (_client != null) return
      val dir = File(context.cacheDir, "http").apply { mkdirs() }
      _client = OkHttpClient.Builder()
        .cache(Cache(dir, CACHE_BYTES))
        .connectionPool(ConnectionPool(8, 5, TimeUnit.MINUTES))
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .build()
    }
  }

  fun clearCache() {
    runCatching { _client?.cache?.evictAll() }
  }
}
