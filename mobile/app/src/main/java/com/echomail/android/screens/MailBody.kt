package com.echomail.android.screens


import android.content.Context
import android.content.Intent
import android.net.Uri
import android.webkit.WebResourceRequest
import android.webkit.WebView

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.onLayoutRectChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature
import com.echomail.android.data.BodyCache
import com.echomail.android.data.bool
import com.echomail.android.data.objs
import com.echomail.android.data.s
import com.echomail.android.data.str
import com.echomail.android.ui.Palette
import com.echomail.android.ui.c
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/** A message body: text, html, and whether it's still on its way. */
data class Body(val text: String?, val html: String?)

/**
 * Bounded LRU cache of measured HTML WebView heights (in dp), persisted in [EchoDb].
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
  val online by com.echomail.android.data.Session.convex.online.collectAsState()
  // Asked again when the connection returns or a fresh link comes, and a few times in between: one lost request
  // on a train used to leave the skeleton up until the thread was reopened.
  LaunchedEffect(id, included, bodyUrl, online) {
    for (wait in RETRY_AFTER_MS) {
      if (body != null && (body?.html != null || !m.bool("bodyInStorage"))) return@LaunchedEffect
      kotlinx.coroutines.delay(wait)
      val loaded = BodyCache.fetch(m)
      if (loaded != null) body = loaded
    }
  }
  return body
}

private val RETRY_AFTER_MS = longArrayOf(0, 1_000, 3_000, 8_000)

/** How a message's HTML renders: a simple native body, or a WebView page ([doc]); and whether it holds remote images. */
class Rendered(val doc: String?, val simple: Boolean, val remote: Boolean, val spanned: android.text.Spanned? = null, val heightGuessDp: Int = 0)

/** Works out [Rendered] for a body as it was sent. A message whose only remote image was a tracker has none left to hold back. */
fun render(raw: String, p: Palette, inline: Map<String, String>): Rendered {
  val html = MailClean.clean(raw)
  val plain = withoutBoilerplate(html)
  if (isSimpleHtml(plain)) return Rendered(null, true, false, parseSimpleHtml(plain))
  return Rendered(mailDocument(html, p, inline), false, hasRemoteImages(html), heightGuessDp = HeightGuess.dp(html))
}

/**
 * [render] on a background thread. Newsletters run to hundreds of KB, and the script strip, the cid
 * replacements and the remote-image scan each walk the whole string: done in composition, that was main-thread
 * work on the frame the thread opened.
 */
@Composable
fun rememberRendered(html: String?, p: Palette, inline: Map<String, String>): Rendered? {
  val key = remember(html, p, inline) { html?.let { RenderCache.key(it, p, inline) } }
  val state = androidx.compose.runtime.produceState(initialValue = key?.let { RenderCache.get(it) }, key) {
    if (html == null || key == null) { value = null; return@produceState }
    RenderCache.get(key)?.let { value = it; return@produceState }
    val r = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) { render(html, p, inline) }
    RenderCache.put(key, r)
    value = r
  }
  return state.value
}

/**
 * Built pages, by body + palette + inline images (~8 MB). Reopening a message, or going back and forth in
 * Focus mode, has its page on the first frame instead of a skeleton frame and another background build.
 */
object RenderCache {
  private const val MAX_CHARS = 4 * 1024 * 1024
  private var chars = 0
  private val map = LinkedHashMap<String, Rendered>(32, 0.75f, true)

  fun key(html: String, p: Palette, inline: Map<String, String>): String =
    "${html.length}:${html.hashCode()}:${p.hashCode()}:${inline.hashCode()}"

  /** Builds a prefetched body's page now, off the main thread, so opening it finds the page ready. */
  fun warm(m: JsonObject, body: Body) {
    val html = body.html ?: return
    val p = com.echomail.android.ui.currentPalette
    val inline = com.echomail.android.data.EdgeUrl.inlineOf(m)
    val key = key(html, p, inline)
    if (get(key) == null) put(key, render(html, p, inline))
  }

