package com.echomail.android.data

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

data class Me(
  val username: String,
  val userId: String,
  val resendKind: String?,
  val resendStatus: String?,
  val recoveryCodesLeft: Int,
  val twoFactor: Boolean,
)

/** The signed-in session: the token (kept per deployment) and who it belongs to. */
object Session {
  lateinit var convex: Convex
  var appContext: android.content.Context? = null
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
  private val _token = MutableStateFlow<String?>(null)
  val token: StateFlow<String?> = _token
  val me = MutableStateFlow<Me?>(null)
  private var meJob: Job? = null

  fun init(c: Convex) {
    convex = c
    _token.value = Prefs.sessionToken
    _token.value?.let { started(it) }
  }

  /** The token of a signed-in screen. Screens behind the sign-in gate always have one. */
  val t: String get() = _token.value ?: ""

  fun begin(token: String) {
    Prefs.sessionToken = token
    appContext?.let { Notifier.schedule(it) }
    _token.value = token
    started(token)
  }

  private fun started(token: String) {
    scope.launch { runCatching { convex.mutation("sessions:touch", args("sessionToken" to token)) } }
    scope.launch { EdgeAccess.refresh() }
    ThreadStore.start(token)
    meJob?.cancel()
    meJob = scope.launch {
      convex.watch("sessions:me", args("sessionToken" to token)).collect { live ->
        if (_token.value != token) return@collect
        if (live is Live.Value) {
          val o = live.value as? JsonObject
          if (o == null) {
            // The server no longer knows this token: signed out elsewhere, password changed, or expired.
            forget()
          } else {
            me.value = Me(
              username = o.s("username"),
              userId = o.s("userId"),
              resendKind = o.o("resend").str("kind"),
              resendStatus = o.o("resend").str("status"),
              recoveryCodesLeft = o.int("recoveryCodesLeft"),
              twoFactor = o.bool("twoFactor"),
            )
          }
        }
      }
    }
  }

  suspend fun signOut(everywhere: Boolean = false) {
    val token = _token.value ?: return
    runCatching { convex.mutation(if (everywhere) "sessions:signOutEverywhere" else "sessions:signOut", args("sessionToken" to token)) }
    forget()
  }

  private fun forget() {
    Prefs.putString("notifySeenAt", null)
    appContext?.let { androidx.work.WorkManager.getInstance(it).cancelUniqueWork("new-mail") }
    meJob?.cancel()
    Prefs.sessionToken = null
    ThreadStore.clear()
    ThreadCache.clear()
    BodyCache.clear()
    ThreadPrefetcher.clear()
    EchoDb.clearAll()
    Http.clearCache()
    EdgeAccess.clear()
    com.echomail.android.screens.FrameHeightCache.clear()
    com.echomail.android.screens.RenderCache.clear()
    com.echomail.android.screens.WebViewPool.trim()
    me.value = null
    _token.value = null
  }
}
