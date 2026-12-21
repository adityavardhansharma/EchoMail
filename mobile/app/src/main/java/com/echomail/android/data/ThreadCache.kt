package com.echomail.android.data

import android.content.Context
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.job
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import java.io.File

/**
 * Bounded RAM LRU + SQLite WAL ([EchoDb]) cache for `mail:threadMeta` and `shared:threadMeta`.
 *
 * Exposes an observable [observeMeta] [StateFlow] so an active `ThreadScreen` immediately renders when
 * `ThreadPrefetcher` finishes a touch-down or background fetch, and offloads all JSON encoding + SQLite
 * writes strictly to `Dispatchers.IO` (never on the main thread).
 */
object ThreadCache {
  private const val MAX_RAM = 200

  data class SharedEntry(val meta: JsonObject?)

  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

  private val metaRam = object : LinkedHashMap<String, JsonObject>(64, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, JsonObject>?): Boolean = size > MAX_RAM
  }

  private val sharedRam = object : LinkedHashMap<String, SharedEntry>(64, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, SharedEntry>?): Boolean = size > MAX_RAM
  }

  private val activeFlows = HashMap<String, MutableStateFlow<JsonObject?>>()

  fun init(context: Context) {
    // Clean up legacy per-file directory from earlier builds in the background.
    val legacy = File(context.filesDir, "thread-cache-v1")
    if (legacy.exists()) scope.launch { runCatching { legacy.deleteRecursively() } }
  }

  @Synchronized fun getMeta(threadId: String): JsonObject? = metaRam[threadId]

  @Synchronized fun hasMeta(threadId: String): Boolean = metaRam.containsKey(threadId)

  @Synchronized fun observeMeta(threadId: String): StateFlow<JsonObject?> =
    activeFlows.getOrPut(threadId) { MutableStateFlow(metaRam[threadId]) }

  @Synchronized fun releaseObserver(threadId: String) {
    activeFlows.remove(threadId)
  }

  fun putMeta(threadId: String, meta: JsonObject) {
    val flow: MutableStateFlow<JsonObject?>?
    synchronized(this) {
      metaRam[threadId] = meta
      flow = activeFlows[threadId]
    }
    if (flow != null) flow.value = meta
    scope.launch {
      runCatching { EchoDb.putThreadMeta(threadId, meta.encode()) }
    }
  }

  /** Waits for writes under way to reach the disk. */
  suspend fun flush() = scope.coroutineContext.job.children.toList().joinAll()

  suspend fun loadMeta(threadId: String): JsonObject? {
    getMeta(threadId)?.let { return it }
    val parsed = withContext(Dispatchers.IO) {
      val raw = EchoDb.getThreadMeta(threadId) ?: return@withContext null
      runCatching { parseJson(raw) as? JsonObject }.getOrNull()
    }
    if (parsed != null) {
      val flow: MutableStateFlow<JsonObject?>?
      synchronized(this) {
        metaRam[threadId] = parsed
        flow = activeFlows[threadId]
      }
      if (flow != null && flow.value == null) flow.value = parsed
    }
    return parsed
  }

  @Synchronized fun getShared(threadId: String): SharedEntry? = sharedRam[threadId]

  @Synchronized fun putShared(threadId: String, meta: JsonObject?) {
    sharedRam[threadId] = SharedEntry(meta)
  }

  @Synchronized fun clear() {
    metaRam.clear()
    sharedRam.clear()
    activeFlows.values.forEach { it.value = null }
  }
}