  private fun size(r: Rendered) = (r.doc?.length ?: 0) + (r.spanned?.length ?: 0) + 64

  @Synchronized fun get(key: String): Rendered? = map[key]

  @Synchronized fun put(key: String, r: Rendered) {
    map.put(key, r)?.let { chars -= size(it) }
    chars += size(r)
    val it = map.entries.iterator()
    while (chars > MAX_CHARS && it.hasNext()) {
      val e = it.next()
      if (e.key == key) continue
      chars -= size(e.value)
      it.remove()
    }
  }

  @Synchronized fun clear() {
    map.clear()
    chars = 0
  }
}

private val REMOTE_IMG_RE = Regex("<img[^>]+src=[\"']https?:", RegexOption.IGNORE_CASE)

private val TEXT_URL_RE = Regex("(https?://[^\\s<]+)")

fun hasRemoteImages(html: String): Boolean = REMOTE_IMG_RE.containsMatchIn(html)

/**
 * Builds the page a message renders in. Mail is untrusted: scripts never run (JavaScript is off), forms
 * can't submit anywhere, and remote images stay blocked until the sender is allowed.
 *
 * Only declares `color-scheme: dark light` when the email itself defines `prefers-color-scheme`; otherwise
 * declares `light` so Chromium's algorithmic darkening properly darkens light-only newsletters in dark mode.
 */
