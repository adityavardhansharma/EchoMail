package com.echomail.android.tools

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.echomail.android.R
import com.echomail.android.auth.copy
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
import com.echomail.android.ui.Note
import com.echomail.android.ui.Pill
import com.echomail.android.ui.Segments
import com.echomail.android.ui.SettingRow
import com.echomail.android.ui.Sheet
import com.echomail.android.ui.Switch
import com.echomail.android.ui.T
import com.echomail.android.ui.ToolRow
import com.echomail.android.ui.W
import com.echomail.android.ui.ago
import com.echomail.android.ui.c
import com.echomail.android.ui.echo
import com.echomail.android.ui.haptic
import com.echomail.android.ui.press
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject

/** Aliases: an address per service that forwards to you, switched off the moment it leaks. */
@Composable
fun AliasesTool() {
  val data = live("aliases:list").obj
  val addresses = live("domains:addresses").objs
  var filter by remember { mutableStateOf("all") }
  var creating by remember { mutableStateOf(false) }
  var open by remember { mutableStateOf<String?>(null) }
  val aliases = data.os("aliases")
  val shown = when (filter) {
    "on" -> aliases.filter { it.bool("on") }
    "off" -> aliases.filter { !it.bool("on") }
    "leaks" -> aliases.filter { it.o("leak") != null }
    else -> aliases
  }
  ToolPage(
    "Aliases",
    if (data == null) null else "${data.int("on")} on · ${data.int("off")} off · ${data.int("blocked")} blocked",
    action = "New alias",
    onAction = { creating = true },
    chips = listOf("all" to "All", "on" to "On", "off" to "Off", "leaks" to "Leaks"),
    chip = filter,
    onChip = { filter = it },
  ) {
    when {
      data == null -> Loading()
      data.o("domain") == null -> Note("Aliases need a domain set for them. Turn it on in Domains.")
      aliases.isEmpty() -> Empty("No aliases yet", "Give each service its own address. If one leaks, switch it off and nothing else changes.")
      else -> shown.forEach { a ->
        val leak = a.o("leak")
        ToolRow(
          a.s("address"),
          listOfNotNull(a.s("label").ifBlank { null }, "${a.int("received")} in", if (leak != null) "leaked" else null, a.long("lastAt").takeIf { it > 0 }?.let { ago(it) }).joinToString(" · "),
          icon = R.drawable.ic_at,
          faded = !a.bool("on"),
          switch = a.bool("on"),
          onSwitch = { on -> Api.run(if (on) "Alias on" else "Alias off: its mail is refused") { Api.m("aliases:update", "id" to a.s("id"), "on" to on) } },
        ) { open = a.s("id") }
      }
    }
  }
  NewAliasSheet(creating, data, addresses) { creating = false }
  val a = aliases.firstOrNull { it.s("id") == open }
  AliasSheet(a, addresses) { open = null }
}

/**
 * New alias (canvas: New alias sheet): the address up top as it'll look, Random or Custom, a label, where it
 * delivers, a note, and copy-on-save.
 */
