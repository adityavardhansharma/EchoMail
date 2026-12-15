package com.echomail.android.data

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.serialization.json.JsonObject
import java.util.concurrent.ConcurrentHashMap

/**
 * Background prefetcher mirroring desktop's `ThreadPrefetch` + `usePrewarm`.
 *
 * Silently warms `mail:threadMeta`, `shared:threadMeta`, and open message bodies into [ThreadCache] and
 * [BodyCache] with bounded concurrency (3 in-flight max), so tapping any visible row or advancing in Focus
 * mode opens in 0 ms with zero spinner and zero layout shift.
 */
object ThreadPrefetcher {
  private const val COOLDOWN_MS = 60_000L
  private const val MAX_BATCH = 6

  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private val gate = Semaphore(3)
  private val recent = ConcurrentHashMap<String, Long>()
  private val inflight = ConcurrentHashMap.newKeySet<String>()

  /** High-priority prewarm on touch-down (gives an 80–150 ms head start before onClick fires). */
  fun touch(threadId: String) {
    if (Session.t.isEmpty() || threadId.isEmpty()) return
    prefetch(threadId, force = true)
  }

  /** Prefetches a batch of visible or upcoming threads (capped at [MAX_BATCH]). */
  fun prefetchMany(ids: List<String>) {
    if (Session.t.isEmpty()) return
    var queued = 0
    for (id in ids) {
      if (queued >= MAX_BATCH) break
      if (id.isEmpty()) continue
      if (ThreadCache.hasMeta(id) && isWarm(id)) continue
      prefetch(id, force = false)
      queued++
    }
  }

  fun prefetch(threadId: String, force: Boolean = false) {
    if (Session.t.isEmpty() || threadId.isEmpty()) return
    val now = System.currentTimeMillis()
    if (!force) {
      val last = recent[threadId]
      if (last != null && now - last < COOLDOWN_MS) return
    }
    if (!inflight.add(threadId)) return
    recent[threadId] = now

    scope.launch {
      try {
        gate.withPermit {
          if (Session.t.isEmpty()) return@withPermit
          val metaJob = async {
            ThreadCache.getMeta(threadId)
              ?: ThreadCache.loadMeta(threadId)
              ?: runCatching { Api.q("mail:threadMeta", "threadId" to threadId).obj }.getOrNull()?.also {
                ThreadCache.putMeta(threadId, it)
              }
          }
          val sharedJob = async {
            if (ThreadCache.getShared(threadId) == null) {
              runCatching {
                val s = Api.q("shared:threadMeta", "threadId" to threadId).obj
                ThreadCache.putShared(threadId, s)
              }
            }
          }
          val meta = metaJob.await()
          sharedJob.await()
          if (meta != null) warmOpenBodies(meta)
        }
      } finally {
        inflight.remove(threadId)
      }
    }
  }

  private suspend fun warmOpenBodies(meta: JsonObject) {
    val messages = meta.os("messages")
    if (messages.isEmpty()) return
    val open = messages.filterIndexed { i, m -> i == messages.lastIndex || m.bool("unread") }.takeLast(2)
    for (m in open) {
      val id = m.s("id")
      if (id.isNotEmpty() && !BodyCache.has(id)) {
        BodyCache.fetch(m)
      }
    }
  }

  private fun isWarm(threadId: String): Boolean {
    val last = recent[threadId] ?: return false
    return System.currentTimeMillis() - last < COOLDOWN_MS
  }

  fun clear() {
    recent.clear()
    inflight.clear()
  }
}
