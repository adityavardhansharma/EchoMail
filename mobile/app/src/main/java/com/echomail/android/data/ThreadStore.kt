package com.echomail.android.data

import android.content.Context
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import java.io.File

/**
 * The phone's thread store, the same design as desktop (src/renderer/src/lib/syncStore.tsx): draw from the copy
 * kept on the phone, then a first page from the server, then one small live query on the change log after the
 * last sequence number. Every list is filtered from here, never subscribed one by one. Actions edit rows here at
 * once; the server's own change for that thread replaces the edit moments later.
 */
object ThreadStore {
  private const val FIRST_PAGE = 200
  private const val PAGE = 200
  private const val KEEP_ON_PHONE = 600
  private const val MAX_ARRIVED = 5
  /** Where earlier versions kept the list: read once, then removed. */
  private const val OLD_FILE = "threads-v1.json"

  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
  private val rows = LinkedHashMap<String, SyncRow>()
  private lateinit var file: File
  @Volatile private var token: String? = null
  private var job: Job? = null
  private var saveJob: Job? = null
  private var head = 0L
  private var cursor: String? = null
  private var complete = false
  private var loadingOlder = false

  private val _version = MutableStateFlow(0)
  /** Bumps on every change; lists recompute from it. */
  val version: StateFlow<Int> = _version
  val ready = MutableStateFlow(false)
  /** Bumps on the user's own edits only (not sync), so lists animate those and nothing else. */
  val edits = MutableStateFlow(0)

  internal data class SelectKey(val box: Box, val addressId: String?, val label: String?) {
    /** Whether [r] is listed there. */
    fun has(r: SyncRow): Boolean {
      val inPlace = when (box) {
        Box.Pinned -> r.starred && r.folder != "trash" && r.folder != "spam"
        Box.Sent -> r.sentAt > 0 && r.folder != "trash"
        Box.Drafts -> false
        Box.Inbox -> r.folder == "inbox" && !r.hidden
        else -> r.folder == box.key
      }
      return inPlace && (addressId == null || r.addressId == addressId) && (label == null || label in r.labels)
    }

    /** Whether a row going from [old] to [new] changes this list. */
    fun touchedBy(old: SyncRow?, new: SyncRow?): Boolean = old != new && ((old != null && has(old)) || (new != null && has(new)))
  }
  private val selectCache = HashMap<SelectKey, List<SyncRow>>()
  private val unreadCache = HashMap<SelectKey, Int>()
  private var labelsCache: List<String>? = null
  /** Threads whose saved row is out of date, or [replaceAll] when all of them are. */
  private val dirty = HashSet<String>()
  private var replaceAll = false

  /**
   * Every change to a row goes through here. Only the lists it is in (or was in) are worked out again; the others
   * keep the very same list object, so the pages showing them have nothing to redo.
   */
  private fun put(id: String, new: SyncRow?): SyncRow? {
    val old = if (new != null) rows.put(id, new) else rows.remove(id)
    if (old == new) return old
    dirty.add(id)
    selectCache.keys.removeAll { it.touchedBy(old, new) }
    unreadCache.keys.removeAll { it.touchedBy(old, new) }
    if (old?.labels != new?.labels) labelsCache = null
    return old
  }

  private fun forgetLists() {
    selectCache.clear()
    unreadCache.clear()
    labelsCache = null
  }

  fun init(context: Context) {
    file = File(context.filesDir, OLD_FILE)
  }

  fun start(t: String) {
    if (token == t) return
    stop()
    token = t
    job = scope.launch {
      readDisk()
      // When disk already gave us a valid change-log head, go straight to delta sync (sync:changes).
      // If the head is too old, the server replies with `reset: true` and follow() calls firstPage().
      if (head <= 0L || rows.isEmpty()) {
        while (isActive && token == t) {
          val ok = runCatching { firstPage(t) }.isSuccess
          if (ok) break
          delay(3_000)
        }
      }
      follow(t)
    }
  }

  fun stop() {
    job?.cancel()
    job = null
    token = null
  }

  /** Signing out forgets everything held for that account. */
  fun clear() {
    stop()
    rows.clear()
    forgetLists()
    dirty.clear()
    replaceAll = false
    head = 0
    cursor = null
    complete = false
    ready.value = false
    runCatching { file.delete() }
    bump(save = false)
  }

  private suspend fun readDisk() {
    var old = false
    val parsed = withContext(Dispatchers.IO) {
      val (at, saved) = EchoDb.loadRows()
      val list = saved.mapNotNull { runCatching { SyncRow.of(parseJson(it) as JsonObject) }.getOrNull() }
      if (list.isNotEmpty()) return@withContext at to list
      if (!file.exists()) return@withContext null
      val o = runCatching { parseJson(file.readText()) as? JsonObject }.getOrNull() ?: return@withContext null
      old = true
      o.long("head") to o.os("rows").map(SyncRow::of)
    } ?: return
    if (parsed.second.isEmpty()) return
    rows.clear()
    replaceAll = old
    forgetLists()
    parsed.second.forEach { rows[it.id] = it }
    head = parsed.first
    ready.value = true
    bump(save = old)
    ThreadPrefetcher.hydrateTop(select(Box.Inbox).take(20).map { it.id })
  }

