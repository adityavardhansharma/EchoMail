package com.echomail.android

import android.app.Application
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import com.echomail.android.data.BodyCache
import com.echomail.android.data.Config
import com.echomail.android.data.Convex
import com.echomail.android.data.EchoDb
import com.echomail.android.data.Http
import com.echomail.android.data.Prefs
import com.echomail.android.data.Session
import com.echomail.android.data.ThreadCache
import com.echomail.android.data.ThreadStore

class EchoApp : Application(), androidx.work.Configuration.Provider {
  override val workManagerConfiguration get() = androidx.work.Configuration.Builder().build()
  override fun onCreate() {
    super.onCreate()
    Prefs.init(this)
    com.echomail.android.data.OpenTiming.init()
    com.echomail.android.data.EdgeAccess.init()
    Http.init(this)
    com.echomail.android.data.Quic.init(this)
    EchoDb.init(this)
    ThreadStore.init(this)
    ThreadCache.init(this)
    BodyCache.init(this)
    com.echomail.android.screens.FrameHeightCache.warmFromDb()
    val convex = Convex(Config.url)
    Session.appContext = this
    Session.init(convex)
    // Opens WorkManager's own database: nothing on screen waits for it, so it isn't done on the main thread.
    CoroutineScope(Dispatchers.IO).launch { runCatching { com.echomail.android.data.Notifier.schedule(this@EchoApp) } }
    // The live connection sleeps a while after the app goes to the background and wakes when it comes back.
    ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
      override fun onStart(owner: LifecycleOwner) {
        convex.resume()
        if (Session.token.value != null) Http.warmBlobs()
        // Being in the background empties the WebView pool (onTrimMemory below). Refill it on the way back, in idle
        // moments, or the first email opened after every app switch makes its WebView during the slide.
        com.echomail.android.screens.WebViewPool.prewarm(this@EchoApp)
      }
      override fun onStop(owner: LifecycleOwner) = convex.pause()
    })
  }

  override fun onTrimMemory(level: Int) {
    super.onTrimMemory(level)
    if (level >= TRIM_MEMORY_BACKGROUND) {
      com.echomail.android.screens.WebViewPool.trim()
      com.echomail.android.screens.RenderCache.clear()
    }
  }
}
