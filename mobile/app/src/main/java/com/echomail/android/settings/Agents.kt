package com.echomail.android.settings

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
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.echomail.android.R
import com.echomail.android.auth.copy
import com.echomail.android.data.Api
import com.echomail.android.data.bool
import com.echomail.android.data.int
import com.echomail.android.data.live
import com.echomail.android.data.long
import com.echomail.android.data.obj
import com.echomail.android.data.objs
import com.echomail.android.data.s
import com.echomail.android.data.strs
import com.echomail.android.data.str
import androidx.compose.foundation.horizontalScroll
import com.echomail.android.ui.Button
import com.echomail.android.ui.Caption
import com.echomail.android.ui.ConfirmSheet
import com.echomail.android.ui.Field
import com.echomail.android.ui.Note
import com.echomail.android.ui.Pill
import com.echomail.android.ui.Segments
import com.echomail.android.ui.SettingRow
import com.echomail.android.ui.Sheet
import com.echomail.android.ui.Switch
import com.echomail.android.ui.T
import com.echomail.android.ui.ToolRow
import com.echomail.android.ui.ago
import com.echomail.android.ui.c
import com.echomail.android.ui.echo
import com.echomail.android.ui.kc
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/** What a key may do (the desktop's scopes, same words). */
val SCOPES = listOf(
  Triple("read", "Read", "Lists, search, threads, files, contacts and settings."),
  Triple("organize", "Organize", "Done, reply later, set aside, snooze, trash, spam, labels, categories, Screener. Undoable."),
  Triple("draft", "Draft", "Write and edit drafts. Without Send, a person sends them from here."),
  Triple("send", "Send", "Send mail, unsubscribe, answer invitations, forwarding rules."),
  Triple("configure", "Configure", "Rules, aliases, sender inboxes, templates and splits."),
  Triple("destroy", "Delete forever", "Permanently delete threads already in the trash. Can't be undone."),
)
private val HOLDS = listOf(0 to "None", 5 to "5 min", 15 to "15 min", 60 to "1 h")
private val RATES = listOf(5 to "5", 20 to "20", 60 to "60", 200 to "200")

@Composable
fun ScopeEditor(scopes: List<String>, onChange: (List<String>) -> Unit) {
  SCOPES.forEach { (k, title, note) ->
    SettingRow(title, note) { Switch(k in scopes, { on -> onChange(if (on) scopes + k else scopes - k) }) }
  }
}

