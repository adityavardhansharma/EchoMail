package com.echomail.android.screens

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.view.ViewGroup
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature
import com.echomail.android.data.BodyCache
import com.echomail.android.data.bool
import com.echomail.android.data.s
import com.echomail.android.data.str
import com.echomail.android.ui.Palette
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/** A message body: text, html, and whether it's still on its way. */
data class Body(val text: String?, val html: String?)

/**
 * Bounded LRU cache of measured HTML WebView heights (in dp), matching desktop's `frameHeights`.
 * Reopening a message immediately allocates its exact height on frame 0 with zero reflow jump.
 */
object FrameHeightCache {
  private const val MAX = 500
  private val scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + kotlinx.coroutines.Dispatchers.IO)
  private val map = object : LinkedHashMap<String, Int>(64, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Int>?): Boolean = size > MAX
  }

  fun warmFromDb() {
    scope.launch {
      val saved = com.echomail.android.data.EchoDb.loadAllHeights()
      if (saved.isNotEmpty()) {
        synchronized(this@FrameHeightCache) {
          for ((k, v) in saved) if (!map.containsKey(k)) map[k] = v
        }
      }
    }
  }

  @Synchronized fun get(key: String): Int? = map[key]

  fun put(key: String, heightDp: Int) {
    if (heightDp <= 0) return
    val changed = synchronized(this) {
      val prev = map[key]
      map[key] = heightDp
      prev != heightDp
    }
    if (changed) {
      scope.launch { com.echomail.android.data.EchoDb.putHeight(key, heightDp) }
    }
  }

  @Synchronized fun clear() = map.clear()
}

/**
 * Loads one message's body via [BodyCache]: instant RAM hit on frame 0 (including prefetched bodies),
 * SQLite WAL hit across restarts, or a deduplicated Cloudflare Edge / Convex fetch otherwise.
 */
@Composable
fun rememberBody(m: JsonObject): Body? {
  val id = m.s("id")
  val included = m.bool("bodyIncluded")
  val bodyUrl = m.str("bodyUrl")
  var body by remember(id) {
    mutableStateOf(
      BodyCache.get(id) ?: if (included) Body(m.str("text"), m.str("html")) else null,
    )
  }
  LaunchedEffect(id, included, bodyUrl) {
    if (body != null && (body?.html != null || !m.bool("bodyInStorage"))) return@LaunchedEffect
    val loaded = BodyCache.fetch(m)
    if (loaded != null) body = loaded
  }
  return body
}

private val REMOTE_IMG_RE = Regex("<img[^>]+src=[\"']https?:", RegexOption.IGNORE_CASE)
private val SCRIPT_RE = Regex("<script[\\s\\S]*?</script>", RegexOption.IGNORE_CASE)
private val TEXT_URL_RE = Regex("(https?://[^\\s<]+)")

fun hasRemoteImages(html: String): Boolean = REMOTE_IMG_RE.containsMatchIn(html)

/**
 * Builds the page a message renders in. Mail is untrusted: scripts never run (JavaScript is off), forms
 * can't submit anywhere, and remote images stay blocked until the sender is allowed.
 */
fun mailDocument(html: String, p: Palette, inline: Map<String, String>): String {
  var body = html
  // cid: images that came with the message point at their signed attachment URLs.
  for ((cid, url) in inline) body = body.replace("cid:$cid", url)
  body = SCRIPT_RE.replace(body, "")
  val bg = css(p.base)
  val ink = css(p.ink)
  val link = css(p.inkSoft)
  return """<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="${if (p.dark) "dark light" else "light"}">
<style>
html,body{margin:0;padding:0;background:$bg;color:$ink;font:15px/1.6 -apple-system,Roboto,'Segoe UI',sans-serif;word-wrap:break-word;overflow-wrap:anywhere}
body{padding:2px 0 8px}
img{max-width:100%!important;height:auto!important}
table{max-width:100%!important}
a{color:$ink;text-decoration-color:$link}
pre,code{white-space:pre-wrap}
blockquote{margin:8px 0;padding-left:12px;border-left:2px solid ${css(p.edge)};color:${css(p.inkSoft)}}
</style></head><body>$body</body></html>"""
}

private fun css(c: Color): String = "#%06X".format(c.toArgb() and 0xFFFFFF)

