package com.echomail.android.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.background
import com.echomail.android.data.bool
import com.echomail.android.data.long
import com.echomail.android.ui.ago
import androidx.compose.ui.unit.dp
import com.echomail.android.R
import com.echomail.android.data.Api
import com.echomail.android.data.Live
import com.echomail.android.data.Session
import com.echomail.android.data.ThreadCache
import com.echomail.android.data.live
import com.echomail.android.data.liveState
import com.echomail.android.data.obj
import com.echomail.android.data.os
import com.echomail.android.data.s
import com.echomail.android.data.str
import com.echomail.android.ui.Icon
import com.echomail.android.ui.Segments
import com.echomail.android.ui.Sheet
import com.echomail.android.ui.SheetRow
import com.echomail.android.ui.T
import com.echomail.android.ui.W
import com.echomail.android.ui.c
import com.echomail.android.ui.kc
import com.echomail.android.ui.press

/**
 * A thread in a shared inbox: its status, who owns it, and (in later pieces) notes and who else is here.
 * Shows nothing for a thread that isn't shared.
 */
@Composable
fun TeamPanel(threadId: String) {
  val p = c
  val state = liveState("shared:threadMeta", "threadId" to threadId)
  val liveMeta = (state as? Live.Value)?.value?.obj
  androidx.compose.runtime.LaunchedEffect(threadId, state) {
    if (state is Live.Value) ThreadCache.putShared(threadId, liveMeta)
  }
  val meta = when (state) {
    is Live.Value -> liveMeta
    else -> remember(threadId) { ThreadCache.getShared(threadId)?.meta }
  } ?: return
  val viewer = meta.s("role") == "viewer"
  var assigning by remember { mutableStateOf(false) }
  val notes = meta.os("notes")
  val here = meta.os("presence")
  var expanded by remember(threadId) { mutableStateOf(false) }
  val status = meta.s("teamStatus", "open")
  val statusLabel = when (status) { "pending" -> "Waiting"; "done" -> "Done"; else -> "Open" }
  // Presence: tell the team you're here every 20 s while the thread is open, and that you've gone after.
  androidx.compose.runtime.LaunchedEffect(threadId) {
    while (true) {
      runCatching { Api.m("shared:heartbeat", "threadId" to threadId, "state" to "viewing") }
      kotlinx.coroutines.delay(20_000)
    }
  }
  androidx.compose.runtime.DisposableEffect(threadId) {
    onDispose { Api.run(quiet = true) { Api.m("shared:heartbeat", "threadId" to threadId, "state" to "gone") } }
  }
  Column(Modifier.fillMaxWidth().kc(RoundedCornerShape(14.dp), p).padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
    Row(
      Modifier.fillMaxWidth().press(scaleTo = 0.99f) { expanded = !expanded },
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Icon(R.drawable.ic_team, 15.dp, p.inkSoft)
      val noteHint = if (notes.isNotEmpty()) " · ${notes.size} note${if (notes.size == 1) "" else "s"}" else ""
      T("Shared · $statusLabel$noteHint", Modifier.weight(1f), size = 12f, mono = true, color = p.inkFaint, lines = 1)
      T(
        meta.str("assignee")?.let { "with $it" } ?: "unassigned",
        Modifier.press(enabled = !viewer) { assigning = true }.padding(horizontal = 4.dp, vertical = 2.dp),
        size = 12.5f, weight = W.Medium,
      )
      Icon(R.drawable.ic_down, 14.dp, p.inkFaint)
    }
    if (here.isNotEmpty()) {
      Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        androidx.compose.foundation.layout.Box(Modifier.padding(start = 4.dp).clip(RoundedCornerShape(4.dp)).background(p.ink).padding(4.dp))
        T(here.joinToString(", ") { "${it.s("username")} is ${if (it.s("state") == "replying") "replying" else "here"}" }, size = 12.5f, weight = W.Medium)
      }
    }
    if (expanded) {
      // Notes: for the team only, never sent.
      notes.forEach { n ->
        Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(p.well).padding(10.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
          Row(verticalAlignment = Alignment.CenterVertically) {
            T("${n.s("author")} · ${ago(n.long("at"))}", Modifier.weight(1f), size = 11f, mono = true, color = p.inkFaint)
            if (n.bool("mine")) T("Delete", Modifier.press { Api.run { Api.m("shared:removeNote", "noteId" to n.s("id")) } }.padding(2.dp), size = 11.5f, color = p.inkFaint)
          }
          T(n.s("body"), size = 13.5f, lineHeight = 19f)
        }
      }
      if (!viewer) {
        var note by remember(threadId) { mutableStateOf("") }
        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          com.echomail.android.ui.Field(null, note, { note = it }, Modifier.weight(1f), placeholder = "Note for the team (not sent)", autoCaps = true)
          com.echomail.android.ui.Pill("Add", height = 40.dp) {
            val b = note.trim()
            if (b.isNotEmpty()) { note = ""; Api.run { Api.m("shared:addNote", "threadId" to threadId, "body" to b) } }
          }
        }
      }
      if (!viewer) {
        Segments(
          listOf("open" to "Open", "pending" to "Waiting", "done" to "Done"),
          status,
          { st -> Api.run(if (st == "done") "Done for the team" else null) { Api.m("shared:setStatus", "threadIds" to listOf(threadId), "status" to st) } },
        )
      }
    }
  }
  Sheet(assigning, { assigning = false }, title = "Who has it") {
    SheetRow("Me", R.drawable.ic_user, selected = meta.str("assigneeId") == Session.me.value?.userId) {
      assigning = false
      Api.run("It’s yours") { Api.m("shared:assign", "threadId" to threadId, "assigneeId" to Session.me.value?.userId) }
    }
    meta.os("team").filter { it.s("userId") != Session.me.value?.userId }.forEach { m ->
      SheetRow(m.s("username"), R.drawable.ic_user, m.s("role"), selected = meta.str("assigneeId") == m.s("userId")) {
        assigning = false
        Api.run("Given to ${m.s("username")}") { Api.m("shared:assign", "threadId" to threadId, "assigneeId" to m.s("userId")) }
      }
    }
    SheetRow("No one", faint = true) {
      assigning = false
      Api.run("Unassigned") { Api.m("shared:assign", "threadId" to threadId, "assigneeId" to kotlinx.serialization.json.JsonNull) }
    }
  }
}
