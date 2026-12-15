package com.echomail.android.data

import com.echomail.android.ui.Echo
import com.echomail.android.ui.Haptic
import com.echomail.android.ui.echo
import com.echomail.android.ui.haptic
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.util.Calendar

/** Triage: instant on screen, the same mutations as desktop, and Undo in the echo. */
enum class Act(val label: String, val past: String, val folder: String? = null) {
  Done("Done", "Done", "archive"),
  Later("Reply later", "Moved to Reply later", "later"),
  Aside("Set aside", "Set aside", "aside"),
  Inbox("Move to inbox", "Moved to the inbox", "inbox"),
  Trash("Trash", "Moved to trash", "trash"),
  Spam("Spam", "Marked as spam", "spam"),
  NotSpam("Not spam", "Moved to the inbox", "inbox"),
  Pin("Pin", "Pinned"),
  Unpin("Unpin", "Unpinned"),
  Snooze("Snooze", "Snoozed"),
  Read("Mark read", "Marked read"),
  Unread("Mark unread", "Marked unread"),
  Delete("Delete forever", "Deleted"),
}

object Actions {
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
  private val c get() = Session.convex

  private fun describe(rows: List<SyncRow>): String =
    if (rows.size != 1) "${rows.size} threads" else rows[0].let { r -> listOfNotNull(r.participants.firstOrNull()?.short, r.subject).joinToString(" · ") }

  /** Moves each thread back where it was, grouped by its old folder, with its pin and unread state. */
  private suspend fun putBack(before: List<SyncRow>) {
    ThreadStore.restore(before)
    val t = Session.t
    before.groupBy { it.folder }.forEach { (folder, rs) -> c.mutation("mail:move", args("sessionToken" to t, "threadIds" to rs.map { it.id }, "folder" to folder)) }
    before.partition { it.starred }.let { (on, off) ->
      if (on.isNotEmpty()) c.mutation("mail:star", args("sessionToken" to t, "threadIds" to on.map { it.id }, "starred" to true))
      if (off.isNotEmpty()) c.mutation("mail:star", args("sessionToken" to t, "threadIds" to off.map { it.id }, "starred" to false))
    }
    before.filter { it.unread }.takeIf { it.isNotEmpty() }?.let { c.mutation("mail:setUnread", args("sessionToken" to t, "threadIds" to it.map { r -> r.id }, "unread" to true)) }
  }

  fun act(ids: List<String>, what: Act, until: Long? = null, untilLabel: String? = null, silent: Boolean = false) {
    val before = ids.mapNotNull { ThreadStore[it] }
    if (before.isEmpty()) return
    ThreadStore.patch(ids, animate = !silent && what != Act.Read && what != Act.Unread) { r ->
      when {
        what == Act.Snooze -> r.copy(folder = "snoozed", snoozedUntil = until)
        what.folder != null -> r.copy(folder = what.folder, unread = if (what == Act.Done) false else r.unread)
        what == Act.Pin || what == Act.Unpin -> r.copy(starred = what == Act.Pin)
        what == Act.Read || what == Act.Unread -> r.copy(unread = what == Act.Unread)
        what == Act.Delete -> r.copy(folder = "deleted")
        else -> r
      }
    }
    if (!silent) {
      haptic(Haptic.Confirm)
      val text = if (what == Act.Snooze && untilLabel != null) "Snoozed until $untilLabel" else what.past
      val undo: (() -> Unit)? = if (what == Act.Delete) null else ({
        Echo.clear()
        scope.launch { runCatching { putBack(before) }; echo("Put back", describe(before)) }
      })
      echo(text, describe(before), undo)
    }
    scope.launch {
      try {
        val s = args("sessionToken" to Session.t, "threadIds" to ids)
        when (what) {
          Act.Snooze -> c.mutation("mail:snooze", s.with("until" to (until ?: (System.currentTimeMillis() + 3_600_000))))
          Act.Pin, Act.Unpin -> c.mutation("mail:star", s.with("starred" to (what == Act.Pin)))
          Act.Read, Act.Unread -> c.mutation("mail:setUnread", s.with("unread" to (what == Act.Unread)))
          Act.Spam -> c.mutation("mail:markSpam", s.with("spam" to true))
          Act.NotSpam -> c.mutation("mail:markSpam", s.with("spam" to false))
          Act.Delete -> c.mutation("mail:deleteForever", s)
          else -> {
            if (what == Act.Done) c.mutation("mail:setUnread", s.with("unread" to false))
            c.mutation("mail:move", s.with("folder" to what.folder))
          }
        }
      } catch (e: Exception) {
        ThreadStore.restore(before)
        haptic(Haptic.Reject)
        echo("That didn’t go through", e.message?.take(80) ?: "Try again")
      }
    }
  }

