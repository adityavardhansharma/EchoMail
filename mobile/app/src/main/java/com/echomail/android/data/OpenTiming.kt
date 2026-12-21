package com.echomail.android.data

import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * How long opening a thread takes: from the tap to its newest message being on screen. Kept on the phone (the last
 * [KEEP] opens) and shown in Settings › This phone, so a slow phone or a regression can be seen without a cable.
 */
object OpenTiming {
  private const val KEEP = 30
  private const val KEY = "openTimes"
  /** Slower than this isn't an open: the phone slept, or the network was away. */
  private const val MAX_MS = 30_000L

  private var pendingId: String? = null
  private var startedAt = 0L

  var times by mutableStateOf<List<Int>>(emptyList())
    private set

  fun init() {
    times = parse(Prefs.string(KEY))
  }

  /** A thread was asked for (tap, Focus mode's next, a notification). */
  fun opened(threadId: String) {
    pendingId = threadId
    startedAt = SystemClock.elapsedRealtime()
  }

  /** One of the thread's bodies is drawn. Only the first one after [opened] counts. */
  fun shown(threadId: String) {
    if (pendingId != threadId) return
    pendingId = null
    val ms = SystemClock.elapsedRealtime() - startedAt
    if (ms > MAX_MS) return
    times = (times + ms.toInt()).takeLast(KEEP)
    Prefs.putString(KEY, times.joinToString(","))
  }

  /** Left before anything showed: not a measurement. */
  fun abandoned(threadId: String) {
    if (pendingId == threadId) pendingId = null
  }

  fun parse(raw: String?): List<Int> = raw?.split(',')?.mapNotNull { it.toIntOrNull() }?.takeLast(KEEP) ?: emptyList()

  /** The value [p] (0..1) of the way through the sorted times, or null with none. */
  fun percentile(all: List<Int>, p: Double): Int? =
    if (all.isEmpty()) null else all.sorted()[((all.size - 1) * p).toInt()]
}