/** Plain text mail, shown the same way: escaped, with links clickable. */
fun textDocument(text: String, p: Palette): String {
  val esc = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
  val linked = TEXT_URL_RE.replace(esc) { "<a href=\"${it.value}\">${it.value}</a>" }
  return mailDocument("<div style=\"white-space:pre-wrap\">$linked</div>", p, emptyMap())
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun MailWebView(
  doc: String,
  allowImages: Boolean,
  dark: Boolean,
  modifier: Modifier = Modifier,
  messageId: String? = null,
  placeholder: (@Composable () -> Unit)? = null,
  onMailto: (String) -> Unit = {},
) {
  val mailto = androidx.compose.runtime.rememberUpdatedState(onMailto)
  val settled = com.echomail.android.ui.LocalNavSettled.current
  val bgArgb = if (dark) com.echomail.android.ui.DarkPalette.base.toArgb() else com.echomail.android.ui.LightPalette.base.toArgb()
  val widthDp = LocalConfiguration.current.screenWidthDp
  val docKey = remember(doc, allowImages) { doc.hashCode() * 31 + if (allowImages) 1 else 0 }
  val heightKey = remember(messageId, docKey, widthDp) { "${messageId ?: docKey}:$docKey:$widthDp" }
  var measuredDp by remember(heightKey) { mutableIntStateOf(FrameHeightCache.get(heightKey) ?: 0) }
  var painted by remember(heightKey) { mutableStateOf(false) }

  // Safety reveal: never leave a message invisible if WebView skips onPageCommitVisible.
  LaunchedEffect(heightKey, settled) {
    if (!settled) return@LaunchedEffect
    kotlinx.coroutines.delay(450)
    if (!painted) painted = true
  }

  val reportHeight = androidx.compose.runtime.rememberUpdatedState<(Int) -> Unit> { h ->
    if (h > 0) {
      val clamped = maxOf(h, 24)
      if (clamped != measuredDp) {
        measuredDp = clamped
        FrameHeightCache.put(heightKey, clamped)
      }
    }
  }
  val markPainted = androidx.compose.runtime.rememberUpdatedState<() -> Unit> {
    if (!painted) painted = true
  }

  val targetHeight = if (measuredDp > 0) measuredDp.dp else 120.dp

  Box(modifier = modifier.fillMaxWidth().clipToBounds()) {
    if (settled) {
      AndroidView(
        modifier = Modifier
          .fillMaxWidth()
          .height(targetHeight)
          .clipToBounds()
          .graphicsLayer { alpha = if (painted) 1f else 0f },
        factory = { ctx ->
          WebViewPool.borrow(ctx).apply {
            setBackgroundColor(bgArgb)
            onContentHeight = { h -> reportHeight.value(h) }
            webViewClient = object : WebViewClient() {
              override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val u = request.url
                if (u.scheme == "mailto") mailto.value(u.schemeSpecificPart.substringBefore('?')) else openLink(view.context, u)
                return true
              }

              override fun onPageCommitVisible(view: WebView, url: String?) {
                reportHeight.value(view.contentHeight)
                markPainted.value()
              }

              override fun onPageFinished(view: WebView, url: String?) {
                reportHeight.value(view.contentHeight)
                markPainted.value()
                view.postDelayed({ reportHeight.value(view.contentHeight) }, 120)
                view.postDelayed({ reportHeight.value(view.contentHeight) }, 350)
              }
            }
          }
        },
        onRelease = { w ->
          WebViewPool.release(w)
        },
        update = { w ->
          if (w.tag != docKey) {
            w.tag = docKey
            w.setBackgroundColor(bgArgb)
            w.settings.blockNetworkImage = !allowImages
            w.settings.loadsImagesAutomatically = true
            if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
              WebSettingsCompat.setAlgorithmicDarkeningAllowed(w.settings, dark)
            }
            w.resetHeightTracking()
            painted = false
            w.loadDataWithBaseURL("https://mail.echomail.invalid/", doc, "text/html", "utf-8", null)
          }
        },
      )
    } else if (measuredDp > 0) {
      Box(Modifier.fillMaxWidth().height(targetHeight))
    }
    if ((!settled || !painted) && placeholder != null) {
      placeholder()
    }
  }
}

fun openLink(context: Context, uri: Uri) {
  runCatching {
    when (uri.scheme) {
      "mailto" -> context.startActivity(Intent(Intent.ACTION_SENDTO, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      "http", "https" -> androidx.browser.customtabs.CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(context, uri)
      else -> context.startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
  }
}