  /** Screener: yes lets the sender in (into a category), no sends their mail away. */
  fun screen(id: String, approve: Boolean, kind: Kind? = null) {
    val before = listOfNotNull(ThreadStore[id])
    ThreadStore.patch(listOf(id)) { it.copy(folder = if (approve) "inbox" else "spam", kind = kind ?: it.kind) }
    haptic(Haptic.Confirm)
    echo(if (approve) "Let in" else "Screened out", describe(before))
    scope.launch {
      runCatching { c.mutation("mail:screen", args("sessionToken" to Session.t, "threadId" to id, "approve" to approve, "kind" to kind?.key)) }
        .onFailure { ThreadStore.restore(before); haptic(Haptic.Reject); echo("That didn’t go through", it.message) }
    }
  }

  fun setKind(ids: List<String>, kind: Kind, forSender: Boolean) {
    ThreadStore.patch(ids) { it.copy(kind = kind) }
    echo("Moved to ${kind.label}", if (forSender) "and future mail from them" else null)
    scope.launch { runCatching { c.mutation("mail:setKind", args("sessionToken" to Session.t, "threadIds" to ids, "kind" to kind.key, "forSender" to forSender)) } }
  }

  fun setLabels(ids: List<String>, add: List<String> = emptyList(), remove: List<String> = emptyList()) {
    ThreadStore.patch(ids, animate = false) { r -> r.copy(labels = (r.labels + add - remove.toSet()).distinct()) }
    scope.launch { runCatching { c.mutation("mail:setLabels", args("sessionToken" to Session.t, "threadIds" to ids, "add" to add, "remove" to remove)) } }
  }
}

data class SnoozeOption(val label: String, val at: Long, val whenText: String)

/** Snooze presets that follow the clock: after 17:00 "Later today" becomes "This evening". */
fun snoozeOptions(now: Calendar = Calendar.getInstance()): List<SnoozeOption> {
  val days = arrayOf("Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat")
  fun at(daysAhead: Int, hour: Int): Calendar = (now.clone() as Calendar).apply {
    add(Calendar.DAY_OF_YEAR, daysAhead)
    set(Calendar.HOUR_OF_DAY, hour); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
  }
  fun fmt(c: Calendar) = "${days[c.get(Calendar.DAY_OF_WEEK) - 1]} ${"%02d".format(c.get(Calendar.HOUR_OF_DAY))}:00"
  val out = mutableListOf<SnoozeOption>()
  val hour = now.get(Calendar.HOUR_OF_DAY)
  if (hour < 17) out += SnoozeOption("Later today", at(0, 18).timeInMillis, "Today 18:00")
  else if (hour < 20) out += SnoozeOption("This evening", at(0, 20).timeInMillis, "Today 20:00")
  at(1, 8).let { out += SnoozeOption("Tomorrow morning", it.timeInMillis, fmt(it)) }
  val dow = now.get(Calendar.DAY_OF_WEEK) - 1
  val toSat = ((6 - dow + 7) % 7).let { if (it == 0) 7 else it }
  at(toSat, 9).let { out += SnoozeOption("This weekend", it.timeInMillis, fmt(it)) }
  val toMon = ((1 - dow + 7) % 7).let { if (it == 0) 7 else it }
  at(toMon, 8).let { out += SnoozeOption("Next week", it.timeInMillis, fmt(it)) }
  return out
}
