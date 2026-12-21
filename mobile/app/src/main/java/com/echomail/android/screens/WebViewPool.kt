package com.echomail.android.screens

import android.annotation.SuppressLint
import android.content.Context
import android.content.MutableContextWrapper
import android.os.Looper
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewOutcomeReceiver
import androidx.webkit.WebViewStartUpConfig
import androidx.webkit.WebViewStartUpResult
import androidx.webkit.WebViewStartupException
import androidx.webkit.WebViewFeature
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import java.util.ArrayDeque
import java.util.concurrent.Executors
import kotlin.math.ceil

/**
 * A small pool of Chromium WebViews made ahead of time, so opening a thread never makes one.
 *
 * [prepare] also loads a page into a spare one before anyone asks for it (Focus mode's next thread); showing that
 * page then takes the WebView over with [takePrepared], already loaded and measured.
 */
object WebViewPool {
  private const val MAX_POOL = 4
  const val PAGE_HOST = "mail.echomail.invalid"
  private const val BASE_URL = "https://$PAGE_HOST/"
  private val pool = ArrayDeque<MailHtmlWebView>(MAX_POOL)
  private var appContext: Context? = null

  class Prepared(
    val docKey: Int,
    val webView: MailHtmlWebView,
    /** The page has replaced the blank one, so there is something to draw. */
    @Volatile var started: Boolean = false,
    @Volatile var painted: Boolean = false,
    @Volatile var heightDp: Int = 0,
  )

  /** Pages loaded ahead, by document. One: only the next thread is a sure enough guess to spend a WebView on. */
  private const val MAX_PREPARED = 1
  private val prepared = LinkedHashMap<Int, Prepared>()

  /**
   * Bumped when the process that draws web pages goes away. Pages on screen are keyed by it, so they are made
   * again with a new WebView.
   */
  var rendererEpoch by androidx.compose.runtime.mutableIntStateOf(0)
    private set

  /**
   * The client every mail WebView has at all times, pooled ones too. Android may kill the page-drawing process to
   * get memory back (often while the app is in the background), and if any WebView leaves that unhandled the whole
   * app is killed with it.
   */
  open class MailClient : WebViewClient() {
    final override fun shouldInterceptRequest(view: WebView, request: android.webkit.WebResourceRequest) = RemoteImages.answer(request)

    final override fun onRenderProcessGone(view: WebView, detail: android.webkit.RenderProcessGoneDetail): Boolean {
      (view as? MailHtmlWebView)?.dead = true
      android.util.Log.w("WebViewPool", "page process gone (crashed: ${detail.didCrash()})")
      rendererGone()
      return true
    }
  }

  /** None of the WebViews work any more (they share one process): drop the spare ones, and redo those on screen. */
  private fun rendererGone() {
    val spare = pool.toList() + prepared.values.map { it.webView }
    if (spare.isEmpty() && epochPending) return
    pool.clear()
    prepared.clear()
    spare.forEach { it.dead = true; runCatching { it.destroy() } }
    // Each WebView reports the loss on its own; they arrive together and count once.
    if (!epochPending) {
      epochPending = true
      android.os.Handler(Looper.getMainLooper()).post {
        epochPending = false
        rendererEpoch++
      }
    }
  }
  private var epochPending = false

  /** Custom WebView that never intercepts vertical scroll gestures and reports exact scaled dp heights. */
  class MailHtmlWebView(context: Context) : WebView(context) {
    /** Its page process is gone: it can only be destroyed. */
    var dead = false
    var onContentHeight: ((Int) -> Unit)? = null
    private var lastReportedHeight = 0
    private var heightPending = false
    private val reportRunnable = Runnable {
      heightPending = false
      val h = measuredContentHeightDp()
      if (h > 0 && h != lastReportedHeight) {
        lastReportedHeight = h
        onContentHeight?.invoke(h)
      }
    }

    @Suppress("DEPRECATION")
    fun measuredContentHeightDp(): Int {
      val ch = contentHeight
      if (ch <= 0) return 0
      val density = resources.displayMetrics.density.takeIf { it > 0f } ?: 1f
      val s = scale
      val px = if (s > 0f) ch * s else ch * density
      return ceil(px / density).toInt()
    }

