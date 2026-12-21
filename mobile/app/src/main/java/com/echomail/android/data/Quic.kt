package com.echomail.android.data

import android.content.Context
import android.net.http.HttpEngine
import android.net.http.HttpException
import android.net.http.UrlRequest
import android.net.http.UrlResponseInfo
import android.os.Build
import androidx.annotation.RequiresApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.util.concurrent.Executors
import kotlin.coroutines.resume

/**
 * HTTP/3 for message bodies, through the HTTP client Android 14 and later ship with (nothing added to the APK).
 * Desktop's Chromium already uses it with Cloudflare: one trip to connect instead of two (none when it has been
 * there before), and a lost packet holds up one body rather than all of them. It falls back to HTTP/2 by itself
 * where UDP is blocked; if it fails outright [get] says so and the caller uses OkHttp.
 */
object Quic {
  class Answer(val code: Int, val protocol: String, val bytes: ByteArray) {
    fun text() = String(bytes, Charsets.UTF_8)
  }

  val available: Boolean get() = Build.VERSION.SDK_INT >= 34

  @Volatile private var app: Context? = null
  private var engine: HttpEngine? = null
  private val executor by lazy { Executors.newFixedThreadPool(2) { r -> Thread(r, "quic").apply { isDaemon = true } } }

  fun init(context: Context) {
    app = context.applicationContext
  }

  /** One engine for the life of the process, told that [host] speaks HTTP/3 so the first request needn't find out. */
  @RequiresApi(34)
  @Synchronized
  private fun engine(host: String): HttpEngine? {
    engine?.let { return it }
    val ctx = app ?: return null
    return runCatching {
      val dir = File(ctx.cacheDir, "quic").apply { mkdirs() }
      HttpEngine.Builder(ctx)
        .setStoragePath(dir.path)
        // Keeps server details between launches (what makes a zero-trip reconnect possible), not responses.
        .setEnableHttpCache(HttpEngine.Builder.HTTP_CACHE_DISK_NO_HTTP, 512 * 1024)
        .setEnableQuic(true)
        .addQuicHint(host, 443, 443)
        .build()
    }.getOrNull()?.also { engine = it }
  }

  /** The answer to a GET, or null if it couldn't be had this way (older Android, no network, redirect). */
  suspend fun get(url: String): Answer? {
    if (Build.VERSION.SDK_INT < 34 || !url.startsWith("https://")) return null
    val host = url.substringAfter("://").substringBefore('/').substringBefore(':')
    // Making the engine loads the system's network library: never on the main thread.
    val e = withContext(Dispatchers.IO) { if (Build.VERSION.SDK_INT >= 34) engine(host) else null } ?: return null
    return suspendCancellableCoroutine { cont ->
      val req = runCatching {
        e.newUrlRequestBuilder(url, executor, Collect { if (cont.isActive) cont.resume(it) }).build()
      }.getOrNull()
      if (req == null) {
        cont.resume(null)
        return@suspendCancellableCoroutine
      }
      cont.invokeOnCancellation { req.cancel() }
      req.start()
    }
  }

  @RequiresApi(34)
  private class Collect(private val done: (Answer?) -> Unit) : UrlRequest.Callback {
    private val out = ByteArrayOutputStream()

    override fun onRedirectReceived(request: UrlRequest, info: UrlResponseInfo, newLocationUrl: String) = request.cancel()

    override fun onResponseStarted(request: UrlRequest, info: UrlResponseInfo) = request.read(ByteBuffer.allocateDirect(32 * 1024))

    override fun onReadCompleted(request: UrlRequest, info: UrlResponseInfo, buffer: ByteBuffer) {
      buffer.flip()
      val chunk = ByteArray(buffer.remaining())
      buffer.get(chunk)
      out.write(chunk)
      buffer.clear()
      request.read(buffer)
    }

    override fun onSucceeded(request: UrlRequest, info: UrlResponseInfo) =
      done(Answer(info.httpStatusCode, info.negotiatedProtocol, out.toByteArray()))

    override fun onFailed(request: UrlRequest, info: UrlResponseInfo?, error: HttpException) = done(null)

    override fun onCanceled(request: UrlRequest, info: UrlResponseInfo?) = done(null)
  }
}
