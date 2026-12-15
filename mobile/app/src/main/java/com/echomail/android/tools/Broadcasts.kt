package com.echomail.android.tools

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.echomail.android.R
import com.echomail.android.data.Api
import com.echomail.android.data.bool
import com.echomail.android.data.int
import com.echomail.android.data.live
import com.echomail.android.data.long
import com.echomail.android.data.o
import com.echomail.android.data.obj
import com.echomail.android.data.objs
import com.echomail.android.data.os
import com.echomail.android.data.s
import com.echomail.android.data.snoozeOptions
import com.echomail.android.data.str
import com.echomail.android.data.strs
import com.echomail.android.data.text
import com.echomail.android.settings.Loading
import com.echomail.android.ui.Btn
import com.echomail.android.ui.Button
import com.echomail.android.ui.Caption
import com.echomail.android.ui.Chip
import com.echomail.android.ui.ConfirmSheet
import com.echomail.android.ui.Empty
import com.echomail.android.ui.Field
import com.echomail.android.ui.Haptic
import com.echomail.android.ui.Icon
import com.echomail.android.ui.LocalNav
import com.echomail.android.ui.Note
import com.echomail.android.ui.Pill
import com.echomail.android.ui.Route
import com.echomail.android.ui.Sheet
import com.echomail.android.ui.SheetRow
import com.echomail.android.ui.T
import com.echomail.android.ui.ToolRow
import com.echomail.android.ui.W
import com.echomail.android.ui.c
import com.echomail.android.ui.echo
import com.echomail.android.ui.haptic
import com.echomail.android.ui.kc
import com.echomail.android.ui.press
import com.echomail.android.ui.shortTime
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/** Broadcasts: one email to a list, each person getting their own copy through Resend. */
@Composable
fun BroadcastsTool(id: String?) {
  if (id != null) return BroadcastEditor(id)
  val nav = LocalNav.current
  val scope = rememberCoroutineScope()
  val list = live("broadcasts:list")
  var filter by remember { mutableStateOf("all") }
  var starting by remember { mutableStateOf(false) }
  val all = list.objs
  val shown = when (filter) {
    "drafts" -> all.filter { it.s("status") == "draft" && !it.bool("isTemplate") }
    "sent" -> all.filter { it.s("status") == "sent" || it.s("status") == "sending" }
    "templates" -> all.filter { it.bool("isTemplate") }
    else -> all.filter { !it.bool("isTemplate") }
  }
  ToolPage(
    "Broadcasts", list?.let { "${all.count { it.s("status") == "sent" }} sent · ${all.count { it.s("status") == "draft" }} drafts" },
    action = "New",
    onAction = {
      if (all.any { it.bool("isTemplate") }) starting = true
      else scope.launch { runCatching { Api.m("broadcasts:create").text }.onSuccess { if (it != null) nav.push(Route.Tool("broadcasts", it)) }.onFailure { echo("Couldn’t start one", it.message) } }
    },
    chips = listOf("all" to "All", "drafts" to "Drafts", "sent" to "Sent", "templates" to "Templates"), chip = filter, onChip = { filter = it },
  ) {
    when {
      list == null -> Loading()
      shown.isEmpty() -> Empty("No broadcasts", "Write once, send to a list. Replies come back to your inbox.")
      else -> shown.forEach { b ->
        val st = b.o("stats")
        ToolRow(
          b.s("name").ifBlank { b.s("subject").ifBlank { "Untitled" } },
          when (b.s("status")) {
            "sent" -> "sent ${shortTime(b.long("sentAt"))} · ${b.int("recipients")} people · ${st.int("opened")} opened · ${st.int("clicked")} clicked"
            "scheduled" -> "sends ${shortTime(b.long("sendAt"))} · ${b.str("list") ?: "no list"}"
            "sending" -> "sending · ${b.int("sentCount")} of ${b.int("recipients")}"
            else -> "draft · ${b.str("list") ?: "no list yet"}"
          },
          icon = R.drawable.ic_broadcast,
          right = b.s("status"),
          rightStrong = b.s("status") == "sent",
          chevron = true,
        ) { nav.push(Route.Tool("broadcasts", b.s("id"))) }
      }
    }
  }
  // New: a blank one, or a copy of a template (or of anything sent before).
  Sheet(starting, { starting = false }, title = "Start from", scroll = true) {
    fun start(from: String?) {
      starting = false
      scope.launch { runCatching { Api.m("broadcasts:create", "from" to from).text }.onSuccess { if (it != null) nav.push(Route.Tool("broadcasts", it)) }.onFailure { echo("Couldn’t start one", it.message) } }
    }
    SheetRow("Blank", R.drawable.ic_plus) { start(null) }
    all.filter { it.bool("isTemplate") }.forEach { t -> SheetRow(t.s("name").ifBlank { t.s("subject") }, R.drawable.ic_list, "template") { start(t.s("id")) } }
    all.filter { !it.bool("isTemplate") && it.s("status") == "sent" }.take(5).forEach { t -> SheetRow(t.s("name").ifBlank { t.s("subject") }, R.drawable.ic_copy, "copy") { start(t.s("id")) } }
  }
}

