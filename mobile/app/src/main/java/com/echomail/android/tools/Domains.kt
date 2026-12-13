package com.echomail.android.tools

import androidx.compose.foundation.background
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
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.horizontalScroll
import com.echomail.android.R
import com.echomail.android.auth.copy
import com.echomail.android.data.Api
import com.echomail.android.data.bool
import com.echomail.android.data.int
import com.echomail.android.data.live
import com.echomail.android.data.long
import com.echomail.android.data.obj
import com.echomail.android.data.objs
import com.echomail.android.data.os
import com.echomail.android.data.s
import com.echomail.android.data.str
import com.echomail.android.data.num
import com.echomail.android.settings.Loading
import com.echomail.android.ui.Btn
import com.echomail.android.ui.Button
import com.echomail.android.ui.Caption
import com.echomail.android.ui.ConfirmSheet
import com.echomail.android.ui.Empty
import com.echomail.android.ui.Field
import com.echomail.android.ui.Haptic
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
import com.echomail.android.ui.kc
import com.echomail.android.ui.press
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/** Domains: the records to add at your DNS host, verification, and the addresses on each domain. */
@Composable
fun DomainsTool() {
  val domains = live("domains:list")
  var adding by remember { mutableStateOf(false) }
  var open by remember { mutableStateOf<String?>(null) }
  val list = domains.objs
  ToolPage("Domains", domains?.let { "${list.size} domains · ${list.sumOf { it.os("addresses").size }} addresses" }, action = "Add domain", onAction = { adding = true }) {
    when {
      domains == null -> Loading()
      list.isEmpty() -> Empty("No domains yet", "Add a domain you own. Mail to it comes here, and you send from it through Resend.")
      else -> {
        list.forEach { d ->
          val records = d.os("records")
          val ok = records.count { it.s("status") == "verified" }
          ToolRow(
            d.s("name"),
            "${d.s("status")} · ${d.s("region")} · ${d.os("addresses").size} addresses${if (d.bool("forAliases")) " · aliases" else ""}",
            icon = R.drawable.ic_globe,
            bar = if (records.isEmpty()) null else ok.toFloat() / records.size,
            right = when { d.bool("canSend") && d.bool("canReceive") -> "ready"; d.bool("canReceive") -> "receiving"; else -> "setup" },
            rightStrong = d.bool("canSend") && d.bool("canReceive"),
            chevron = true,
          ) { open = d.s("id") }
        }
        Row(Modifier.padding(horizontal = 20.dp, vertical = 10.dp)) { Pill("Check all again", R.drawable.ic_undo) { Api.run("Checked with Resend") { Api.a("domainActions:refresh") } } }
      }
    }
  }
  AddDomainSheet(adding) { adding = false }
  DomainSheet(list.firstOrNull { it.s("id") == open }) { open = null }
}

@Composable
private fun AddDomainSheet(visible: Boolean, onClose: () -> Unit) {
  val scope = rememberCoroutineScope()
  var name by remember(visible) { mutableStateOf("") }
  var region by remember(visible) { mutableStateOf("us-east-1") }
  var busy by remember { mutableStateOf(false) }
  var error by remember(visible) { mutableStateOf<String?>(null) }
  Sheet(visible, onClose, title = "Add a domain") {
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Field("Domain", name, { name = it.trim().lowercase() }, mono = true, placeholder = "harbor.so", keyboard = KeyboardType.Uri, error = error)
      T("Region", size = 12.5f, weight = W.Medium, color = c.inkSoft)
      Segments(listOf("us-east-1" to "US East", "eu-west-1" to "Ireland", "sa-east-1" to "São Paulo", "ap-northeast-1" to "Tokyo"), region, { region = it })
      Button("Add domain", Modifier.fillMaxWidth(), busy = busy, enabled = name.contains('.')) {
        busy = true; error = null
        scope.launch {
          try {
            val r = Api.a("domainActions:add", "name" to name, "region" to region)
            val e = Api.errorOf(r)
            if (e != null) error = e else { haptic(Haptic.Confirm); echo("Domain added", "add its records at your DNS host"); onClose() }
          } catch (x: Exception) { error = x.message } finally { busy = false }
        }
      }
    }
  }
}

