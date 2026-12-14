package com.echomail.android.tools

import android.content.Context
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.echomail.android.R
import com.echomail.android.data.Api
import com.echomail.android.data.Kind
import com.echomail.android.data.bool
import com.echomail.android.data.int
import com.echomail.android.data.live
import com.echomail.android.data.long
import com.echomail.android.data.o
import com.echomail.android.data.obj
import com.echomail.android.data.objs
import com.echomail.android.data.os
import com.echomail.android.data.s
import com.echomail.android.data.str
import com.echomail.android.screens.openAttachment
import com.echomail.android.screens.openLink
import com.echomail.android.settings.Loading
import com.echomail.android.ui.Btn
import com.echomail.android.ui.Button
import com.echomail.android.ui.Caption
import com.echomail.android.ui.ConfirmSheet
import com.echomail.android.ui.Empty
import com.echomail.android.ui.Field
import com.echomail.android.ui.Haptic
import com.echomail.android.ui.Icon
import com.echomail.android.ui.LocalNav
import com.echomail.android.ui.Note
import com.echomail.android.ui.Pill
import com.echomail.android.ui.Route
import com.echomail.android.ui.Segments
import com.echomail.android.ui.Sheet
import com.echomail.android.ui.SheetRow
import com.echomail.android.ui.T
import com.echomail.android.ui.ToolRow
import com.echomail.android.ui.W
import com.echomail.android.ui.ago
import com.echomail.android.ui.bytes
import com.echomail.android.ui.c
import com.echomail.android.ui.echo
import com.echomail.android.ui.haptic
import com.echomail.android.ui.kc
import com.echomail.android.ui.plural
import com.echomail.android.ui.press
import com.echomail.android.ui.shortTime
import kotlinx.serialization.json.JsonObject

// ---------------- contacts ----------------

/** Contacts: everyone you've written with, built from correspondence. */
@Composable
fun ContactsTool() {
  var q by remember { mutableStateOf("") }
  var sort by remember { mutableStateOf("recent") }
  var open by remember { mutableStateOf<String?>(null) }
  val data = live("people:contacts", "q" to q.trim().lowercase().ifBlank { null }, "sort" to sort).obj
  ToolPage(
    "Contacts",
    data?.let { "${it.int("total")} people${if (it.bool("capped")) "+" else ""}" },
    chips = listOf("recent" to "Recent", "most" to "Most mail", "name" to "Name"),
    chip = sort,
    onChip = { sort = it },
  ) {
    Field(null, q, { q = it }, Modifier.padding(horizontal = 16.dp, vertical = 4.dp), placeholder = "Search people", ime = ImeAction.Search)
    when {
      data == null -> Loading()
      data.os("rows").isEmpty() -> Empty(if (q.isBlank()) "No contacts yet" else "No one matches", "People you write to and hear from show up here.")
      else -> data.os("rows").forEach { r ->
        ToolRow(
          r.str("name") ?: r.s("address").substringBefore('@'),
          "${r.s("address")} · ${r.int("received")} in · ${r.int("sent")} out",
          mono = (r.str("name") ?: r.s("address")).take(1).uppercase(),
        ) { open = r.s("address") }
      }
    }
  }
  ContactSheet(open) { open = null }
}

@Composable
fun ContactSheet(address: String?, onClose: () -> Unit) {
  val p = c
  val nav = LocalNav.current
  val contact = live("people:contact", "address" to (address ?: ""), enabled = address != null).obj
  var name by remember(address) { mutableStateOf<String?>(null) }
  Sheet(address != null, onClose, scroll = true) {
    if (address == null) return@Sheet
    Column(Modifier.padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      T(contact.str("name") ?: address.substringBefore('@'), size = 20f, weight = W.Semi)
      T(address, size = 12f, mono = true, color = p.inkFaint)
      if (contact != null) {
        T("${contact.int("received")} from them · ${contact.int("sent")} from you · since ${shortTime(contact.long("since"))}", size = 12f, mono = true, color = p.inkSoft)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          Button("Write", Modifier.weight(1f), height = 44.dp) { onClose(); nav.push(Route.Compose(to = address)) }
          Button("Own inbox", Modifier.weight(1f), kind = Btn.Secondary, height = 44.dp) {
            Api.run("Their mail gets its own inbox") {
              Api.m("senderInboxes:create", "name" to (contact.str("name") ?: address.substringBefore('@')), "match" to listOf(mapOf("kind" to "address", "value" to address)), "keepInInbox" to false, "includeReplies" to true)
            }
          }
        }
        Field("Name", name ?: contact.s("name"), { name = it }, placeholder = "Their name")
        if (name != null && name != contact.s("name")) Button("Save name", Modifier.fillMaxWidth(), kind = Btn.Secondary, height = 44.dp) {
          val n = name ?: ""
          Api.run("Renamed") { Api.m("people:rename", "address" to address, "name" to n) }
        }
        val list = contact.o("list")?.s("list") ?: "none"
        T("Their mail", size = 12.5f, weight = W.Medium, color = p.inkSoft)
        Segments(listOf("none" to "Screener decides", "allow" to "Always in", "block" to "Blocked"), list, { l -> Api.run { Api.m("people:setSender", "address" to address, "list" to l) } })
        val recent = contact.os("recent")
        if (recent.isNotEmpty()) {
          T("Recent", size = 12.5f, weight = W.Medium, color = p.inkSoft)
          recent.forEach { m ->
            SheetRow(m.s("subject").ifBlank { "(no subject)" }, detail = shortTime(m.long("date"))) { onClose(); nav.push(Route.Thread(m.s("threadId"))) }
          }
        }
      } else Loading()
    }
  }
}