private data class Block(val type: String, val text: String = "", val url: String = "", val href: String = "", val label: String = "", val alt: String = "")

private fun blockOf(o: JsonObject) = Block(o.s("type"), o.s("text"), o.s("url"), o.s("href"), o.s("label"), o.s("alt"))
private fun Block.json(): Map<String, String?> = mapOf("type" to type, "text" to text.ifBlank { null }, "url" to url.ifBlank { null }, "href" to href.ifBlank { null }, "label" to label.ifBlank { null }, "alt" to alt.ifBlank { null })

/** A broadcast: its fields and blocks while a draft, its report once sent. */
@OptIn(kotlinx.coroutines.FlowPreview::class)
@Composable
private fun BroadcastEditor(id: String) {
  val p = c
  val nav = LocalNav.current
  val b = live("broadcasts:get", "id" to id).obj
  val lists = live("lists:all").objs
  val addresses = live("domains:addresses").objs.filter { it.bool("canSend") }
  var loaded by remember { mutableStateOf(false) }
  var name by remember { mutableStateOf("") }
  var subject by remember { mutableStateOf("") }
  var preheader by remember { mutableStateOf("") }
  val blocks = remember { mutableStateListOf<Block>() }
  var sheet by remember { mutableStateOf<String?>(null) }
  var testTo by remember { mutableStateOf("") }
  var del by remember { mutableStateOf(false) }

  LaunchedEffect(b != null) {
    if (b == null || loaded) return@LaunchedEffect
    name = b.s("name"); subject = b.s("subject"); preheader = b.s("preheader")
    blocks.clear(); blocks.addAll(b.os("blocks").map(::blockOf))
    loaded = true
  }
  LaunchedEffect(loaded) {
    if (!loaded) return@LaunchedEffect
    snapshotFlow { listOf(name, subject, preheader, blocks.toList()) }.drop(1).debounce(700).collect {
      runCatching { Api.m("broadcasts:save", "id" to id, "name" to name, "subject" to subject, "preheader" to preheader, "blocks" to blocks.map { it.json() }) }
    }
  }
  if (b == null) {
    ToolPage("Broadcast", null) { Loading() }
    return
  }
  if (b.s("status") != "draft") return BroadcastReport(id, b)

  ToolPage(name.ifBlank { "New broadcast" }, "draft · saved as you type") {
    Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Field("Name (only you see it)", name, { name = it }, placeholder = "December update")
      Field("Subject", subject, { subject = it }, autoCaps = true)
      Field("Preview text", preheader, { preheader = it }, hint = "The line inboxes show after the subject.")
      T("From", size = 12.5f, weight = W.Medium, color = p.inkSoft)
      Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        addresses.forEach { a -> Chip(a.s("address"), on = b.str("fromAddressId") == a.s("id"), mono = true, height = 34.dp) { Api.run { Api.m("broadcasts:save", "id" to id, "fromAddressId" to a.s("id")) } } }
      }
      T("Replies go to", size = 12.5f, weight = W.Medium, color = p.inkSoft)
      Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Chip("the From address", on = b.str("replyToAddressId") == null, height = 34.dp) { Api.run { Api.m("broadcasts:save", "id" to id, "replyToAddressId" to kotlinx.serialization.json.JsonNull) } }
        addresses.forEach { a -> Chip(a.s("address"), on = b.str("replyToAddressId") == a.s("id"), mono = true, height = 34.dp) { Api.run { Api.m("broadcasts:save", "id" to id, "replyToAddressId" to a.s("id")) } } }
      }
      T("To", size = 12.5f, weight = W.Medium, color = p.inkSoft)
      if (lists.isEmpty()) Note("Make a list in Lists first.")
      Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        lists.forEach { l -> Chip("${l.s("name")} · ${l.o("counts").int("subscribed")}", on = b.str("listId") == l.s("id"), height = 34.dp) { Api.run { Api.m("broadcasts:save", "id" to id, "listId" to l.s("id")) } } }
      }
      // Who on the list: everyone subscribed, or a segment by tag and engagement. The count is live.
      val listId = b.str("listId")
      if (listId != null) {
        val seg = b.o("segment")
        val tagsOn = seg.strs("tags")
        val engagement = seg.str("engagement")
        val allTags = live("lists:contacts", "listId" to listId).obj.strs("tags")
        val segArg: Any = if (tagsOn.isEmpty() && engagement == null) kotlinx.serialization.json.JsonNull else mapOf("tags" to tagsOn.ifEmpty { null }, "engagement" to engagement)
        val reach = live("lists:reach", "listId" to listId, "segment" to (if (segArg is kotlinx.serialization.json.JsonNull) null else segArg))?.let { (it as? kotlinx.serialization.json.JsonPrimitive)?.content }
        T("Who · ${reach ?: "…"} people${b.str("segmentLabel")?.let { l -> if (l.isNotBlank()) " · $l" else "" } ?: ""}", size = 12.5f, weight = W.Medium, color = p.inkSoft)
        fun saveSeg(tags: List<String>, eng: String?) {
          val v: Any = if (tags.isEmpty() && eng == null) kotlinx.serialization.json.JsonNull else mapOf("tags" to tags.ifEmpty { null }, "engagement" to eng)
          Api.run { Api.m("broadcasts:save", "id" to id, "segment" to v) }
        }
        com.echomail.android.ui.Segments(
          listOf("" to "Everyone", "opened" to "Opened", "clicked" to "Clicked", "notOpened" to "Never opened"),
          engagement ?: "", { e -> saveSeg(tagsOn, e.ifEmpty { null }) },
        )
        if (allTags.isNotEmpty()) Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          allTags.forEach { t -> Chip(t, on = t in tagsOn, height = 32.dp) { saveSeg(if (t in tagsOn) tagsOn - t else tagsOn + t, engagement) } }
        }
      }
      Caption("Message", Modifier.padding(top = 8.dp))
      blocks.forEachIndexed { i, blk ->
        Column(Modifier.fillMaxWidth().kc(RoundedCornerShape(16.dp), p).padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Row(verticalAlignment = Alignment.CenterVertically) {
            T(blk.type, Modifier.weight(1f), size = 11.5f, mono = true, color = p.inkFaint)
            if (i > 0) Icon(R.drawable.ic_up, 16.dp, p.inkFaint, Modifier.press { val x = blocks.removeAt(i); blocks.add(i - 1, x) }.padding(4.dp))
            Icon(R.drawable.ic_close, 16.dp, p.inkFaint, Modifier.press { blocks.removeAt(i) }.padding(4.dp))
          }
          when (blk.type) {
            "heading" -> Field(null, blk.text, { blocks[i] = blk.copy(text = it) }, placeholder = "Heading")
            "text" -> Field(null, blk.text, { blocks[i] = blk.copy(text = it) }, minLines = 3, placeholder = "Write something")
            "button" -> {
              Field(null, blk.label, { blocks[i] = blk.copy(label = it) }, placeholder = "Button label")
              Field(null, blk.href, { blocks[i] = blk.copy(href = it) }, placeholder = "https://", mono = true, keyboard = KeyboardType.Uri)
            }
            "image" -> {
              Field(null, blk.url, { blocks[i] = blk.copy(url = it) }, placeholder = "Image URL", mono = true, keyboard = KeyboardType.Uri)
              Field(null, blk.alt, { blocks[i] = blk.copy(alt = it) }, placeholder = "Describe it")
            }
            else -> T("A line between sections", size = 12.5f, color = p.inkSoft)
          }
        }
      }
      Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        listOf("heading" to "Heading", "text" to "Text", "button" to "Button", "image" to "Image", "divider" to "Divider").forEach { (t, l) -> Pill(l, R.drawable.ic_plus, height = 34.dp) { blocks.add(Block(t)) } }
      }
      Button("Preview", Modifier.fillMaxWidth(), kind = Btn.Secondary, height = 46.dp) { sheet = "preview" }
      Button("Send test to myself", Modifier.fillMaxWidth(), kind = Btn.Secondary, height = 46.dp) { sheet = "test" }
      Button("Send now", Modifier.fillMaxWidth(), enabled = subject.isNotBlank() && b.str("listId") != null && b.str("fromAddressId") != null) { sheet = "now" }
      Button("Schedule", Modifier.fillMaxWidth(), kind = Btn.Secondary, height = 46.dp, enabled = subject.isNotBlank() && b.str("listId") != null) { sheet = "later" }
      Button("Save as template", Modifier.fillMaxWidth(), kind = Btn.Ghost, height = 44.dp) { Api.run("Saved as a template") { Api.m("broadcasts:save", "id" to id, "isTemplate" to true) } }
      Button("Delete draft", Modifier.fillMaxWidth(), kind = Btn.Ghost, height = 44.dp) { del = true }
    }
  }
  // What a reader sees: the blocks as an email, on a light page like most mail apps show it.
  val postal = live("settings:get").obj.s("postalAddress")
  Sheet(sheet == "preview", { sheet = null }, title = subject.ifBlank { "Preview" }, scroll = true) {
    val previewDoc = remember(blocks.toList(), preheader, postal) { previewHtml(blocks, preheader, postal) }
    com.echomail.android.screens.MailWebView(previewDoc, allowImages = true, dark = false, modifier = Modifier.padding(horizontal = 6.dp), messageId = "broadcast-$id")
  }
  Sheet(sheet == "test", { sheet = null }, title = "Send a test") {
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Field("To", testTo, { testTo = it }, keyboard = KeyboardType.Email, placeholder = "you@example.com")
      Button("Send test", Modifier.fillMaxWidth(), enabled = testTo.contains('@')) {
        sheet = null
        Api.run { val r = Api.a("broadcastActions:sendTest", "id" to id, "to" to testTo.trim()); Api.errorOf(r)?.let { echo("Test didn’t send", it) } ?: echo("Test sent", testTo) }
      }
    }
  }
  val reachNow = live("lists:reach", "listId" to (b.str("listId") ?: ""), "segment" to b.o("segment"), enabled = b.str("listId") != null)?.let { (it as? kotlinx.serialization.json.JsonPrimitive)?.content }
  ConfirmSheet(sheet == "now", "Send to ${reachNow ?: lists.firstOrNull { it.s("id") == b.str("listId") }?.o("counts").int("subscribed")} people?", "Each person gets their own copy through Resend. It can’t be unsent.", "Send now", onConfirm = {
    sheet = null
    Api.run { Api.m("broadcasts:save", "id" to id, "name" to name, "subject" to subject, "preheader" to preheader, "blocks" to blocks.map { it.json() }); Api.m("broadcasts:schedule", "id" to id); haptic(Haptic.Confirm); echo("Sending") }
  }, onDismiss = { sheet = null })
  Sheet(sheet == "later", { sheet = null }, title = "Send at") {
    snoozeOptions().forEach { o -> SheetRow(o.label, detail = o.whenText) { sheet = null; Api.run("Scheduled for ${o.whenText}") { Api.m("broadcasts:schedule", "id" to id, "at" to o.at) } } }
  }
  ConfirmSheet(del, "Delete this draft?", "It’s gone for good.", "Delete", onConfirm = { del = false; nav.pop(); Api.run("Deleted") { Api.m("broadcasts:remove", "id" to id) } }, onDismiss = { del = false })
}

