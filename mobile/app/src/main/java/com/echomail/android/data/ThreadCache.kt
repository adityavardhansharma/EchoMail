package com.echomail.android.data

import android.content.Context
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import java.io.File

/**
 * Bounded RAM + disk cache for `mail:threadMeta` and `shared:threadMeta`.
 *
 * Opening any recently viewed or prefetched thread renders immediately from RAM (<0.1 ms) or disk (~2 ms)
 * while Convex's live subscription silently refreshes in the background. Negative-caching `shared:threadMeta`
 * (`meta == null`) prevents `TeamPanel` from causing layout jumps.
 */
object ThreadCache {
  private const val MAX_RAM = 150
  private const val MAX_DISK = 150

  data class SharedEntry(val meta: JsonObject?)

  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private var dir: File? = null

  private val metaRam = object : LinkedHashMap<String, JsonObject>(64, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, JsonObject>?): Boolean = size > MAX_RAM
  }

  private val sharedRam = object : LinkedHashMap<String, SharedEntry>(64, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, SharedEntry>?): Boolean = size > MAX_RAM
  }

  fun init(context: Context) {
    dir = File(context.filesDir, "thread-cache-v1").apply { mkdirs() }
  }

  @Synchronized fun getMeta(threadId: String): JsonObject? = metaRam[threadId]

  @Synchronized fun hasMeta(threadId: String): Boolean = metaRam.containsKey(threadId)

  @Synchronized fun putMeta(threadId: String, meta: JsonObject) {
    metaRam[threadId] = meta
    val d = dir ?: return
    val encoded = meta.encode()
    scope.launch {
      runCatching {
        File(d, safeName("m_$threadId")).writeText(encoded)
        trimDisk(d)
      }
    }
  }

  suspend fun loadMeta(threadId: String): JsonObject? {
    getMeta(threadId)?.let { return it }
    val d = dir ?: return null
    val parsed = withContext(Dispatchers.IO) {
      runCatching {
        val f = File(d, safeName("m_$threadId"))
        if (!f.exists()) return@runCatching null
        parseJson(f.readText()) as? JsonObject
      }.getOrNull()
    }
    if (parsed != null) {
      synchronized(this) { metaRam[threadId] = parsed }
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
    val d = dir ?: return
    scope.launch { runCatching { d.listFiles()?.forEach { it.delete() } } }
  }

  private fun safeName(raw: String): String =
    raw.replace(Regex("[^A-Za-z0-9._-]"), "_").take(120) + ".json"

  private fun trimDisk(d: File) {
    val files = d.listFiles() ?: return
    if (files.size <= MAX_DISK) return
    files.sortByDescending { it.lastModified() }
    for (i in MAX_DISK until files.size) {
      runCatching { files[i].delete() }
    }
  }
}
