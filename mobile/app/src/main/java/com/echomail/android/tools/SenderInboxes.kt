package com.echomail.android.tools

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.echomail.android.R
import com.echomail.android.data.Api
import com.echomail.android.data.bool
import com.echomail.android.data.int
import com.echomail.android.data.live
import com.echomail.android.data.obj
import com.echomail.android.data.objs
import com.echomail.android.data.os
import com.echomail.android.data.s
import com.echomail.android.screens.Places
import com.echomail.android.settings.Loading
import com.echomail.android.ui.Btn
import com.echomail.android.ui.Button
import com.echomail.android.ui.ConfirmSheet
import com.echomail.android.ui.Empty
import com.echomail.android.ui.Field
import com.echomail.android.ui.LocalNav
import com.echomail.android.ui.Note
import com.echomail.android.ui.SettingRow
import com.echomail.android.ui.Sheet
import com.echomail.android.ui.Switch
import com.echomail.android.ui.T
import com.echomail.android.ui.ToolRow
import com.echomail.android.ui.W
import com.echomail.android.ui.c
import kotlinx.serialization.json.JsonObject

/** Sender inboxes: a person's or a company's mail in an inbox of its own, picked from the inbox title. */
@Composable
fun SenderInboxesTool() {
  val nav = LocalNav.current
  val list = live("senderInboxes:list")
  var edit by remember { mutableStateOf<JsonObject?>(null) }
  var creating by remember { mutableStateOf(false) }
  ToolPage("Sender inboxes", list?.let { "${list.objs.size} inboxes" }, action = "New", onAction = { creating = true }) {
    when {
      list == null -> Loading()
      list.objs.isEmpty() -> Empty("No sender inboxes", "Give someone’s mail an inbox of its own: open a contact and choose Own inbox.")
      else -> list.objs.forEach { s ->
        ToolRow(
          s.s("name"),
          "${s.os("match").joinToString(", ") { it.s("value") }} · ${s.int("unread")} unread${if (s.bool("keepInInbox")) " · also in Inbox" else ""}",
          icon = R.drawable.ic_user,
          chevron = true,
          onClick = { edit = s },
          onLongClick = { Places.go(com.echomail.android.data.Box.Inbox); Places.senderInbox = s.s("id") to s.s("name"); nav.home() },
        )
      }
    }
  }
  SenderInboxSheet(edit, order = list.objs.map { it.s("id") }) { edit = null }
  NewSenderInboxSheet(creating) { creating = false }
}

/** New sender inbox: type an address, see whose mail it'd gather, then one address or the whole company. */
@Composable
fun NewSenderInboxSheet(visible: Boolean, start: String = "", onClose: () -> Unit) {
  val p = c
  var address by remember(visible) { mutableStateOf(start) }
  var whole by remember(visible) { mutableStateOf(false) }
  var name by remember(visible) { mutableStateOf<String?>(null) }
  var keep by remember(visible) { mutableStateOf(false) }
  var replies by remember(visible) { mutableStateOf(true) }
  val ready = address.contains('@') && address.substringAfter('@').contains('.')
  val pv = live("senderInboxes:preview", "address" to address.trim().lowercase(), enabled = visible && ready).obj
  Sheet(visible, onClose, title = "New sender inbox", scroll = true) {
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Field("Their address", address, { address = it.trim() }, mono = true, placeholder = "dana@harbor.so", keyboard = androidx.compose.ui.text.input.KeyboardType.Email)
      if (pv != null) {
        val shared = pv.bool("shared")
        T("${pv.s("name").ifBlank { pv.s("address") }}${if (!shared) " · ${pv.s("company")}" else ""}", size = 15f, weight = W.Semi)
        com.echomail.android.ui.Segments(
          listOf(false to "This address · ${pv.int("addressCount")}") + (if (shared) emptyList() else listOf(true to "All of ${pv.s("domain")} · ${pv.int("domainCount")}")),
          whole, { whole = it },
        )
        val people = pv.os("people")
        if (whole && people.isNotEmpty()) T("People there: " + people.take(6).joinToString(", ") { it.s("name").ifBlank { it.s("address") } }, size = 12.5f, color = p.inkSoft, lineHeight = 18f)
        Field("Inbox name", name ?: if (whole) pv.s("company") else pv.s("name").ifBlank { pv.s("address").substringBefore('@') }, { name = it }, autoCaps = true)
        SettingRow("Keep in main inbox", "Their mail shows in Inbox too.") { Switch(keep, { keep = it }) }
        SettingRow("Include my replies", "So whole conversations show here.") { Switch(replies, { replies = it }) }
        Button("Make inbox", Modifier.fillMaxWidth()) {
          val n = name ?: if (whole) pv.s("company") else pv.s("name").ifBlank { pv.s("address").substringBefore('@') }
          val m = if (whole) mapOf("kind" to "domain", "value" to pv.s("domain")) else mapOf("kind" to "address", "value" to pv.s("address"))
          onClose()
          Api.run("$n has an inbox now") { Api.m("senderInboxes:create", "name" to n, "match" to listOf(m), "keepInInbox" to keep, "includeReplies" to replies) }
        }
      } else if (ready) Loading()
    }
  }
}