@Composable
private fun BroadcastReport(id: String, b: JsonObject) {
  val p = c
  var filter by remember { mutableStateOf("all") }
  val r = live("broadcasts:report", "id" to id, "filter" to filter).obj
  val st = b.o("stats")
  ToolPage(
    b.s("name").ifBlank { b.s("subject") },
    "${b.s("status")} · ${b.int("recipients")} people${b.long("sentAt").takeIf { it > 0 }?.let { " · ${shortTime(it)}" } ?: ""}",
    chips = listOf("all" to "All", "opened" to "Opened", "clicked" to "Clicked", "bounced" to "Bounced", "complained" to "Spam", "failed" to "Failed"),
    chip = filter, onChip = { filter = it },
  ) {
    Row(Modifier.padding(horizontal = 16.dp).fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(p.line), horizontalArrangement = Arrangement.spacedBy(1.dp)) {
      listOf("delivered" to "Delivered", "opened" to "Opened", "clicked" to "Clicked", "bounced" to "Bounced").forEach { (k, l) ->
        Column(Modifier.weight(1f).background(p.raised).padding(vertical = 14.dp), horizontalAlignment = Alignment.CenterHorizontally) {
          T("${st.int(k)}", size = 20f, mono = true, weight = W.Medium)
          T(l, size = 11.5f, color = p.inkSoft)
        }
      }
    }
    if (b.s("status") == "scheduled") Row(Modifier.padding(16.dp)) { Pill("Cancel the send") { Api.run("Back to draft") { Api.m("broadcasts:cancel", "id" to id) } } }
    if (r != null) {
      Caption("${r.int("replies")} replies · ${r.int("total")} sends")
      r.os("rows").forEach { s ->
        ToolRow(s.s("email"), listOfNotNull(s.s("status"), s.long("openedAt").takeIf { it > 0 }?.let { "opened ${shortTime(it)}" }, s.long("clickedAt").takeIf { it > 0 }?.let { "clicked" }, s.str("error")).joinToString(" · "), mono = s.s("email").take(1).uppercase())
      }
    } else Loading()
  }
}