// ---------------- files ----------------

private val FILE_ICON = mapOf("image" to R.drawable.ic_image, "pdf" to R.drawable.ic_file, "doc" to R.drawable.ic_file, "sheet" to R.drawable.ic_bars, "archive" to R.drawable.ic_stack, "calendar" to R.drawable.ic_calendar)

/** Files: every attachment you've sent or received, in a grid. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FilesTool() {
  val p = c
  val ctx = LocalContext.current
  val nav = LocalNav.current
  val data = live("library:list").obj
  var kind by remember { mutableStateOf("all") }
  var open by remember { mutableStateOf<JsonObject?>(null) }
  val counts = data.o("counts")
  val kinds = listOf("all") + (counts?.keys?.filter { it != "all" }?.sorted() ?: emptyList())
  val files = data.os("files").filter { kind == "all" || it.s("kind") == kind }
  ToolPage(
    "Files",
    data?.let { "${counts.int("all")} files${if (it.bool("capped")) "+" else ""}${if (it.int("clutter") > 0) " · ${it.int("clutter")} small images hidden" else ""}" },
    chips = kinds.map { it to (if (it == "all") "All" else it.replaceFirstChar { ch -> ch.uppercase() }) + " ${counts.int(it)}" },
    chip = kind,
    onChip = { kind = it },
  ) {
    when {
      data == null -> Loading()
      files.isEmpty() -> Empty("No files", "Attachments you send and receive collect here.")
      else -> Column(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        files.chunked(2).forEach { pair ->
          Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            pair.forEach { f ->
              Column(Modifier.weight(1f).press { open = f }, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Column(
                  Modifier.fillMaxWidth().height(108.dp).kc(RoundedCornerShape(16.dp), p),
                  horizontalAlignment = Alignment.CenterHorizontally,
                  verticalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterVertically),
                ) {
                  Icon(FILE_ICON[f.s("kind")] ?: R.drawable.ic_file, 26.dp, p.inkFaint)
                  T(f.s("filename").substringAfterLast('.', "").uppercase().take(5), size = 10.5f, mono = true, color = p.inkFaint)
                }
                Column(Modifier.padding(horizontal = 2.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                  T(f.s("filename"), size = 13.5f, weight = W.Medium, lines = 1)
                  T("${bytes(f.long("size"))} · ${f.o("from").str("name") ?: f.o("from").s("address")}", size = 11f, mono = true, color = p.inkFaint, lines = 1)
                }
              }
            }
            if (pair.size == 1) Box(Modifier.weight(1f))
          }
        }
      }
    }
  }
  val f = open
  Sheet(f != null, { open = null }) {
    if (f == null) return@Sheet
    Column(Modifier.padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
      T(f.s("filename"), size = 17f, weight = W.Semi)
      T("${bytes(f.long("size"))} · ${if (f.s("direction") == "out") "you sent it" else "from " + (f.o("from").str("name") ?: f.o("from").s("address"))} · ${shortTime(f.long("date"))}", size = 11.5f, mono = true, color = p.inkFaint)
      SheetRow("Open", R.drawable.ic_file) { open = null; openAttachment(ctx, f) }
      SheetRow("Save to Downloads", R.drawable.ic_download) { open = null; com.echomail.android.screens.saveAttachment(ctx, f) }
      SheetRow("Go to the email", R.drawable.ic_mail, f.s("subject")) { open = null; nav.push(Route.Thread(f.s("threadId"))) }
    }
  }
}

// ---------------- cleanup ----------------

/** Cleanup: who sends the most, how much of it you read, and one-tap unsubscribe, clear or block. */
@Composable
fun CleanupTool() {
  val p = c
  val ctx = LocalContext.current
  var weeks by remember { mutableStateOf(4) }
  var open by remember { mutableStateOf<JsonObject?>(null) }
  var block by remember { mutableStateOf<String?>(null) }
  val data = live("cleanup:overview", "weeks" to weeks).obj
  val senders = data.os("senders")
  ToolPage(
    "Cleanup",
    data?.let { "${senders.size} senders · last $weeks weeks${if (it.bool("capped")) " · newest mail only" else ""}" },
    chips = listOf("1" to "1 week", "4" to "4 weeks", "12" to "3 months", "52" to "A year"),
    chip = "$weeks",
    onChip = { weeks = it.toInt() },
  ) {
    when {
      data == null -> Loading()
      senders.isEmpty() -> Empty("Nothing to clean up", "Senders who mail you often show up here, busiest first.")
      else -> {
        Note("Busiest first. The bar is how much of their mail you actually read.")
        senders.forEach { s ->
          val read = if (s.int("count") > 0) s.int("read").toFloat() / s.int("count") else 0f
          ToolRow(
            s.str("name") ?: s.s("address"),
            "${s.int("count")} emails · ${(read * 100).toInt()}% read${s.str("status")?.let { " · $it" } ?: ""}${if (s.has("unsubscribedAt")) " · unsubscribed" else ""}",
            glyph = Kind.of(s.str("kind")),
            bar = read,
            chevron = true,
          ) { open = s }
        }
      }
    }
  }
  val s = open
  val detail = live("cleanup:sender", "address" to (s?.s("address") ?: ""), enabled = s != null).obj
  Sheet(s != null, { open = null }, scroll = true) {
    if (s == null) return@Sheet
    Column(Modifier.padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
      T(s.str("name") ?: s.s("address"), size = 20f, weight = W.Semi)
      T(s.s("address"), size = 12f, mono = true, color = p.inkFaint)
      if (detail != null) T("${detail.int("count")} emails, ${detail.int("read")} read${if (detail.int("ignoredUnsubscribe") > 0) " · still sent ${detail.int("ignoredUnsubscribe")} after you unsubscribed" else ""}", size = 13f, color = p.inkSoft)
      val unsub = detail.o("unsubscribe")
      val recentId = detail.os("recent").firstOrNull()?.str("id")
      if (unsub != null && !detail.has("unsubscribedAt") && recentId != null) SheetRow("Unsubscribe", R.drawable.ic_out) {
        open = null
        Api.run {
          val r = Api.a("mailActions:unsubscribe", "messageId" to recentId, "confirmed" to true).obj
          val e = Api.errorOf(r ?: JsonObject(emptyMap()))
          when {
            e != null -> echo("Couldn’t unsubscribe", e)
            r.str("how") == "open" -> r.str("url")?.let { openLink(ctx, Uri.parse(it)) }
            else -> { haptic(Haptic.Confirm); echo("Unsubscribed", s.s("address")) }
          }
        }
      }
      SheetRow("Clear their mail", R.drawable.ic_check, plural(detail.int("count"), "email")) {
        open = null
        Api.run("Cleared ${s.s("address")}") { Api.m("cleanup:clear", "address" to s.s("address")) }
      }
      if (s.str("status") == "block") SheetRow("Unblock", R.drawable.ic_shield) {
        open = null
        Api.run("Unblocked ${s.s("address")}") { Api.m("cleanup:unblock", "address" to s.s("address"), "restore" to emptyList<Any>()) }
      } else SheetRow("Block and clear", R.drawable.ic_shield) { block = s.s("address"); open = null }
    }
  }
  val b = block
  ConfirmSheet(b != null, "Block $b?", "Their mail goes to spam from now on, and what’s here moves out of the inbox.", "Block", onConfirm = {
    block = null
    if (b != null) Api.run {
      // Block returns where each thread was, so Undo can unblock and put every one back.
      val moved = Api.m("cleanup:block", "address" to b).objs.map { mapOf("id" to it.s("id"), "folder" to it.s("folder")) }
      com.echomail.android.ui.haptic(Haptic.Confirm)
      echo("Blocked $b", plural(moved.size, "thread") + " moved out", undo = {
        com.echomail.android.ui.Echo.clear()
        Api.run("Unblocked $b") { Api.m("cleanup:unblock", "address" to b, "restore" to moved) }
      })
    }
  }, onDismiss = { block = null })
}

private fun JsonObject?.has(k: String) = this?.get(k).let { it != null && it !is kotlinx.serialization.json.JsonNull }