    override fun onTouchEvent(event: MotionEvent?): Boolean {
      parent?.requestDisallowInterceptTouchEvent(false)
      return super.onTouchEvent(event)
    }

    override fun overScrollBy(
      deltaX: Int, deltaY: Int, scrollX: Int, scrollY: Int,
      scrollRangeX: Int, scrollRangeY: Int, maxOverScrollX: Int, maxOverScrollY: Int,
      isTouchEvent: Boolean,
    ): Boolean {
      return super.overScrollBy(deltaX, 0, scrollX, 0, scrollRangeX, 0, maxOverScrollX, 0, isTouchEvent)
    }

    override fun invalidate() {
      super.invalidate()
      if (!heightPending && onContentHeight != null) {
        val h = measuredContentHeightDp()
        if (h > 0 && h != lastReportedHeight) {
          heightPending = true
          postDelayed(reportRunnable, 32L)
        }
      }
    }

    /**
     * Runs [then] once what the page holds right now can be drawn. onPageCommitVisible says the same, but only to
     * the client set at that moment and only for a WebView in a window, so a page loaded ahead never hears it; and
     * onPageFinished waits for every remote image. A newer load makes an older call void.
     */
    fun whenDrawable(then: () -> Unit) {
      val load = loads
      androidx.webkit.WebViewCompat.postVisualStateCallback(this, load.toLong()) { if (load == loads && !dead) then() }
    }
    private var loads = 0

    /** Loads a message's page. */
    fun show(doc: String) {
      loads++
      loadDataWithBaseURL(BASE_URL, doc, "text/html", "utf-8", null)
    }

    fun resetHeightTracking() {
      loads++
      removeCallbacks(reportRunnable)
      heightPending = false
      lastReportedHeight = 0
    }
  }

  /**
   * Pre-warms [count] WebViews one per main-thread idle pass so multi-message threads never cold-create on tap.
   * Creating one costs 50-150 ms on the main thread; up to 3 can be preparing at once, so 3 are kept ready.
   */
  fun prewarm(context: Context, count: Int = 3) {
    val app = context.applicationContext
    appContext = app
    if (prewarming) return
    prewarming = true
    if (started) return fill(app, count)
    // The first WebView of a process also loads Chromium itself, 100 ms or more on the main thread in one go. This
    // does that on a background thread, and what must be on the main thread in short pieces between frames.
    val worker = Executors.newSingleThreadExecutor()
    val config = WebViewStartUpConfig.Builder(worker).build()
    val then = object : WebViewOutcomeReceiver<WebViewStartUpResult, WebViewStartupException> {
      override fun onResult(result: WebViewStartUpResult) = ready()
      override fun onError(error: WebViewStartupException) = ready()
      private fun ready() {
        worker.shutdown()
        started = true
        fill(app, count)
      }
    }
    runCatching { WebViewCompat.startUpWebView(app, config, then) }.onFailure { then.onError(WebViewStartupException(it.message)) }
  }
  private var started = false

  private fun fill(app: Context, count: Int) {
    val target = count.coerceAtMost(MAX_POOL)
    fun scheduleNext() {
      Looper.myQueue().addIdleHandler {
        if (pool.size < target) runCatching { pool.addLast(create(app)) }.onFailure { prewarming = false; return@addIdleHandler false }
        if (pool.size < target) scheduleNext() else prewarming = false
        false
      }
    }
    scheduleNext()
  }
  private var prewarming = false

