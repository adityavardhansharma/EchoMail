package com.echomail.android.screens

import android.content.res.Resources
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import com.echomail.android.data.EdgeAccess
import com.echomail.android.data.Http
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.util.concurrent.TimeUnit

/**
 * A message's remote images, through the Cloudflare Worker's proxy where the server offers one: one connection that
 * is already open instead of one per host the sender uses, and the sender never sees the phone. Only asked for
 * images the reader has let load; held-back ones are stopped by the WebView before this.
 */
object RemoteImages {
  /** Shares the app's connections and disk cache, so an image seen once this week comes from the phone. */
  private val http: OkHttpClient by lazy { Http.client.newBuilder().callTimeout(15, TimeUnit.SECONDS).build() }

  /** Replaced in tests. */
  var send: (Request) -> Response = { http.newCall(it).execute() }

  /** The answer to a page's request, or null to let the WebView load it itself. Runs on the WebView's own threads. */
  fun answer(req: WebResourceRequest): WebResourceResponse? {
    if (req.isForMainFrame || req.method != "GET") return null
    // The page's own made-up address: Chromium asks it for a favicon, which would be a DNS lookup that can't succeed.
    if (req.url.host == WebViewPool.PAGE_HOST) return WebResourceResponse("image/png", null, ByteArray(0).inputStream())
    if (req.requestHeaders["Accept"]?.startsWith("image/") != true) return null
    val url = EdgeAccess.imageUrl(req.url.toString(), Resources.getSystem().displayMetrics.widthPixels) ?: return null
    return runCatching {
      val r = send(Request.Builder().url(url).build())
      val body = r.body
      if (!r.isSuccessful || body == null) {
        r.close()
        return null
      }
      WebResourceResponse(body.contentType()?.let { "${it.type}/${it.subtype}" } ?: "image/*", null, body.byteStream())
    }.getOrNull()
  }
}
