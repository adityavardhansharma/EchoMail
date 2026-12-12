package com.echomail.android.data

import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import com.echomail.android.ui.Haptic
import com.echomail.android.ui.echo
import com.echomail.android.ui.haptic
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/**
 * Calls to the same Convex functions the desktop calls, by name. The backend must stay compatible with
 * released apps (CLAUDE.md), so the phone adds no functions of its own. These add the session token.
 */
object Api {
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

  private fun withToken(pairs: Array<out Pair<String, Any?>>): JsonObject = args("sessionToken" to Session.t, *pairs)

  suspend fun q(name: String, vararg pairs: Pair<String, Any?>): JsonElement = Session.convex.query(name, withToken(pairs))
  suspend fun m(name: String, vararg pairs: Pair<String, Any?>): JsonElement = Session.convex.mutation(name, withToken(pairs))
  suspend fun a(name: String, vararg pairs: Pair<String, Any?>): JsonElement = Session.convex.action(name, withToken(pairs))

  /**
   * Fire and forget: runs [block], and if it throws, says so in the echo with the server's sentence.
   * [done] runs on success with the result.
   */
  fun run(done: String? = null, quiet: Boolean = false, block: suspend () -> Any?) {
    scope.launch {
      try {
        block()
        if (done != null) {
          haptic(Haptic.Confirm)
          echo(done)
        }
      } catch (e: Exception) {
        if (quiet) return@launch
        haptic(Haptic.Reject)
        echo("That didn’t go through", e.message?.take(90))
      }
    }
  }

  /** Account actions return { ok, error }: the error sentence, or null when it worked. */
  fun errorOf(res: JsonElement): String? {
    val o = res as? JsonObject ?: return null
    return if (o.bool("ok", true)) null else o.s("error", "That didn’t work.")
  }
}

/** A live query with the session token added. Null until the first answer (and while signed out). */
@Composable
fun live(name: String, vararg pairs: Pair<String, Any?>, enabled: Boolean = true): JsonElement? {
  val a = args("sessionToken" to Session.t, *pairs)
  val key = name + a.encode()
  val flow = remember(key, enabled) { if (enabled) Session.convex.watch(name, a) else null } ?: return null
  val state by flow.collectAsState(Live.Loading)
  return (state as? Live.Value)?.value
}

/** Same, but also tells a load error from "still loading". */
@Composable
fun liveState(name: String, vararg pairs: Pair<String, Any?>): Live {
  val a = args("sessionToken" to Session.t, *pairs)
  val key = name + a.encode()
  val flow = remember(key) { Session.convex.watch(name, a) }
  val state by flow.collectAsState(Live.Loading)
  return state
}