@Composable
private fun NewAliasSheet(visible: Boolean, data: JsonObject?, addresses: List<JsonObject>, onClose: () -> Unit) {
  val p = c
  val ctx = LocalContext.current
  val scope = rememberCoroutineScope()
  val domains = data.os("domains").filter { it.bool("forAliases") }.ifEmpty { listOfNotNull(data.o("domain")) }
  var domainId by remember(visible) { mutableStateOf(data.o("domain").str("id")) }
  var mode by remember(visible) { mutableStateOf("random") }
  var suggested by remember(visible) { mutableStateOf<String?>(null) }
  var seed by remember(visible) { mutableIntStateOf((Math.random() * 1_000_000).toInt()) }
  var name by remember(visible) { mutableStateOf("") }
  var label by remember(visible) { mutableStateOf("") }
  var note by remember(visible) { mutableStateOf("") }
  var to by remember(visible) { mutableStateOf<String?>(null) }
  var toKind by remember(visible) { mutableStateOf<String?>(null) }
  var copyIt by remember(visible) { mutableStateOf(true) }
  var busy by remember { mutableStateOf(false) }
  var error by remember(visible) { mutableStateOf<String?>(null) }
  val domainName = domains.firstOrNull { it.s("id") == domainId }?.s("name") ?: data.o("domain").s("name")

  LaunchedEffect(visible, seed, domainId, mode) {
    if (!visible || mode != "random") return@LaunchedEffect
    suggested = runCatching { Api.q("aliases:suggestName", "domainId" to domainId, "seed" to seed).obj?.s("address") }.getOrNull()
  }
  val address = if (mode == "random") suggested ?: "…@$domainName" else "${name.trim().lowercase().ifEmpty { "name" }}@$domainName"
  val taken = mode == "custom" && data.os("aliases").any { it.s("address") == address }

  Sheet(visible, onClose, scroll = true) {
    Column(Modifier.padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        T("New alias", Modifier.weight(1f), size = 17f, weight = W.Semi)
        T("Cancel", Modifier.press(onClick = onClose).padding(8.dp), size = 13f, color = p.inkFaint)
      }
      Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(p.base).border(1.dp, p.line, RoundedCornerShape(18.dp)).padding(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        T(address, size = 17f, mono = true, lineHeight = 23f)
        T("delivers to ${to?.let { id -> addresses.firstOrNull { it.s("id") == id }?.s("address") } ?: "your main inbox"} · replies go out from this address", size = 11f, mono = true, color = p.inkFaint)
        if (taken) T("That name is already one of your aliases. Try another.", size = 12.5f)
      }
      Segments(listOf("random" to "Random", "custom" to "Custom"), mode, { mode = it })
      if (mode == "random") {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
          T("Random names can’t be traced back to you. Shuffle until you like one.", Modifier.weight(1f), size = 13f, color = p.inkSoft, lineHeight = 19f)
          Pill("Shuffle", height = 38.dp) { haptic(Haptic.Tick); seed++ }
        }
      } else {
        Field("Name", name, { name = it.filter { ch -> ch.isLetterOrDigit() || ch in ".-_" } }, mono = true, placeholder = "netflix", keyboard = KeyboardType.Ascii)
      }
      if (domains.size > 1) {
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          domains.forEach { d -> Chip("@" + d.s("name"), on = d.s("id") == domainId, mono = true, height = 34.dp) { domainId = d.s("id") } }
        }
      }
      Field("Label", label, { label = it }, placeholder = "What it’s for, like Netflix", autoCaps = true)
      Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        T("Delivers to", size = 12.5f, weight = W.Medium, color = p.inkSoft)
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          Chip("main inbox", on = to == null, mono = true, height = 34.dp) { to = null }
          addresses.forEach { a -> Chip(a.s("address").substringBefore('@'), on = to == a.s("id"), mono = true, height = 34.dp) { to = a.s("id") } }
        }
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          Chip("any category", on = toKind == null, height = 34.dp) { toKind = null }
          Kind.entries.forEach { k -> Chip(k.label, on = toKind == k.key, height = 34.dp) { toKind = k.key } }
        }
      }
      Field("Note", note, { note = it }, placeholder = "Optional")
      SettingRow("Copy the address when saved") { Switch(copyIt, { copyIt = it }) }
      error?.let { T(it, size = 13f) }
      Button("Save alias", Modifier.fillMaxWidth(), busy = busy, enabled = label.isNotBlank() && !taken && (mode == "random" || name.isNotBlank())) {
        busy = true
        error = null
        scope.launch {
          try {
            val local = if (mode == "random") suggested?.substringBefore('@') else name.trim().lowercase()
            Api.m(
              "aliases:create", "domainId" to domainId, "local" to local, "suggested" to (mode == "random"), "label" to label.trim(),
              "note" to note.ifBlank { null }, "toAddressId" to to, "toKind" to toKind,
            )
            haptic(Haptic.Confirm)
            if (copyIt) copy(ctx, if (mode == "random") suggested ?: address else address)
            echo("Alias saved", address)
            com.echomail.android.data.Lessons.hit("alias")
            onClose()
          } catch (e: Exception) {
            error = e.message
          } finally {
            busy = false
          }
        }
      }
    }
  }
}

