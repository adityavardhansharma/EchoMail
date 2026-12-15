package com.echomail.android.data

import android.content.Context
import com.echomail.android.screens.Body
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import okhttp3.Request
import java.io.File

/**
 * Bounded 12 MB RAM LRU + disk cache for message bodies, with in-flight request deduplication.
 *
 * Mirrors desktop's `src/renderer/src/lib/threadData.tsx`:
 * - Synchronous RAM hit on frame 0 (`get(id)`).
 * - Disk fallback across app restarts (up to 250 recent bodies).
 * - In-flight deduplication so a prefetched body and an active ThreadScreen share one network call.
 */
object BodyCache {
  private const val MAX_RAM_BYTES = 12 * 1024 * 1024
  private const val MAX_SINGLE_BYTES = MAX_RAM_BYTES / 3
  private const val MAX_DISK_FILES = 250
  private const val MAX_DISK_HTML_CHARS = 250_000

  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private var dir: File? = null

  private val ram = LinkedHashMap<String, Body>(64, 0.75f, true)
  private var ramBytes = 0
  private val inflight = HashMap<String, CompletableDeferred<Body?>>()

  fun init(context: Context) {
    dir = File(context.filesDir, "body-cache-v1").apply { mkdirs() }
  }

  private fun sizeOf(b: Body): Int = ((b.text?.length ?: 0) + (b.html?.length ?: 0)) * 2

  @Synchronized fun get(messageId: String): Body? = ram[messageId]

  @Synchronized fun has(messageId: String): Boolean = ram.containsKey(messageId)

  @Synchronized fun put(messageId: String, body: Body, persist: Boolean = true) {
    val sz = sizeOf(body)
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
    if (!persist) return
    val d = dir ?: return
    if ((body.html?.length ?: 0) > MAX_DISK_HTML_CHARS) return
    val encoded = args("text" to body.text, "html" to body.html).encode()
    scope.launch {
      runCatching {
        File(d, safeName(messageId)).writeText(encoded)
        trimDisk(d)
      }
    }
  }

  /** Fetches a message body (RAM -> disk -> deduplicated network fetch) and caches it. */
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
      // 1. Check disk cache first (instant offline / restart hit).
      val fromDisk = readDisk(id)
      if (fromDisk != null && (fromDisk.html != null || !m.bool("bodyInStorage"))) {
        put(id, fromDisk, persist = false)
        deferred.complete(fromDisk)
        return fromDisk
      }

      // 2. Network fetch: R2 Cloudflare Edge URL -> files:loadBody -> mail:body.
      val loaded = runCatching {
        var html: String? = null
        val url = m.str("bodyUrl")
        if (m.bool("bodyInStorage") && url != null) {
          html = withContext(Dispatchers.IO) {
            Http.client.newCall(Request.Builder().url(url).build()).execute().use { r ->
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

  private suspend fun readDisk(messageId: String): Body? {
    val d = dir ?: return null
    return withContext(Dispatchers.IO) {
      runCatching {
        val f = File(d, safeName(messageId))
        if (!f.exists()) return@runCatching null
        val o = parseJson(f.readText()) as? JsonObject ?: return@runCatching null
        Body(o.str("text"), o.str("html"))
      }.getOrNull()
    }
  }

  @Synchronized fun clear() {
    ram.clear()
    ramBytes = 0
    val d = dir ?: return
    scope.launch { runCatching { d.listFiles()?.forEach { it.delete() } } }
  }

  private fun safeName(raw: String): String =
    raw.replace(Regex("[^A-Za-z0-9._-]"), "_").take(120) + ".json"

  private fun trimDisk(d: File) {
    val files = d.listFiles() ?: return
    if (files.size <= MAX_DISK_FILES) return
    files.sortByDescending { it.lastModified() }
    for (i in MAX_DISK_FILES until files.size) {
      runCatching { files[i].delete() }
    }
  }
}
