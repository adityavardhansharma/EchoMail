package com.echomail.android.ui

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch

/** What just happened, in the strip above the dock for 4 s, with Undo when it can be undone. */
data class EchoLine(val text: String, val sub: String? = null, val undo: (() -> Unit)? = null, val id: Long)

object Echo {
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
  private var timer: Job? = null
  private var seq = 0L
  val current = MutableStateFlow<EchoLine?>(null)

  fun say(text: String, sub: String? = null, undo: (() -> Unit)? = null, ms: Long = 4_000) {
    timer?.cancel()
    current.value = EchoLine(text, sub, undo, ++seq)
    timer = scope.launch {
      delay(ms)
      current.value = null
    }
  }

  fun clear() {
    timer?.cancel()
    current.value = null
  }
}

fun echo(text: String, sub: String? = null, undo: (() -> Unit)? = null, ms: Long = 4_000) = Echo.say(text, sub, undo, ms)