/** One alias: what it's done, where it goes, and what to do if it leaked. */
@Composable
private fun AliasSheet(a: JsonObject?, addresses: List<JsonObject>, onClose: () -> Unit) {
  val p = c
  val ctx = LocalContext.current
  var label by remember(a?.s("id")) { mutableStateOf(a.s("label")) }
  var note by remember(a?.s("id")) { mutableStateOf(a.s("note")) }
  var delete by remember { mutableStateOf(false) }
  val dests = live("aliases:destinations", enabled = a != null).objs
  Sheet(a != null, onClose, scroll = true) {
    if (a == null) return@Sheet
    Column(Modifier.padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        T(a.s("address"), Modifier.weight(1f), size = 16f, mono = true, lines = 2)
        Pill("Copy", R.drawable.ic_copy) { copy(ctx, a.s("address")) }
      }
      Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(p.line), horizontalArrangement = Arrangement.spacedBy(1.dp)) {
        listOf("received" to "In", "forwarded" to "Forwarded", "replied" to "Replied", "blocked" to "Blocked").forEach { (k, l) ->
          Column(Modifier.weight(1f).background(p.raised).padding(vertical = 12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            T("${a.int(k)}", size = 18f, mono = true, weight = W.Medium)
            T(l, size = 11.5f, color = p.inkSoft)
          }
        }
      }
      a.o("leak")?.let { leak ->
        Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).border(1.dp, p.ink, RoundedCornerShape(16.dp)).padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
          T("Mail came from someone it wasn’t made for${leak.str("from")?.let { ": $it" } ?: ""}.", size = 13.5f, lineHeight = 19f)
          Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button("It’s fine", Modifier.weight(1f), kind = Btn.Secondary, height = 40.dp) { Api.run("Trusted") { Api.m("aliases:trustLeak", "id" to a.s("id")) } }
            Button("Block them", Modifier.weight(1f), height = 40.dp) { Api.run("Blocked") { Api.m("aliases:blockLeak", "id" to a.s("id")) } }
          }
        }
      }
      Field("Label", label, { label = it })
      Field("Note", note, { note = it }, placeholder = "Optional")
      if (label != a.s("label") || note != a.s("note")) Button("Save", Modifier.fillMaxWidth(), height = 46.dp) {
        Api.run("Saved") { Api.m("aliases:update", "id" to a.s("id"), "label" to label, "note" to note) }
      }
      T("Delivers to", size = 12.5f, weight = W.Medium, color = p.inkSoft)
      Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Chip("main inbox", on = a.str("toAddressId") == null, mono = true, height = 34.dp) { Api.run { Api.m("aliases:update", "id" to a.s("id"), "toAddressId" to JsonNull) } }
        addresses.forEach { ad -> Chip(ad.s("address").substringBefore('@'), on = a.str("toAddressId") == ad.s("id"), mono = true, height = 34.dp) { Api.run { Api.m("aliases:update", "id" to a.s("id"), "toAddressId" to ad.s("id")) } } }
      }
      val outside = a.os("outside").map { it.s("id") }
      if (dests.isNotEmpty()) {
        T("Also forward to", size = 12.5f, weight = W.Medium, color = p.inkSoft)
        dests.filter { it.bool("verified") }.forEach { d ->
          SettingRow(d.s("email")) {
            Switch(d.s("id") in outside, { on -> Api.run { Api.m("aliases:update", "id" to a.s("id"), "forwardTo" to if (on) outside + d.s("id") else outside - d.s("id")) } })
          }
        }
      }
      Button("Delete alias", Modifier.fillMaxWidth(), kind = Btn.Ghost, height = 44.dp) { delete = true }
    }
  }
  ConfirmSheet(delete, "Delete ${a.s("address")}?", "Mail to it bounces from now on. Mail it already brought stays.", "Delete", onConfirm = {
    delete = false
    val id = a.s("id")
    onClose()
    Api.run("Alias deleted") { Api.m("aliases:remove", "id" to id) }
  }, onDismiss = { delete = false })
}

