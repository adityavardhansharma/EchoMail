package com.echomail.android.screens

import android.annotation.SuppressLint
import android.content.Context
import android.content.MutableContextWrapper
import android.view.MotionEvent
import android.view.ViewGroup
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import java.util.ArrayDeque

/**
 * A small pool of pre-warmed Chromium WebViews.
 *
 * Creating a WebView on Android stalls the main thread for 150–400 ms (Chromium IPC + Skia context setup).
 * Borrowing a warm WebView takes <1 ms, and recycling it on exit avoids paying that cost on every thread.
 * Uses [MutableContextWrapper] so the Activity context is swapped in while attached and reset to
 * [applicationContext] on release (preventing Activity leaks).
 */
object WebViewPool {
  private const val MAX_POOL = 3
  private val pool = ArrayDeque<MailHtmlWebView>(MAX_POOL)
  private var appContext: Context? = null

  /** Custom WebView that never intercepts vertical scroll gestures from the parent Compose scroll container. */
  class MailHtmlWebView(context: Context) : WebView(context) {
    var onContentHeight: ((Int) -> Unit)? = null
    private var lastReportedHeight = 0

    override fun onTouchEvent(event: MotionEvent?): Boolean {
      // Never block parent Compose vertical scrolling; taps and link clicks still reach the WebView.
      parent?.requestDisallowInterceptTouchEvent(false)
      return super.onTouchEvent(event)
    }

    override fun overScrollBy(
      deltaX: Int, deltaY: Int, scrollX: Int, scrollY: Int,
      scrollRangeX: Int, scrollRangeY: Int, maxOverScrollX: Int, maxOverScrollY: Int,
      isTouchEvent: Boolean,
    ): Boolean {
      // Lock vertical scroll inside the WebView so the parent Compose Column owns all vertical scrolling.
      return super.overScrollBy(deltaX, 0, scrollX, 0, scrollRangeX, 0, maxOverScrollX, 0, isTouchEvent)
    }

    override fun invalidate() {
      super.invalidate()
      val h = contentHeight
      if (h > 0 && h != lastReportedHeight) {
        lastReportedHeight = h
        onContentHeight?.invoke(h)
      }
    }

    fun resetHeightTracking() {
      lastReportedHeight = 0
    }
  }

  /** Pre-warms one WebView on idle so the very first HTML email opens without cold-start jank. */
  fun prewarm(context: Context) {
    val app = context.applicationContext
    appContext = app
    if (pool.isEmpty()) {
      runCatching { pool.addLast(create(app)) }
    }
  }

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
    w.onContentHeight = null
    w.resetHeightTracking()
    w.stopLoading()
    w.webViewClient = WebViewClient()
    w.tag = null
    (w.parent as? ViewGroup)?.removeView(w)
    val app = appContext
    if (app != null && pool.size < MAX_POOL) {
      (w.context as? MutableContextWrapper)?.baseContext = app
      w.loadUrl("about:blank")
      w.clearHistory()
      w.onPause()
      pool.addLast(w)
    } else {
      w.destroy()
    }
  }

  /** Frees pooled WebViews under memory pressure or on sign-out. */
  fun trim() {
    while (pool.isNotEmpty()) {
      runCatching { pool.removeFirst().destroy() }
    }
  }

  @SuppressLint("SetJavaScriptEnabled")
  private fun create(app: Context): MailHtmlWebView {
    return MailHtmlWebView(MutableContextWrapper(app)).apply {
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
        useWideViewPort = false
        cacheMode = WebSettings.LOAD_DEFAULT
        textZoom = 100
        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      }
    }
  }
}
