package com.echomail.android.screens

import android.annotation.SuppressLint
import android.content.Context
import android.content.MutableContextWrapper
import android.os.Looper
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
 * Borrowing a warm WebView takes <1 ms. On release, heavy Chromium teardown (`about:blank`, `clearHistory`,
 * `onPause`) is deferred to `Looper.myQueue().addIdleHandler` so closing a thread never hitches a frame.
 */
object WebViewPool {
  private const val MAX_POOL = 3
  private val pool = ArrayDeque<MailHtmlWebView>(MAX_POOL)
  private var appContext: Context? = null

  /** Custom WebView that never intercepts vertical scroll gestures and coalesces height reports off invalidate(). */
  class MailHtmlWebView(context: Context) : WebView(context) {
    var onContentHeight: ((Int) -> Unit)? = null
    private var lastReportedHeight = 0
    private var heightPending = false
    private val reportRunnable = Runnable {
      heightPending = false
      val h = contentHeight
      if (h > 0 && h != lastReportedHeight) {
        lastReportedHeight = h
        onContentHeight?.invoke(h)
      }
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
        val h = contentHeight
        if (h > 0 && h != lastReportedHeight) {
          heightPending = true
          postDelayed(reportRunnable, 32L)
        }
      }
    }

    fun resetHeightTracking() {
      removeCallbacks(reportRunnable)
      heightPending = false
      lastReportedHeight = 0
    }
  }

  /** Pre-warms [count] WebViews one per main-thread idle pass so multi-message threads never cold-create on tap. */
  fun prewarm(context: Context, count: Int = 2) {
    val app = context.applicationContext
    appContext = app
    val target = count.coerceAtMost(MAX_POOL)
    fun scheduleNext() {
      Looper.myQueue().addIdleHandler {
        if (pool.size < target) {
          runCatching { pool.addLast(create(app)) }
          if (pool.size < target) scheduleNext()
        }
        false
      }
    }
    scheduleNext()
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
    // Immediate cheap detach on the transition frame (0 ms).
    w.onContentHeight = null
    w.resetHeightTracking()
    w.webViewClient = WebViewClient()
    w.tag = null
    (w.parent as? ViewGroup)?.removeView(w)
    val app = appContext
    if (app != null) {
      (w.context as? MutableContextWrapper)?.baseContext = app
    }
    // Defer Chromium IPC teardown off the closing animation frame.
    Looper.myQueue().addIdleHandler {
      runCatching {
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