fun mailDocument(html: String, p: Palette, inline: Map<String, String>): String {
  var body = html
  for ((cid, url) in inline) body = body.replace("cid:$cid", url)
  val bg = css(p.base)
  val ink = css(p.ink)
  val link = css(p.inkSoft)
  val hasOwnDark = body.contains("prefers-color-scheme", ignoreCase = true)
  val colorScheme = if (p.dark && hasOwnDark) "dark light" else "light"
  return """<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="color-scheme" content="$colorScheme">
<style>
html,body{margin:0;padding:0;background:$bg;color:$ink;font:15px/1.6 -apple-system,Roboto,'Segoe UI',sans-serif;word-wrap:break-word;overflow-wrap:anywhere;overflow-x:hidden}
body{padding:2px 0 8px}
img{max-width:100%;height:auto}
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

@Composable
fun MailBodySkeleton(modifier: Modifier = Modifier) {
  val p = c
  Column(modifier.fillMaxWidth().padding(vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
    Box(Modifier.fillMaxWidth(0.92f).height(14.dp).clip(RoundedCornerShape(7.dp)).background(p.lift))
    Box(Modifier.fillMaxWidth(0.78f).height(14.dp).clip(RoundedCornerShape(7.dp)).background(p.lift))
    Box(Modifier.fillMaxWidth(0.58f).height(14.dp).clip(RoundedCornerShape(7.dp)).background(p.lift))
  }
}

/** A page's identity, WITHOUT whether images load, so unblocking them updates in place with no reload flash. */
fun docKeyOf(doc: String, dark: Boolean): Int = doc.hashCode() * 31 + if (dark) 1 else 0

/**
 * Loads the message a thread will open on into a spare WebView, once its body and page have been fetched. Focus
 * mode calls it for the next thread: moving there has no slide to load behind, so the page should already exist.
 */
suspend fun preparePage(context: Context, threadId: String, p: Palette) {
  repeat(AHEAD_TRIES) {
    val m = com.echomail.android.data.ThreadCache.getMeta(threadId)?.get("messages").objs.lastOrNull()
    val html = m?.let { BodyCache.get(it.s("id")) }?.html
    if (m != null && html != null) {
      val rendered = RenderCache.get(RenderCache.key(html, p, com.echomail.android.data.EdgeUrl.inlineOf(m)))
      if (rendered != null) {
        val doc = rendered.doc ?: return
        val metrics = context.resources.displayMetrics
        val width = metrics.widthPixels - (PAGE_MARGIN_DP * metrics.density).toInt()
        WebViewPool.prepare(context, docKeyOf(doc, p.dark), doc, m.bool("imagesAllowed"), p.dark, p.base.toArgb(), width, metrics.heightPixels)
        return
      }
    }
    kotlinx.coroutines.delay(AHEAD_EVERY_MS)
  }
}
private const val AHEAD_TRIES = 20
private const val AHEAD_EVERY_MS = 300L
/** Both sides of a thread together (Thread.kt). */
private const val PAGE_MARGIN_DP = 40

/** How many screens away a page is dropped, and how close it comes before it's made again. */
private const val FAR_SCREENS = 2.5f
private const val NEAR_SCREENS = 1.5f

/** Shows a page that never reported being drawn (WebView can skip onPageCommitVisible while hidden). */
private const val SAFETY_REVEAL_MS = 300L

@Composable
fun MailWebView(
  doc: String,
  allowImages: Boolean,
  dark: Boolean,
  modifier: Modifier = Modifier,
  messageId: String? = null,
  placeholder: (@Composable () -> Unit)? = null,
  onMailto: (String) -> Unit = {},
  heightGuessDp: Int = 0,
  onShown: () -> Unit = {},
) = androidx.compose.runtime.key(WebViewPool.rendererEpoch) {
  MailPage(doc, allowImages, dark, modifier, messageId, placeholder, onMailto, heightGuessDp, onShown)
}

@Composable
private fun MailPage(
  doc: String,
  allowImages: Boolean,
  dark: Boolean,
  modifier: Modifier = Modifier,
  messageId: String? = null,
  placeholder: (@Composable () -> Unit)? = null,
  onMailto: (String) -> Unit = {},
  heightGuessDp: Int = 0,
  onShown: () -> Unit = {},
) {
  val mailto = androidx.compose.runtime.rememberUpdatedState(onMailto)
  val settled = com.echomail.android.ui.LocalNavSettled.current
  val config = LocalConfiguration.current
  val bgArgb = if (dark) com.echomail.android.ui.DarkPalette.base.toArgb() else com.echomail.android.ui.LightPalette.base.toArgb()
  val widthDp = config.screenWidthDp

  val docKey = remember(doc, dark) { docKeyOf(doc, dark) }
  val heightKey = remember(messageId, docKey, widthDp) { "${messageId ?: docKey}:$docKey:$widthDp" }
  var measuredDp by remember(heightKey) { mutableIntStateOf(FrameHeightCache.get(heightKey) ?: 0) }
  var painted by remember(heightKey) { mutableStateOf(false) }
  var revealed by remember(heightKey) { mutableStateOf(false) }

  // The page goes on screen with the thread and moves in with it. Attaching a ready WebView is cheap; only making
  // one would drop frames, so with none to spare it waits for the slide to end.
  val ready = remember(docKey) { WebViewPool.canServe(docKey) }
  val mounted = settled || ready

  // A page far off-screen gives its WebView back and leaves a space of its height: a long thread opened up would
  // otherwise hold one full-height page per message. It returns well before it scrolls into view.
  var far by remember(heightKey) { mutableStateOf(false) }
  val screen = config.screenHeightDp * androidx.compose.ui.platform.LocalDensity.current.density

  // Safety reveal: never leave a message invisible if WebView skips onPageCommitVisible.
  LaunchedEffect(heightKey, mounted, far) {
    if (!mounted || far) return@LaunchedEffect
    kotlinx.coroutines.delay(SAFETY_REVEAL_MS)
    if (!revealed) {
      painted = true
      revealed = true
    }
  }

  val reportHeight = androidx.compose.runtime.rememberUpdatedState<(Int) -> Unit> { h ->
    if (h > 0) {
      val clamped = maxOf(h, 24)
      // Each new height re-lays out the whole thread column; rounding jitter of a dp or two isn't worth it.
      if (measuredDp == 0 || kotlin.math.abs(clamped - measuredDp) > 2) {
        measuredDp = clamped
        FrameHeightCache.put(heightKey, clamped)
      }
      if (painted && !revealed) revealed = true
    }
  }
  // Painted is enough to show it: the height arrives with the same callback (or a frame later), and waiting on
  // both kept the skeleton up until the 550 ms safety timer whenever the height lagged.
  val markPainted = androidx.compose.runtime.rememberUpdatedState<() -> Unit> {
    if (!painted) painted = true
    if (!revealed) revealed = true
  }

  val targetHeight = (if (measuredDp > 0) measuredDp else if (heightGuessDp > 0) heightGuessDp else 180).dp
  val showWebView = mounted && revealed
  LaunchedEffect(heightKey, showWebView) { if (showWebView) onShown() }

  Box(
    modifier = modifier.fillMaxWidth().clipToBounds().onLayoutRectChanged(throttleMillis = 100) { r ->

      val b = r.boundsInWindow
      val away = maxOf(b.top - screen, -b.bottom.toFloat())
      // Two distances, so a page resting near the line doesn't come and go.
      val now = away > screen * (if (far) NEAR_SCREENS else FAR_SCREENS)
      // Only a page whose height is known can be replaced by a space without moving what's below it.
      if (now != far && (!now || measuredDp > 0)) {
        far = now
        if (now) {
          painted = false
          revealed = false
        }
      }
    },
  ) {
    if (mounted && !far) {
      AndroidView(
        modifier = Modifier
          .fillMaxWidth()
          .height(targetHeight)
          .clipToBounds()
          .graphicsLayer { alpha = if (showWebView) 1f else 0f },
        factory = { viewCtx ->
          val pre = WebViewPool.takePrepared(viewCtx, docKey)
          val w = pre?.webView ?: WebViewPool.borrow(viewCtx)
          if (pre != null) {
            if (pre.heightDp > 0) reportHeight.value(pre.heightDp)
            if (pre.painted) markPainted.value() else if (pre.started) w.whenDrawable { markPainted.value() }
            val liveH = w.measuredContentHeightDp()
            if (liveH > 0) reportHeight.value(liveH)
          } else {
            w.setBackgroundColor(bgArgb)
          }
          w.onContentHeight = { h -> reportHeight.value(h) }
          w.webViewClient = object : WebViewPool.MailClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
              val u = request.url
              if (u.scheme == "mailto") mailto.value(u.schemeSpecificPart.substringBefore('?')) else openLink(view.context, u)
              return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
              if (url != "about:blank") w.whenDrawable {
                reportHeight.value(w.measuredContentHeightDp())
                markPainted.value()
              }
            }

            override fun onPageCommitVisible(view: WebView, url: String?) {
              if (url == "about:blank") return
              reportHeight.value(w.measuredContentHeightDp())
              markPainted.value()
            }

            override fun onPageFinished(view: WebView, url: String?) {
              reportHeight.value(w.measuredContentHeightDp())
              markPainted.value()
              view.postDelayed({ reportHeight.value(w.measuredContentHeightDp()) }, 120)
              view.postDelayed({ reportHeight.value(w.measuredContentHeightDp()) }, 350)
            }
          }
          w
        },
        onRelease = { w ->
          WebViewPool.release(w)
        },
        update = { w ->
          if (w.settings.blockNetworkImage != !allowImages) {
            w.settings.blockNetworkImage = !allowImages
            if (allowImages) {
              // Images just unblocked: re-measure once newly unblocked images settle.
              w.postDelayed({ reportHeight.value(w.measuredContentHeightDp()) }, 250)
              w.postDelayed({ reportHeight.value(w.measuredContentHeightDp()) }, 700)
            }
          }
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
            revealed = false
            w.show(doc)
          }
        },
      )
    } else if (measuredDp > 0) {
      Box(Modifier.fillMaxWidth().height(targetHeight))
    }
    if (!showWebView && !far) {
      if (placeholder != null) placeholder() else MailBodySkeleton()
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
