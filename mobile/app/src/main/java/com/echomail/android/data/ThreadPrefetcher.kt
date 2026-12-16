package com.echomail.android.data

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.serialization.json.JsonObject
import java.util.concurrent.ConcurrentHashMap

/**
 * Background prefetcher mirroring desktop's `ThreadPrefetch` + `usePrewarm`.
 *
 * Silently hydrates `mail:threadMeta` and open message bodies into [ThreadCache] + [BodyCache] + [EchoDb]
 * with bounded HTTP/2 concurrency (5 in-flight max). Never blocks body downloads on `shared:threadMeta`,
 * and proactively warms the top 20 inbox threads on startup/sync so taps hit RAM in <1 ms.
 */
object ThreadPrefetcher {
  private const val COOLDOWN_MS = 60_000L
  private const val MAX_BATCH = 20

  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private val gate = Semaphore(5)
  private val recent = ConcurrentHashMap<String, Long>()
  private val inflight = ConcurrentHashMap.newKeySet<String>()

  /** High-priority prewarm on touch-down (skips threads already warm in RAM to avoid scroll-start storms). */
  fun touch(threadId: String) {
    if (Session.t.isEmpty() || threadId.isEmpty()) return
    val cached = ThreadCache.getMeta(threadId)
    if (cached != null) {
      scope.launch { warmOpenBodies(cached) }
      return
    }
    prefetch(threadId, force = false, withShared = true)
  }

  /** Proactively hydrates top inbox threads from SQLite into RAM, then fetches any network misses. */
  fun hydrateTop(ids: List<String>) {
    if (Session.t.isEmpty() || ids.isEmpty()) return
    val targets = ids.take(MAX_BATCH)
    scope.launch {
      // First pass: warm RAM from SQLite WAL in milliseconds (zero network).
      val missing = ArrayList<String>(targets.size)
      for (id in targets) {
        val meta = ThreadCache.loadMeta(id)
        if (meta != null) {
          warmOpenBodies(meta)
        } else {
          missing.add(id)
        }
      }
      // Second pass: fetch uncached threads over HTTP/2.
      if (missing.isNotEmpty()) prefetchMany(missing)
    }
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

  fun prefetch(threadId: String, force: Boolean = false, withShared: Boolean = false) {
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
          val meta = ThreadCache.getMeta(threadId)
            ?: ThreadCache.loadMeta(threadId)
            ?: runCatching { Api.q("mail:threadMeta", "threadId" to threadId).obj }.getOrNull()?.also {
              ThreadCache.putMeta(threadId, it)
            }
          if (meta != null) warmOpenBodies(meta)
          // shared:threadMeta rebuilds the whole thread payload again on the server, so it is only warmed for
          // the thread about to open (Reply reads it), inside the same limit, never for a whole list.
          if (meta != null && withShared && ThreadCache.getShared(threadId) == null) {
            runCatching {
              val s = Api.q("shared:threadMeta", "threadId" to threadId).obj
              ThreadCache.putShared(threadId, s)
            }
          }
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
