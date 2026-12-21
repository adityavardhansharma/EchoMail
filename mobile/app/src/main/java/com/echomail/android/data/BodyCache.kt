package com.echomail.android.data

import android.content.Context

import com.echomail.android.screens.Body
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.job
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import okhttp3.Request
import java.io.File

/**
 * Bounded 12 MB RAM LRU + SQLite WAL gzipped-blob cache ([EchoDb]) for message bodies, with in-flight
 * request deduplication and expired-signed-URL detection.
 */
object BodyCache {
  private const val MAX_RAM_BYTES = 12 * 1024 * 1024
  private const val MAX_SINGLE_BYTES = MAX_RAM_BYTES / 3

  /** After this long over HTTP/3, ask again over OkHttp rather than leave the message waiting. */
  private const val QUIC_WAIT_MS = 8_000L

  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

  private val ram = LinkedHashMap<String, Body>(64, 0.75f, true)
  private var ramBytes = 0
  private val inflight = HashMap<String, CompletableDeferred<Body?>>()

  fun init(context: Context) {
    val legacy = File(context.filesDir, "body-cache-v1")
    if (legacy.exists()) scope.launch { runCatching { legacy.deleteRecursively() } }
  }

  private fun sizeOf(b: Body): Int = ((b.text?.length ?: 0) + (b.html?.length ?: 0)) * 2

  @Synchronized fun get(messageId: String): Body? = ram[messageId]

  @Synchronized fun has(messageId: String): Boolean = ram.containsKey(messageId)

  /** In memory or saved on the phone, so opening it needs no network. Reads the database: not for the main thread. */
  fun onPhone(messageId: String): Boolean = has(messageId) || EchoDb.hasBody(messageId)

  fun put(messageId: String, body: Body, persist: Boolean = true) {
    val sz = sizeOf(body)
    synchronized(this) {
      if (sz <= MAX_SINGLE_BYTES) {
        ram.remove(messageId)?.let { ramBytes -= sizeOf(it) }
        ram[messageId] = body
        ramBytes += sz
        val it = ram.entries.iterator()
        while (ramBytes > MAX_RAM_BYTES && it.hasNext()) {
          val e = it.next()
          if (e.key == messageId) continue
          ramBytes -= sizeOf(e.value)
          it.remove()
        }
      }
    }
    if (!persist) return
    scope.launch {
      runCatching { EchoDb.putBody(messageId, body) }
    }
  }



  /** Fetches a message body (RAM -> SQLite WAL -> deduplicated network fetch) and caches it. */
  suspend fun fetch(m: JsonObject): Body? {
    val id = m.s("id")
    if (id.isEmpty()) return null
    get(id)?.let { return it }
    if (m.bool("bodyIncluded")) {
      val inline = Body(m.str("text"), m.str("html"))
      put(id, inline, persist = false)
      return inline
    }

    val existing: CompletableDeferred<Body?>?
    val mine: CompletableDeferred<Body?>?
    synchronized(this) {
      ram[id]?.let { return it }
      existing = inflight[id]
      if (existing == null) {
        mine = CompletableDeferred()
        inflight[id] = mine
      } else {
        mine = null
      }
    }
    if (existing != null) return existing.await()

    val deferred = mine!!
    try {
      // 1. Check SQLite WAL cache first (sub-ms hit, survives 2-hour signed URL rotations and restarts).
      val fromDb = withContext(Dispatchers.IO) { EchoDb.getBody(id) }
      if (fromDb != null && (fromDb.html != null || !m.bool("bodyInStorage"))) {
        put(id, fromDb, persist = false)
        deferred.complete(fromDb)
        return fromDb
      }

      // 2. If bodyUrl came from a stale (>2h) cached threadMeta, don't waste 800ms on a 403 -> files:loadBody;
      //    let the fresh live threadMeta provide a valid signed R2 URL moments later.
      val url = m.str("bodyUrl")
      if (m.bool("bodyInStorage") && url != null && EdgeUrl.expired(url)) {
        deferred.complete(null)
        return null
      }

      // 3. Network fetch: R2 Cloudflare Edge URL -> files:loadBody -> mail:body.
      val loaded = runCatching {
        var html: String? = null
        if (m.bool("bodyInStorage") && url != null) {
          Http.sawBlobUrl(url)
          val quic = withTimeoutOrNull(QUIC_WAIT_MS) { Quic.get(url) }
          html = if (quic != null) quic.takeIf { it.code == 200 }?.text() else withContext(Dispatchers.IO) {
            Http.bodies.newCall(Request.Builder().url(url).build()).execute().use { r ->
              if (r.isSuccessful) r.body?.string() else null
            }
          }
        }
        if (html == null && m.bool("bodyInStorage")) {
          html = Api.a("files:loadBody", "messageId" to id).obj.str("html")
        }
        if (html == null) {
          val b = Api.q("mail:body", "messageId" to id).obj
          Body(b.str("text") ?: m.str("text"), b.str("html"))
        } else {
          Body(m.str("text"), html)
        }
      }.getOrNull()

      if (loaded != null) put(id, loaded, persist = true)
      deferred.complete(loaded)
      return loaded
    } finally {
      synchronized(this) { inflight.remove(id) }
    }
  }

  /** Waits for writes under way to reach the disk. */
  suspend fun flush() = scope.coroutineContext.job.children.toList().joinAll()

  @Synchronized fun clear() {
    ram.clear()
    ramBytes = 0
  }
}