private fun esc(t: String) = t.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")

/** An approximation of the sent email, from the blocks: headings, text, images, buttons, dividers. */
private fun previewHtml(blocks: List<Block>, preheader: String, postal: String): String {
  val body = blocks.joinToString("") { b ->
    when (b.type) {
      "heading" -> "<h2 style=\"font:600 22px/1.3 sans-serif;margin:24px 0 8px\">${esc(b.text)}</h2>"
      "text" -> "<p style=\"font:16px/1.6 sans-serif;margin:0 0 14px\">${esc(b.text).replace("\n", "<br>")}</p>"
      "image" -> if (b.url.isNotBlank()) "<img src=\"${esc(b.url)}\" alt=\"${esc(b.alt)}\" style=\"max-width:100%;border-radius:8px;margin:8px 0\">" else ""
      "button" -> "<p style=\"margin:18px 0\"><a href=\"${esc(b.href)}\" style=\"display:inline-block;background:#111113;color:#fff;padding:12px 20px;border-radius:999px;font:600 15px sans-serif;text-decoration:none\">${esc(b.label.ifBlank { "Open" })}</a></p>"
      "divider" -> "<hr style=\"border:0;border-top:1px solid #e7e7ea;margin:20px 0\">"
      else -> ""
    }
  }
  return "<div style=\"background:#fff;color:#111113;padding:20px;border-radius:16px\">" +
    (if (preheader.isNotBlank()) "<div style=\"color:#6e6e76;font:12px sans-serif;margin-bottom:12px\">${esc(preheader)}</div>" else "") +
    body.ifEmpty { "<p style=\"color:#6e6e76\">Add blocks to see them here.</p>" } +
    "<div style=\"color:#6e6e76;font:12px/1.5 sans-serif;margin-top:28px;border-top:1px solid #e7e7ea;padding-top:12px\">${esc(postal).replace("\n", "<br>")}<br>Unsubscribe</div></div>"
}