@Composable
fun Agents() {
  val keys = live("agentKeys:list").objs
  var keyFilter by remember { mutableStateOf<String?>(null) }
  val activity = live("agentKeys:activity", "limit" to 50, "keyId" to keyFilter).objs
  var act by remember { mutableStateOf<JsonObject?>(null) }
  var creating by remember { mutableStateOf(false) }
  var name by remember { mutableStateOf("") }
  var newScopes by remember { mutableStateOf(listOf("read", "organize", "draft")) }
  var newHold by remember { mutableStateOf(5) }
  var newRate by remember { mutableStateOf(20) }
  var newExpiry by remember { mutableStateOf(0) }
  var made by remember { mutableStateOf<String?>(null) }
  var revoke by remember { mutableStateOf<JsonObject?>(null) }
  var editing by remember { mutableStateOf<String?>(null) }
  val ctx = LocalContext.current
  val scope = rememberCoroutineScope()
  Note("Agent keys let an AI agent (through EchoMail’s MCP server) read and act on your mail with limits: sends wait before leaving, and every action can be undone here.")
  keys.filter { it.bool("active") }.forEach { k ->
    ToolRow(
      k.s("name"),
      "${k.strs("scopes").joinToString(", ") { s -> SCOPES.firstOrNull { it.first == s }?.second ?: s }.ifEmpty { "no permissions" }} · ${k.long("lastUsedAt").takeIf { it > 0 }?.let { "used ${ago(it)}" } ?: "never used"}",
      icon = R.drawable.ic_key, chevron = true,
    ) { editing = k.s("id") }
  }
  Row(Modifier.padding(horizontal = 20.dp, vertical = 10.dp)) { Pill("New key", R.drawable.ic_plus) { creating = true } }
  val old = keys.filter { !it.bool("active") }
  if (old.isNotEmpty()) {
    Caption("Revoked and expired")
    old.forEach { k -> ToolRow(k.s("name"), "${k.s("prefix")}…", icon = R.drawable.ic_key, faded = true, right = "Delete") { revoke = k } }
  }
  if (activity.isNotEmpty() || keyFilter != null) {
    Caption("What agents did")
    androidx.compose.foundation.layout.Row(Modifier.padding(horizontal = 20.dp, vertical = 4.dp).horizontalScroll(androidx.compose.foundation.rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
      com.echomail.android.ui.Chip("All keys", on = keyFilter == null) { keyFilter = null }
      keys.forEach { k -> com.echomail.android.ui.Chip(k.s("name"), on = keyFilter == k.s("id")) { keyFilter = k.s("id") } }
    }
    activity.forEach { a ->
      ToolRow(
        a.s("summary"),
        "${a.s("keyName")} · ${a.s("tool")}${if (a.int("count") > 1) " · ${a.int("count")} threads" else ""} · ${ago(a.long("at"))}${if (a.long("undoneAt") > 0) " · undone" else ""}",
        icon = R.drawable.ic_finger, right = if (a.bool("undoable")) "Undo" else null,
      ) { if (a.bool("undoable")) act = a }
    }
  }
  val a = act
  Sheet(a != null, { act = null }, title = "Undo") {
    if (a == null) return@Sheet
    T(a.s("summary"), Modifier.padding(start = 14.dp, end = 14.dp, bottom = 8.dp), size = 13f, color = c.inkSoft)
    com.echomail.android.ui.SheetRow("Undo this", R.drawable.ic_undo) { act = null; Api.run("Undone") { Api.m("agentKeys:undo", "actionId" to a.s("id")) } }
    if (a.str("runId") != null) com.echomail.android.ui.SheetRow("Undo everything this session changed", R.drawable.ic_undo) {
      act = null
      Api.run("Session undone") { Api.m("agentKeys:undo", "actionId" to a.s("id"), "wholeRun" to true) }
    }
  }

  // One key: what it may do, how long sends wait, how many an hour.
  val k = keys.firstOrNull { it.s("id") == editing }
  Sheet(k != null, { editing = null }, title = k?.s("name"), scroll = true) {
    if (k == null) return@Sheet
    Column(Modifier.padding(horizontal = 6.dp)) {
      T("${k.s("prefix")}… · ${k.int("callsToday")} calls today${k.long("expiresAt").takeIf { it > 0 }?.let { " · expires ${com.echomail.android.ui.shortTime(it)}" } ?: ""}", Modifier.padding(horizontal = 14.dp, vertical = 4.dp), size = 11.5f, mono = true, color = c.inkFaint)
      ScopeEditor(k.strs("scopes")) { s -> Api.run { Api.m("agentKeys:update", "id" to k.s("id"), "scopes" to s) } }
      if ("send" in k.strs("scopes")) {
        Caption("Sends wait before leaving")
        Segments(HOLDS, k.int("sendHoldMinutes"), { v -> Api.run { Api.m("agentKeys:update", "id" to k.s("id"), "sendHoldMinutes" to v) } }, Modifier.padding(horizontal = 14.dp))
        Caption("At most, per hour (${k.int("sendsThisHour")} this hour)")
        Segments(RATES, k.int("sendsPerHour"), { v -> Api.run { Api.m("agentKeys:update", "id" to k.s("id"), "sendsPerHour" to v) } }, Modifier.padding(horizontal = 14.dp))
      }
      Row(Modifier.padding(14.dp)) { Pill("Revoke this key", R.drawable.ic_shield) { editing = null; revoke = k } }
    }
  }

  Sheet(creating, { creating = false; made = null }, title = if (made == null) "New agent key" else "Copy the key now", scroll = true) {
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      if (made == null) {
        Field("Key name", name, { name = it }, placeholder = "Claude on my laptop")
        ScopeEditor(newScopes) { newScopes = it }
        if ("send" in newScopes) {
          T("Hold sends for", size = 12.5f, color = c.inkSoft)
          Segments(HOLDS, newHold, { newHold = it })
          T("At most, per hour", size = 12.5f, color = c.inkSoft)
          Segments(RATES, newRate, { newRate = it })
        }
        T("Expires", size = 12.5f, color = c.inkSoft)
        Segments(listOf(0 to "Never", 30 to "30 days", 90 to "90 days", 365 to "1 year"), newExpiry, { newExpiry = it })
        Button("Create key", Modifier.fillMaxWidth(), enabled = name.isNotBlank() && newScopes.isNotEmpty()) {
          scope.launch {
            runCatching {
              Api.m(
                "agentKeys:create", "name" to name.trim(), "scopes" to newScopes, "sendHoldMinutes" to newHold, "sendsPerHour" to newRate,
                "expiresInDays" to newExpiry.takeIf { it > 0 },
              ).obj
            }
              .onSuccess { r -> if (r.bool("ok")) { made = r.s("key"); name = "" } else echo("Couldn’t create it", r.s("error")) }
              .onFailure { echo("Couldn’t create it", it.message) }
          }
        }
      } else {
        T("It’s shown only once. Paste it into your agent’s EchoMail connector.", size = 13f, color = c.inkSoft, lineHeight = 19f)
        T(made ?: "", Modifier.fillMaxWidth().kc(RoundedCornerShape(14.dp), c).padding(14.dp), size = 13f, mono = true)
        Button("Copy key", Modifier.fillMaxWidth()) { copy(ctx, made ?: ""); creating = false; made = null }
      }
    }
  }
  val r = revoke
  ConfirmSheet(
    r != null,
    if (r?.bool("active") == true) "Revoke ${r.s("name")}?" else "Delete ${r?.s("name")}?",
    if (r?.bool("active") == true) "The agent using it stops working at once. Its history stays." else "Its history is removed too.",
    if (r?.bool("active") == true) "Revoke" else "Delete",
    onConfirm = { val x = r; revoke = null; if (x != null) Api.run("Done") { Api.m(if (x.bool("active")) "agentKeys:revoke" else "agentKeys:remove", "id" to x.s("id")) } },
    onDismiss = { revoke = null },
  )
}