  private suspend fun firstPage(t: String) {
    val res = Session.convex.query("sync:snapshot", args("sessionToken" to t, "paginationOpts" to args("numItems" to FIRST_PAGE, "cursor" to JsonNull))) as JsonObject
    if (t != token) return
    rows.clear()
    forgetLists()
    replaceAll = true
    res.os("page").forEach { val r = SyncRow.of(it); rows[r.id] = r }
    head = res.long("head")
    complete = res.bool("isDone")
    cursor = res.str("continueCursor")
    ready.value = true
    bump()
    ThreadPrefetcher.hydrateTop(select(Box.Inbox).take(20).map { it.id })
  }

  /** Follows the change log: each answer moves `after` to the new head and asks again. */
  private suspend fun follow(t: String) {
    while (token == t) {
      val after = head
      val live = Session.convex.watch("sync:changes", args("sessionToken" to t, "after" to after), lingerMs = 0)
        .filterIsInstance<Live.Value>()
        .first { v ->
          val o = v.value as? JsonObject
          o == null || o.bool("reset") || o.long("head") != after || o.os("changes").isNotEmpty()
        }
      if (t != token) return
      val res = live.value as? JsonObject ?: return // signed out
      if (res.bool("reset")) {
        runCatching { firstPage(t) }
        continue
      }
      val arrived = ArrayList<SyncRow>()
      for (c in res.os("changes")) {
        val row = c.o("row")?.let(SyncRow::of)
        if (row == null) {
          put(c.s("id"), null)
          continue
        }
        val old = put(row.id, row)
        if (row.unread && row.folder == "inbox" && !row.hidden && row.lastMessageAt > (old?.lastMessageAt ?: 0L)) arrived += row
      }
      head = res.long("head")
      bump()
      // New mail is what gets opened next, whatever page is in front. Catching up after a day away brings many at
      // once; the list's own prefetch covers the ones on screen.
      if (arrived.isNotEmpty()) ThreadPrefetcher.prefetchMany(arrived.sortedByDescending { it.lastMessageAt }.take(MAX_ARRIVED).map { it.id })
    }
  }

  /** Older threads, a page at a time, when a list reaches its end. */
  fun loadOlder() {
    val t = token ?: return
    if (!canLoadOlder || loadingOlder) return
    loadingOlder = true
    scope.launch {
      runCatching {
        // A list read from the phone has no place in the server's pages yet, so paging starts from the top and
        // goes past what is already here. It goes on until something new shows up: the list only asks again when
        // its length changes.
        var found = false
        while (!found && canLoadOlder && t == token) {
          val res = Session.convex.query("sync:snapshot", args("sessionToken" to t, "paginationOpts" to args("numItems" to PAGE, "cursor" to (cursor ?: JsonNull)))) as JsonObject
          if (t != token) break
          for (o in res.os("page")) {
            val r = SyncRow.of(o)
            if (rows.containsKey(r.id)) continue
            put(r.id, r)
            found = true
          }
          complete = res.bool("isDone")
          cursor = res.str("continueCursor")
        }
        if (t == token) bump()
      }
      loadingOlder = false
    }
  }

  val canLoadOlder: Boolean get() = !complete && (cursor != null || rows.isNotEmpty())

  private fun bump(save: Boolean = true) {
    _version.value++
    if (!save) return
    saveJob?.cancel()
    saveJob = scope.launch {
      delay(1_500)
      if (token == null) return@launch
      // Picked out on the main thread (rows is only touched there); encoded and written off it. A normal change is
      // a row or two, where this used to rewrite all of them.
      val all = replaceAll
      val ids = if (all) rows.keys.toList() else dirty.toList()
      val changed = ids.mapNotNull { rows[it] }
      val gone = ids.filter { it !in rows }
      val h = head
      val t = token
      dirty.clear()
      replaceAll = false
      // Not stopped halfway by the next change: these are no longer marked as unsaved.
      withContext(NonCancellable) {
        val ok = withContext(Dispatchers.IO) {
          val saved = changed.map { EchoDb.SavedRow(it.id, it.lastMessageAt, it.toJson().encode()) }
          EchoDb.saveRows(h, saved, gone, all, KEEP_ON_PHONE) { token == t }.also { if (it) file.delete() }
        }
        if (!ok && token == t) {
          dirty.addAll(ids)
          replaceAll = replaceAll || all
        }
      }
    }
  }

  operator fun get(id: String): SyncRow? = rows[id]
  fun all(): Collection<SyncRow> = rows.values

  /** Optimistic edit: shows at once; the server's change replaces it. */
  fun patch(ids: Collection<String>, animate: Boolean = true, edit: (SyncRow) -> SyncRow) {
    for (id in ids) rows[id]?.let { put(id, edit(it)) }
    bump()
    if (animate) edits.value++
  }

  fun restore(list: Collection<SyncRow>) {
    list.forEach { put(it.id, it) }
    bump()
    edits.value++
  }

  /** The rows of one place, newest first. The same list object until one of its rows changes. */
  fun select(box: Box, addressId: String? = null, label: String? = null): List<SyncRow> {
    val key = SelectKey(box, addressId, label)
    selectCache[key]?.let { return it }
    val out = rows.values.filter(key::has)
    val sorted = if (box == Box.Sent) out.sortedByDescending { it.sentAt } else out.sortedByDescending { it.lastMessageAt }
    selectCache[key] = sorted
    return sorted
  }

  fun hasUnread(box: Box, addressId: String? = null): Boolean = unread(box, addressId) > 0
  fun unread(box: Box, addressId: String? = null): Int =
    unreadCache.getOrPut(SelectKey(box, addressId, null)) { select(box, addressId).count { it.unread } }
  fun labels(): List<String> = labelsCache ?: rows.values.flatMap { it.labels }.distinct().sorted().also { labelsCache = it }
}