  /** Loads [doc] into a spare WebView that is in no window yet. Never makes one: that would drop frames. */
  fun prepare(
    context: Context,
    docKey: Int,
    doc: String,
    allowImages: Boolean,
    dark: Boolean,
    bgArgb: Int,
    widthPx: Int,
    heightPx: Int,
  ) {
    if (prepared.containsKey(docKey) || pool.isEmpty()) return
    while (prepared.size >= MAX_PREPARED) {
      val oldest = prepared.keys.first()
      prepared.remove(oldest)?.let { release(it.webView) }
    }
    val w = borrow(context)
    val entry = Prepared(docKey, w)
    prepared[docKey] = entry
    w.tag = docKey
    w.setBackgroundColor(bgArgb)
    w.settings.blockNetworkImage = !allowImages
    w.settings.loadsImagesAutomatically = true
    if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
      WebSettingsCompat.setAlgorithmicDarkeningAllowed(w.settings, dark)
    }
    if (widthPx > 0 && heightPx > 0) {
      w.measure(
        View.MeasureSpec.makeMeasureSpec(widthPx, View.MeasureSpec.EXACTLY),
        View.MeasureSpec.makeMeasureSpec(heightPx, View.MeasureSpec.AT_MOST),
      )
      w.layout(0, 0, widthPx, heightPx)
    }
    w.onContentHeight = { h ->
      if (h > 0) entry.heightDp = h
    }
    w.webViewClient = object : MailClient() {
      override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
        entry.started = true
      }

      override fun onPageCommitVisible(view: WebView, url: String?) {
        entry.painted = true
        val h = w.measuredContentHeightDp()
        if (h > 0) entry.heightDp = h
      }

      override fun onPageFinished(view: WebView, url: String?) {
        entry.painted = true
        val h = w.measuredContentHeightDp()
        if (h > 0) entry.heightDp = h
      }
    }
    w.show(doc)
  }

  /** Adopts an already-prepared WebView if it matches [docKey], else returns null. */
  fun takePrepared(context: Context, docKey: Int): Prepared? {
    val cur = prepared.remove(docKey) ?: return null
    (cur.webView.context as? MutableContextWrapper)?.baseContext = context
    return cur
  }



  /** Whether a page can be shown without making a WebView, which costs 50-150 ms on the main thread. */
  fun canServe(docKey: Int): Boolean = pool.isNotEmpty() || prepared.containsKey(docKey)

  fun borrow(context: Context): MailHtmlWebView {
    val app = context.applicationContext
    appContext = app
    val w = if (pool.isNotEmpty()) pool.removeFirst() else create(app)
    (w.context as? MutableContextWrapper)?.baseContext = context
    w.resetHeightTracking()
    w.onResume()
    return w
  }

  fun release(w: MailHtmlWebView) {
    // Immediate cheap detach on the transition frame (0 ms).
    w.onContentHeight = null
    w.resetHeightTracking()
    w.webViewClient = MailClient()
    w.tag = null
    (w.parent as? ViewGroup)?.removeView(w)
    val app = appContext
    if (app != null) {
      (w.context as? MutableContextWrapper)?.baseContext = app
    }
    if (w.dead) {
      runCatching { w.destroy() }
      return
    }
    // Defer Chromium IPC teardown off the closing animation frame.
    Looper.myQueue().addIdleHandler {
      runCatching {
        if (w.dead) {
          w.destroy()
          return@runCatching
        }
        w.stopLoading()
        if (app != null && pool.size < MAX_POOL) {
          w.loadUrl("about:blank")
          w.clearHistory()
          w.onPause()
          pool.addLast(w)
        } else {
          w.destroy()
        }
      }
      false
    }
  }

  /** Frees pooled and prepared WebViews under memory pressure or on sign-out. */
  fun trim() {
    prepared.values.forEach { runCatching { it.webView.destroy() } }
    prepared.clear()
    while (pool.isNotEmpty()) {
      runCatching { pool.removeFirst().destroy() }
    }
  }

  @SuppressLint("SetJavaScriptEnabled")
  private fun create(app: Context): MailHtmlWebView {
    return MailHtmlWebView(MutableContextWrapper(app)).apply {
      webViewClient = MailClient()
      layoutParams = ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT,
      )
      isVerticalScrollBarEnabled = false
      isHorizontalScrollBarEnabled = false
      overScrollMode = WebView.OVER_SCROLL_NEVER
      isNestedScrollingEnabled = false
      settings.apply {
        javaScriptEnabled = false
        allowFileAccess = false
        allowContentAccess = false
        domStorageEnabled = false
        setSupportZoom(false)
        builtInZoomControls = false
        displayZoomControls = false
        loadWithOverviewMode = true
        useWideViewPort = true
        cacheMode = WebSettings.LOAD_DEFAULT
        textZoom = 100
        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      }
    }
  }
}
