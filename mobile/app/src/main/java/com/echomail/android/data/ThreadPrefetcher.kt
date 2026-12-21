package com.echomail.android.data

import android.net.ConnectivityManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.serialization.json.JsonObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/**
 * Background prefetcher mirroring desktop's `ThreadPrefetch` + `usePrewarm`.
 *
 * Silently hydrates `mail:threadMeta` and open message bodies into [ThreadCache] + [BodyCache] + [EchoDb]
 * in two lanes: the thread under the finger (4 at once, first) and background warming (3 at once, waits
 * for the first lane). Never blocks body downloads on `shared:threadMeta`,
 * and proactively warms the top 20 inbox threads on startup/sync so taps hit RAM in <1 ms.
 */
object ThreadPrefetcher {
  private const val COOLDOWN_MS = 60_000L
  private const val MAX_BATCH = 20
  private const val NETWORK_HYDRATE = 8
  private const val MAX_DOWNLOAD = 5
  @Volatile private var hydratedFor: String? = null

  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  /** Background (list, startup, neighbours): kept small so it never crowds out what the user opens. */
  private val gate = Semaphore(3)
  private val urgentGate = Semaphore(4)
  private val urgentActive = AtomicInteger(0)
  private const val MAX_YIELD_MS = 2_000L
  private const val LIVE_WAIT_MS = 15_000L
  /** Long enough to cover the tap and the slide-in; ThreadScreen holds it from then on. */
  private const val LIVE_LINGER_MS = 15_000L
  private val recent = ConcurrentHashMap<String, Long>()
  private val inflight = ConcurrentHashMap.newKeySet<String>()
  private val urgentInflight = ConcurrentHashMap.newKeySet<String>()

  /**
   * Whether the phone's copy of a thread is behind its row in the list. The list is live and the copy isn't: a
   * reply that arrived since would only be fetched after the tap, body and all.
   */
  fun behind(meta: JsonObject, row: SyncRow?): Boolean =
    row != null && (meta.long("lastMessageAt") < row.lastMessageAt || meta.int("messageCount") < row.messageCount)

  /** High-priority prewarm on touch-down (skips threads already warm in RAM to avoid scroll-start storms). */
  fun touch(threadId: String) {
    if (Session.t.isEmpty() || threadId.isEmpty()) return
    Http.warmBlobs()
    val cached = ThreadCache.getMeta(threadId)
    if (cached != null && !behind(cached, ThreadStore[threadId])) {
      scope.launch { warmOpenBodies(cached) }
      return
    }
    // Subscribe to threadMeta now, ~100 ms before ThreadScreen would: the screen's liveState() uses the same
    // query and arguments, so it picks up this subscription (and its answer) instead of starting its own, and
    // the server builds the payload once rather than once over HTTP and again over the socket.
    openLive(threadId)
    prefetch(threadId, withShared = true, urgent = true)
  }

  private fun openLive(threadId: String) {
    val a = args("sessionToken" to Session.t, "threadId" to threadId)
    scope.launch {
      val v = withTimeoutOrNull(LIVE_WAIT_MS) {
        Session.convex.watch("mail:threadMeta", a, lingerMs = LIVE_LINGER_MS).filterIsInstance<Live.Value>().first()
      } ?: return@launch
      val meta = v.value as? JsonObject ?: return@launch
      ThreadCache.putMeta(threadId, meta)
      warmOpenBodies(meta)
    }
  }

  /** Proactively hydrates top inbox threads from SQLite into RAM, then fetches any network misses. */
  fun hydrateTop(ids: List<String>) {
    if (Session.t.isEmpty() || ids.isEmpty()) return
    // The store calls this after reading disk and again after a snapshot; once per session is enough.
    if (hydratedFor == Session.t) return
    hydratedFor = Session.t
    val targets = ids.take(MAX_BATCH)
    val rows = targets.associateWith { ThreadStore[it] }
    scope.launch {
      // First pass: warm RAM from SQLite WAL in milliseconds (zero network).
      val missing = ArrayList<String>(targets.size)
      for (id in targets) {
        val meta = ThreadCache.loadMeta(id)
        if (meta != null && !behind(meta, rows[id]) && !linksRanOut(meta)) warmOpenBodies(meta) else missing.add(id)
      }
      // Second pass: fetch uncached threads over the network, but only the first few. Fetching all 20 (each a
      // threadMeta plus up to 3 bodies) at startup is the storm a first tap ends up waiting behind.
      if (!savingData()) for (id in missing.take(NETWORK_HYDRATE)) prefetch(id, row = rows[id])
    }
  }

  /** Data Saver is on and this network counts data: fetch what is opened, guess at nothing. */
  private fun savingData(): Boolean = runCatching {
    val cm = Session.appContext?.getSystemService(ConnectivityManager::class.java) ?: return false
    cm.isActiveNetworkMetered && cm.restrictBackgroundStatus == ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED
  }.getOrDefault(false)

  /** Prefetches a batch of visible or upcoming threads (capped at [MAX_BATCH]). */
  fun prefetchMany(ids: List<String>) {
    if (Session.t.isEmpty() || savingData()) return
    var queued = 0
    for (id in ids) {
      if (queued >= MAX_BATCH) break
      if (id.isEmpty()) continue
      val row = ThreadStore[id]
      val cached = ThreadCache.getMeta(id)
      val stale = cached != null && behind(cached, row)
      if (cached != null && !stale && isWarm(id)) continue
      prefetch(id, force = stale, row = row)
      queued++
    }
  }