/** One domain: DNS records to copy, verify, addresses, and alias options. */
@Composable
private fun DomainSheet(d: JsonObject?, onClose: () -> Unit) {
  val p = c
  val ctx = LocalContext.current
  var newLocal by remember { mutableStateOf("") }
  var newName by remember { mutableStateOf("") }
  var remove by remember { mutableStateOf<JsonObject?>(null) }
  var renaming by remember { mutableStateOf<JsonObject?>(null) }
  var display by remember { mutableStateOf("") }
  Sheet(d != null, onClose, scroll = true) {
    if (d == null) return@Sheet
    Column(Modifier.padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
          T(d.s("name"), size = 20f, weight = W.Semi)
          T("${d.s("status")} · checked ${ago(d.long("checkedAt"))}", size = 11.5f, mono = true, color = p.inkFaint)
        }
        Pill("Verify") { Api.run("Asked Resend to check") { Api.a("domainActions:verify", "domainId" to d.s("id")) } }
      }
      if (!d.bool("canSend") || !d.bool("canReceive")) Note("Add these records at your DNS host (where you bought the domain). Tap a value to copy it. Checks can take a few minutes.")
      d.os("records").forEach { r ->
        Column(Modifier.fillMaxWidth().kc(RoundedCornerShape(16.dp), p).padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
          Row(verticalAlignment = Alignment.CenterVertically) {
            T("${r.s("record")} · ${r.s("type")}", Modifier.weight(1f), size = 13f, weight = W.Semi)
            T(r.s("status"), size = 11f, mono = true, color = if (r.s("status") == "verified") p.ink else p.inkFaint)
          }
          T("Name  " + r.s("name"), Modifier.press { copy(ctx, r.s("name")) }, size = 12f, mono = true, color = p.inkSoft)
          T(r.s("value"), Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(p.well).press { copy(ctx, r.s("value")) }.padding(10.dp), size = 11.5f, mono = true, lines = 4)
          r.num("priority")?.let { T("Priority ${it.toInt()}", size = 11f, mono = true, color = p.inkFaint) }
        }
      }
      Caption("Addresses", Modifier.padding(top = 6.dp))
      d.os("addresses").forEach { a ->
        ToolRow(a.s("address"), a.str("displayName")?.let { "sends as $it" } ?: "no display name", icon = R.drawable.ic_mail, chevron = true) { renaming = a; display = a.s("displayName") }
      }
      if (d.bool("unlocked") || d.bool("canReceive")) {
        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          Field("New address", newLocal, { newLocal = it.trim().lowercase() }, Modifier.weight(1f), mono = true, placeholder = "hello", keyboard = KeyboardType.Ascii, trailing = { T("@${d.s("name")}", Modifier.padding(end = 8.dp), size = 12f, mono = true, color = p.inkFaint) })
        }
        Field("Display name", newName, { newName = it }, placeholder = "Mira Park")
        Button("Add address", Modifier.fillMaxWidth(), kind = Btn.Secondary, height = 46.dp, enabled = newLocal.isNotBlank()) {
          val l = newLocal; val n = newName; newLocal = ""; newName = ""
          Api.run("Address added") { Api.m("domains:createAddress", "domainId" to d.s("id"), "localPart" to l, "displayName" to n.ifBlank { null }) }
        }
      } else T("Addresses unlock once the receiving records check out.", size = 12.5f, color = p.inkSoft)
      Caption("Aliases", Modifier.padding(top = 6.dp))
      SettingRow("Use for aliases", "New aliases can be made on this domain.") {
        Switch(d.bool("forAliases"), { on -> Api.run { Api.m("aliases:setDomainOptions", "domainId" to d.s("id"), "forAliases" to on) } })
      }
      SettingRow("Catch-all", "Mail to any unknown name on this domain makes an alias on the spot.") {
        Switch(d.bool("catchAll"), { on -> Api.run { Api.m("aliases:setDomainOptions", "domainId" to d.s("id"), "catchAll" to on) } })
      }
      if (d.bool("catchAll")) {
        T("Catch-all aliases deliver to", size = 12.5f, weight = W.Medium, color = p.inkSoft)
        androidx.compose.foundation.layout.Row(Modifier.horizontalScroll(androidx.compose.foundation.rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          d.os("addresses").forEach { a ->
            com.echomail.android.ui.Chip(a.s("address").substringBefore('@'), on = d.str("catchAllTo") == a.s("id"), mono = true, height = 34.dp) {
              Api.run { Api.m("aliases:setDomainOptions", "domainId" to d.s("id"), "catchAllTo" to a.s("id")) }
            }
          }
        }
      }
      val onCount = live("aliases:onCount")?.let { (it as? kotlinx.serialization.json.JsonPrimitive)?.content }
      if (d.bool("forAliases") && onCount != null) T("$onCount aliases are on across your domains.", size = 12f, mono = true, color = p.inkFaint)
    }
  }
  val rn = renaming
  Sheet(rn != null, { renaming = null }, title = rn?.s("address")) {
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Field("Display name", display, { display = it }, placeholder = "Mira Park", hint = "What people see next to this address in their inbox.")
      Button("Save", Modifier.fillMaxWidth(), enabled = display.isNotBlank()) {
        val x = rn ?: return@Button
        renaming = null
        Api.run("Saved") { Api.m("domains:renameAddress", "addressId" to x.s("id"), "displayName" to display.trim()) }
      }
      Button("Remove this address", Modifier.fillMaxWidth(), kind = Btn.Ghost, height = 44.dp) { remove = rn; renaming = null }
    }
  }
  val r = remove
  ConfirmSheet(r != null, "Remove ${r.s("address")}?", "Mail to it stops arriving. Mail already here stays.", "Remove", onConfirm = {
    remove = null
    if (r != null) Api.run("Address removed") { Api.m("domains:removeAddress", "addressId" to r.s("id")) }
  }, onDismiss = { remove = null })
}