@Composable
private fun SenderInboxSheet(s: JsonObject?, order: List<String>, onClose: () -> Unit) {
  var name by remember(s?.s("id")) { mutableStateOf(s.s("name")) }
  var match by remember(s?.s("id")) { mutableStateOf(s.os("match").map { it.s("kind") to it.s("value") }) }
  var add by remember(s?.s("id")) { mutableStateOf("") }
  var del by remember { mutableStateOf(false) }
  Sheet(s != null, onClose, title = "Sender inbox", scroll = true) {
    if (s == null) return@Sheet
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Field("Inbox name", name, { name = it }, autoCaps = true)
      T("Mail from", size = 12.5f, weight = W.Medium, color = c.inkSoft)
      match.forEach { (kind, value) ->
        ToolRow(value, if (kind == "domain") "everyone at this domain" else "this address", icon = if (kind == "domain") R.drawable.ic_globe else R.drawable.ic_at, right = if (match.size > 1) "Remove" else null) {
          if (match.size > 1) match = match - (kind to value)
        }
      }
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Field(null, add, { add = it.trim().lowercase() }, Modifier.weight(1f), placeholder = "name@company.com or company.com", mono = true)
        com.echomail.android.ui.Pill("Add", height = 48.dp) {
          if (add.isNotBlank()) { match = match + ((if (add.contains('@')) "address" else "domain") to add.removePrefix("@")); add = "" }
        }
      }
      SettingRow("Keep in main inbox", "Their mail shows in Inbox too.") {
        Switch(s.bool("keepInInbox"), { on -> Api.run { Api.m("senderInboxes:update", "id" to s.s("id"), "keepInInbox" to on) } })
      }
      SettingRow("Include my replies", "So whole conversations show here.") {
        Switch(s.bool("includeReplies"), { on -> Api.run { Api.m("senderInboxes:update", "id" to s.s("id"), "includeReplies" to on) } })
      }
      Button("Save", Modifier.fillMaxWidth(), enabled = name.isNotBlank() && match.isNotEmpty()) {
        onClose()
        Api.run("Saved") { Api.m("senderInboxes:update", "id" to s.s("id"), "name" to name.trim(), "match" to match.map { mapOf("kind" to it.first, "value" to it.second) }) }
      }
      // Order: the picker lists sender inboxes in this order.
      val at = order.indexOf(s.s("id"))
      if (order.size > 1) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        fun move(by: Int) {
          val next = order.toMutableList()
          val to = (at + by).coerceIn(0, order.lastIndex)
          next.add(to, next.removeAt(at))
          Api.run("Moved") { Api.m("senderInboxes:reorder", "ids" to next) }
        }
        Button("Move up", Modifier.weight(1f), kind = Btn.Secondary, height = 44.dp, enabled = at > 0) { move(-1) }
        Button("Move down", Modifier.weight(1f), kind = Btn.Secondary, height = 44.dp, enabled = at in 0 until order.lastIndex) { move(1) }
      }
      Button("Remove this inbox", Modifier.fillMaxWidth(), kind = Btn.Ghost, height = 44.dp) { del = true }
    }
  }
  ConfirmSheet(del, "Remove ${s.s("name")}?", "Their mail goes back to your other inboxes. Nothing is deleted.", "Remove", onConfirm = {
    del = false
    val id = s.s("id")
    onClose()
    Api.run("Removed") { Api.m("senderInboxes:remove", "id" to id) }
  }, onDismiss = { del = false })
}