  /** [row] is the thread's row in the list, to tell whether the phone's copy is behind it. */
  private fun prefetch(threadId: String, force: Boolean = false, withShared: Boolean = false, urgent: Boolean = false, row: SyncRow? = null) {
    if (Session.t.isEmpty() || threadId.isEmpty()) return
    val now = System.currentTimeMillis()
    if (!force && !urgent) {
      val last = recent[threadId]
      if (last != null && now - last < COOLDOWN_MS) return
    }
    // A thread under the finger skips the background queue: it may be sitting there behind 20 others.
    if (urgent) {
      if (!urgentInflight.add(threadId)) return
    } else if (!inflight.add(threadId)) {
      return
    }
    recent[threadId] = now

    scope.launch {
      var loaded = false
      if (urgent) urgentActive.incrementAndGet()
      try {
        if (urgent) {
          urgentGate.withPermit { loaded = load(threadId, withShared, overHttp = false) }
        } else {
          yieldToUrgent()
          gate.withPermit {
            yieldToUrgent()
            loaded = load(threadId, withShared, row = row)
          }
        }
      } finally {
        // The minute's rest is for threads that are ready. One that failed may be asked for again right away.
        if (!loaded) recent.remove(threadId)
        if (urgent) {
          urgentActive.decrementAndGet()
          urgentInflight.remove(threadId)
        } else {
          inflight.remove(threadId)
        }
      }
    }
  }

  /** Background work waits (briefly) while a thread the user is opening is loading. */
  private suspend fun yieldToUrgent() {
    var waited = 0L
    while (urgentActive.get() > 0 && waited < MAX_YIELD_MS) {
      delay(40)
      waited += 40
    }
  }

  /** False when something it needed didn't arrive (no network, say). */
  private suspend fun load(threadId: String, withShared: Boolean, overHttp: Boolean = true, row: SyncRow? = null): Boolean {
    if (Session.t.isEmpty()) return true
    val meta = ThreadCache.loadMeta(threadId)?.takeUnless { behind(it, row) || linksRanOut(it) }
      ?: if (!overHttp) null else runCatching { Api.q("mail:threadMeta", "threadId" to threadId).obj }.getOrNull()?.also {
        ThreadCache.putMeta(threadId, it)
      }
    val warmed = if (meta != null) warmOpenBodies(meta) else !overHttp
    // shared:threadMeta rebuilds the whole thread payload again on the server, so it is only warmed for
    // the thread about to open (Reply reads it), inside the same limit, never for a whole list.
    if (withShared && ThreadCache.getShared(threadId) == null) {
      runCatching {
        val s = Api.q("shared:threadMeta", "threadId" to threadId).obj
        ThreadCache.putShared(threadId, s)
      }
    }
    return warmed
  }

  /** The messages ThreadScreen opens: the newest, and every one from the first unread on (capped). */
  fun openOnes(meta: JsonObject): List<JsonObject> {
    val messages = meta.os("messages")
    val firstUnread = messages.indexOfFirst { it.bool("unread") }
    return messages.filterIndexed { i, _ -> i == messages.lastIndex || (firstUnread >= 0 && i >= firstUnread) }.takeLast(3)
  }

  /** Whether a body this thread opens on isn't on the phone and its link has run out: only the server can help. */
  private fun linksRanOut(meta: JsonObject): Boolean = openOnes(meta).any { m ->
    val url = m.str("bodyUrl")
    m.bool("bodyInStorage") && url != null && EdgeUrl.expired(url) && !BodyCache.onPhone(m.s("id"))
  }

  private suspend fun warmOpenBodies(meta: JsonObject): Boolean {
    val open = openOnes(meta)
    // Fetched together, not one after another: each is its own round trip to the edge.
    return coroutineScope {
      open.filter { it.s("id").isNotEmpty() }.map { m ->
        async(Dispatchers.Default) {
          val body = BodyCache.fetch(m) ?: return@async false
          com.echomail.android.screens.RenderCache.warm(m, body)
          true
        }
      }.awaitAll().all { it }
    }
  }

  /**
   * For the background check: saves these threads and the bodies they open on to the phone, and returns when they
   * are written (the process may end right after). Opening the app from the notification then needs no network.
   */
  suspend fun download(threadIds: List<String>) {
    if (Session.t.isEmpty() || savingData()) return
    for (id in threadIds.take(MAX_DOWNLOAD)) {
      val meta = runCatching { Api.q("mail:threadMeta", "threadId" to id).obj }.getOrNull() ?: continue
      ThreadCache.putMeta(id, meta)
      for (m in openOnes(meta)) BodyCache.fetch(m)
    }
    ThreadCache.flush()
    BodyCache.flush()
  }

  private fun isWarm(threadId: String): Boolean {
    val last = recent[threadId] ?: return false
    return System.currentTimeMillis() - last < COOLDOWN_MS
  }

  fun clear() {
    recent.clear()
    inflight.clear()
    urgentInflight.clear()
    hydratedFor = null
  }
}
