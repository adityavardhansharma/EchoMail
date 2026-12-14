package com.echomail.android.settings

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import com.echomail.android.R
import com.echomail.android.auth.CodeGrid
import com.echomail.android.auth.ConnectResend
import com.echomail.android.auth.copy
import com.echomail.android.data.Api
import com.echomail.android.data.Config
import com.echomail.android.data.Kind
import com.echomail.android.data.Session
import com.echomail.android.data.a
import com.echomail.android.data.bool
import com.echomail.android.data.encode
import com.echomail.android.data.int
import com.echomail.android.data.live
import com.echomail.android.data.long
import com.echomail.android.data.num
import com.echomail.android.data.o
import com.echomail.android.data.obj
import com.echomail.android.data.objs
import com.echomail.android.data.s
import com.echomail.android.data.str
import com.echomail.android.data.strs
import com.echomail.android.screens.Places
import com.echomail.android.ui.Btn
import com.echomail.android.ui.Button
import com.echomail.android.ui.Caption
import com.echomail.android.ui.Card
import com.echomail.android.ui.ConfirmSheet
import com.echomail.android.ui.DockClearance
import com.echomail.android.ui.Field
import com.echomail.android.ui.Hairline
import com.echomail.android.ui.Haptic
import com.echomail.android.ui.LocalNav
import com.echomail.android.ui.Note
import com.echomail.android.ui.PageHeader
import com.echomail.android.ui.Pill
import com.echomail.android.ui.ProvideDock
import com.echomail.android.ui.RoundButton
import com.echomail.android.ui.Route
import com.echomail.android.ui.Segments
import com.echomail.android.ui.SettingRow
import com.echomail.android.ui.Sheet
import com.echomail.android.ui.SheetRow
import com.echomail.android.ui.Spinner
import com.echomail.android.ui.Switch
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
import com.echomail.android.screens.placesDock
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import java.io.File

/** The settings sections, the same ten as desktop. */
enum class Section(val key: String, val title: String, val note: String, val icon: Int) {
  Views("views", "Views and features", "Inbox view, Screener, bundles, undo send, follow-ups", R.drawable.ic_inbox),
  Writing("writing", "Writing", "Signatures, templates and snippets", R.drawable.ic_compose),
  Rules("rules", "Rules", "Sort mail as it arrives", R.drawable.ic_rule),
  Senders("senders", "Senders and privacy", "Approved, blocked, images, outside mailboxes", R.drawable.ic_shield),
  Team("team", "Team", "Shared inboxes and invites", R.drawable.ic_team),
  Broadcasts("broadcasts", "Broadcasts", "Postal address and how they’re sent", R.drawable.ic_broadcast),
  Agents("agents", "Agents", "Keys for AI agents, and what they did", R.drawable.ic_key),
  Usage("usage", "Usage and limits", "Resend quota, storage, warnings", R.drawable.ic_gauge),
  Account("account", "Account", "Resend, password, two-factor, recovery, sign out", R.drawable.ic_user),
  Data("data", "Data", "Export, and history from Resend", R.drawable.ic_download);

  companion object {
    fun of(k: String?) = entries.firstOrNull { it.key == k }
  }
}

/** Settings: the section list, or one section. Every section keeps the dock. */
@Composable
fun SettingsScreen(section: String?) {
  val nav = LocalNav.current
  ProvideDock(placesDock { nav.push(Route.Compose()) })
  val s = Section.of(section)
  val phone = PhoneSection.entries.firstOrNull { it.key == section }
  if (phone != null) {
    Column(Modifier.fillMaxSize().statusBarsPadding()) {
      Row(Modifier.padding(start = 16.dp, top = 6.dp)) { RoundButton(R.drawable.ic_back) { nav.pop() } }
      PageHeader(phone.title, phone.note)
      Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = DockClearance)) { PhoneSectionPage(phone) }
    }
    return
  }
  Column(Modifier.fillMaxSize().statusBarsPadding()) {
    if (s == null) {
      Row(Modifier.padding(start = 16.dp, top = 6.dp)) { RoundButton(R.drawable.ic_back) { nav.pop() } }
      PageHeader("Settings", Session.me.collectAsState().value?.username?.let { "signed in as $it" })
      Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = DockClearance)) {
        Section.entries.forEach { x -> ToolRow(x.title, x.note, icon = x.icon, chevron = true) { nav.push(Route.Tool("settings", x.key)) } }
        Caption("This phone")
        PhoneSection.entries.forEach { x -> ToolRow(x.title, x.note, icon = x.icon, chevron = true) { nav.push(Route.Tool("settings", x.key)) } }
        ToolRow("Lessons", "Every gesture and mode, practised on the real screen", icon = R.drawable.ic_finger, chevron = true) { nav.push(Route.Lessons) }
        ToolRow("Edit dock", "Pick the two middle buttons", icon = R.drawable.ic_grid, chevron = true) { Places.dockEdit = true }
        T("EchoMail for Android ${com.echomail.android.BuildConfig.VERSION_NAME} · ${Config.host.substringBefore('.')}", Modifier.padding(20.dp), size = 11.5f, mono = true, color = c.inkFaint)
      }
      com.echomail.android.screens.EditDockSheet()
      return@Column
    }
    Row(Modifier.padding(start = 16.dp, top = 6.dp)) { RoundButton(R.drawable.ic_back) { nav.pop() } }
    PageHeader(s.title, s.note)
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = DockClearance)) {
      when (s) {
        Section.Views -> Views()
        Section.Writing -> Writing()
        Section.Rules -> Rules()
        Section.Senders -> Senders()
        Section.Team -> com.echomail.android.tools.TeamSettings()
        Section.Broadcasts -> BroadcastSettings()
        Section.Agents -> Agents()
        Section.Usage -> Usage()
        Section.Account -> Account()
        Section.Data -> Data()
      }
    }
  }
}

private fun update(vararg pairs: Pair<String, Any?>, said: String? = null) = Api.run(said) { Api.m("settings:update", *pairs) }

// ---------------- views and features ----------------

@Composable
private fun Views() {
  val s = live("settings:get").obj ?: return Loading()
  val addresses = live("domains:addresses").objs
  Caption("Inbox view")
  Segments(
    listOf("classic" to "Classic", "tabs" to "Tabs", "streams" to "Streams", "split" to "Split"),
    s.s("viewMode", "classic"), { update("viewMode" to it) }, Modifier.padding(horizontal = 16.dp),
  )
  T(
    when (s.s("viewMode", "classic")) {
      "tabs" -> "One category at a time, in tabs over the list."
      "streams" -> "All four categories, each in its own section."
      "split" -> "Your own split searches as tabs. Make them in Settings on desktop or below."
      else -> "One list, newest first, with bundles."
    },
    Modifier.padding(horizontal = 20.dp, vertical = 8.dp), size = 12.5f, color = c.inkSoft, lineHeight = 18f,
  )
  if (s.s("viewMode") == "split") Splits()
  if (addresses.size > 1) {
    Caption("Per inbox")
    addresses.forEach { a ->
      PerInbox(a)
    }
  }
  Caption("Optional features")
  SettingRow("Screener", "First-time senders wait for a yes before reaching your inbox. People you write to first skip it.") {
    Switch(s.bool("screener"), { update("screener" to it) })
  }
  SettingRow("Bundles", "Two or more threads from the same newsletter or service share one inbox row. People are never bundled.") {
    Switch(s.bool("bundles", true), { update("bundles" to it) })
  }
  val undo = s.int("undoSeconds", 10)
  SettingRow("Undo send", if (undo > 0) "Messages wait $undo seconds before leaving, so Undo can take them back." else "Off: messages leave right away.")
  Segments(listOf(0 to "Off", 5 to "5 s", 10 to "10 s", 20 to "20 s", 30 to "30 s"), undo, { update("undoSeconds" to it) }, Modifier.padding(horizontal = 16.dp))
  val fu = s.int("followUpDays")
  SettingRow("Follow-up reminders", if (fu > 0) "New messages bring their thread back after $fu days if nobody replies." else "Off by default. You can still turn it on per message.")
  Segments(listOf(0 to "Off", 2 to "2 d", 3 to "3 d", 7 to "7 d", 14 to "14 d"), fu, { update("followUpDays" to it) }, Modifier.padding(horizontal = 16.dp))
  Spacer(Modifier.height(8.dp))
}

@Composable
private fun PerInbox(a: JsonObject) {
  var open by remember { mutableStateOf(false) }
  ToolRow(a.s("address"), listOfNotNull(a.str("viewMode")?.let { "view: $it" }, a.o("screener")?.let { null } ?: (if (a.has("screener")) "Screener ${if (a.bool("screener")) "on" else "off"}" else null)).joinToString(" · ").ifEmpty { "follows the defaults" }, icon = R.drawable.ic_mail, chevron = true) { open = true }
  Sheet(open, { open = false }, title = a.s("address")) {
    T("View for this inbox", Modifier.padding(start = 14.dp, bottom = 6.dp), size = 11.5f, mono = true, color = c.inkFaint)
    Segments(
      listOf("" to "Default", "classic" to "Classic", "tabs" to "Tabs", "streams" to "Streams"),
      a.str("viewMode") ?: "", { v -> Api.run { Api.m("domains:updateAddress", "addressId" to a.s("id"), "viewMode" to (v.ifEmpty { null } ?: JsonNull)) } },
      Modifier.padding(horizontal = 8.dp),
    )
    T("Screener for this inbox", Modifier.padding(start = 14.dp, top = 14.dp, bottom = 6.dp), size = 11.5f, mono = true, color = c.inkFaint)
    Segments(
      listOf("default" to "Default", "on" to "On", "off" to "Off"),
      if (!a.has("screener")) "default" else if (a.bool("screener")) "on" else "off",
      { v -> Api.run { Api.m("domains:updateAddress", "addressId" to a.s("id"), "screener" to (when (v) { "on" -> true; "off" -> false; else -> JsonNull })) } },
      Modifier.padding(horizontal = 8.dp),
    )
    Spacer(Modifier.height(8.dp))
  }
}

private fun JsonObject.has(k: String) = this[k] != null && this[k] !is JsonNull

@Composable
private fun Splits() {
  val splits = live("splits:list").objs
  var adding by remember { mutableStateOf(false) }
  var name by remember { mutableStateOf("") }
  var query by remember { mutableStateOf("") }
  splits.forEach { s ->
    ToolRow(s.s("name"), s.s("query"), icon = R.drawable.ic_search, right = "Remove") { Api.run("Split removed") { Api.m("splits:remove", "id" to s.s("id")) } }
  }
  Row(Modifier.padding(horizontal = 20.dp, vertical = 6.dp)) { Pill("New split", R.drawable.ic_plus) { adding = true } }
  Sheet(adding, { adding = false }, title = "New split") {
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Field("Name", name, { name = it }, placeholder = "Receipts")
      Field("Search", query, { query = it }, mono = true, placeholder = "from:stripe.com has:attachment", hint = "Any search, with operators. Its matches become a tab.")
      Button("Add split", Modifier.fillMaxWidth(), enabled = name.isNotBlank() && query.isNotBlank()) {
        adding = false
        Api.run("Split added") { Api.m("splits:create", "name" to name, "query" to query) }
        name = ""; query = ""
      }
    }
  }
}

// ---------------- writing ----------------

@Composable
private fun Writing() {
  val addresses = live("domains:addresses").objs
  val templates = live("templates:list").objs
  var sig by remember { mutableStateOf<JsonObject?>(null) }
  var sigText by remember { mutableStateOf("") }
  var edit by remember { mutableStateOf<JsonObject?>(null) }
  var tName by remember { mutableStateOf("") }
  var tSubject by remember { mutableStateOf("") }
  var tBody by remember { mutableStateOf("") }
  var tKind by remember { mutableStateOf("template") }
  Caption("Signatures")
  addresses.forEach { a ->
    ToolRow(a.s("address"), a.str("signature")?.lines()?.firstOrNull()?.ifBlank { null } ?: "No signature", icon = R.drawable.ic_mail, chevron = true) {
      sig = a; sigText = a.s("signature")
    }
  }
  Caption("Templates and snippets")
  if (templates.isEmpty()) Note("Templates fill a whole message; snippets drop in a few lines. Both come up from Templates in the composer.")
  templates.forEach { t ->
    ToolRow(t.s("name"), "${t.s("kind")} · ${t.s("body").take(80).replace('\n', ' ')}", icon = if (t.s("kind") == "template") R.drawable.ic_list else R.drawable.ic_copy, chevron = true) {
      edit = t; tName = t.s("name"); tSubject = t.s("subject"); tBody = t.s("body"); tKind = t.s("kind")
    }
  }
  Row(Modifier.padding(horizontal = 20.dp, vertical = 10.dp)) {
    Pill("New template", R.drawable.ic_plus) { edit = JsonObject(emptyMap()); tName = ""; tSubject = ""; tBody = ""; tKind = "template" }
  }
  Sheet(sig != null, { sig = null }, title = "Signature") {
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      T(sig.s("address"), size = 12f, mono = true, color = c.inkFaint)
      Field(null, sigText, { sigText = it }, minLines = 4, placeholder = "Mira Park\nHarbor Studio")
      Button("Save", Modifier.fillMaxWidth()) {
        val id = sig.s("id"); sig = null
        Api.run("Signature saved") { Api.m("domains:updateAddress", "addressId" to id, "signature" to sigText) }
      }
    }
  }
  Sheet(edit != null, { edit = null }, title = if (edit?.str("id") == null) "New template" else "Edit template", scroll = true) {
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Segments(listOf("template" to "Template", "snippet" to "Snippet"), tKind, { tKind = it })
      Field("Name", tName, { tName = it })
      if (tKind == "template") Field("Subject (used when the draft has none)", tSubject, { tSubject = it })
      Field("Text", tBody, { tBody = it }, minLines = 5)
      Button("Save", Modifier.fillMaxWidth(), enabled = tName.isNotBlank() && tBody.isNotBlank()) {
        val id = edit?.str("id"); edit = null
        Api.run("Saved") { Api.m("templates:save", "id" to id, "kind" to tKind, "name" to tName, "subject" to tSubject.ifBlank { null }, "body" to tBody) }
      }
      if (edit?.str("id") != null) Button("Delete", Modifier.fillMaxWidth(), kind = Btn.Ghost, height = 44.dp) {
        val id = edit.s("id"); edit = null
        Api.run("Deleted") { Api.m("templates:remove", "id" to id) }
      }
    }
  }
}

// ---------------- rules ----------------

data class RuleDraft(
  val id: String? = null, val name: String = "", val enabled: Boolean = true, val from: String = "", val to: String = "", val subject: String = "",
  val files: Boolean = false, val list: Boolean = false, val label: String = "", val moveTo: String = "", val markRead: Boolean = false,
  val star: Boolean = false, val kind: String = "", val forwardTo: String = "",
)

private fun ruleOf(r: JsonObject): RuleDraft {
  val w = r.o("when")
  val t = r.o("then")
  return RuleDraft(
    r.s("id"), r.s("name"), r.bool("enabled", true), w.s("from"), w.s("to"), w.s("subject"), w.bool("hasAttachment"), w.str("list") != null,
    t.s("label"), t.s("moveTo"), t.bool("markRead"), t.bool("star"), t.s("kind"), t.s("forwardTo"),
  )
}

private fun saveRule(r: RuleDraft, said: String? = "Rule saved") = Api.run(said) {
  Api.m(
    "rules:save", "id" to r.id, "name" to r.name.ifBlank { listOfNotNull(r.from.ifBlank { null }, r.subject.ifBlank { null }).joinToString(" · ").ifBlank { "Rule" } }, "enabled" to r.enabled,
    "when" to mapOf("from" to r.from.ifBlank { null }, "to" to r.to.ifBlank { null }, "subject" to r.subject.ifBlank { null }, "hasAttachment" to (if (r.files) true else null), "list" to (if (r.list) "any" else null)),
    "then" to mapOf("label" to r.label.ifBlank { null }, "moveTo" to r.moveTo.ifBlank { null }, "markRead" to (if (r.markRead) true else null), "star" to (if (r.star) true else null), "kind" to r.kind.ifBlank { null }, "forwardTo" to r.forwardTo.ifBlank { null }),
  )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Rules() {
  val rules = live("rules:list").objs
  var draft by remember { mutableStateOf<RuleDraft?>(null) }
  if (rules.isEmpty()) Note("Rules sort mail as it arrives: label it, move it, mark it read, pin it, file it in a category, or forward it.")
  rules.forEach { r ->
    ToolRow(r.s("name"), "${r.s("summary")} · ${r.int("hits")} matched", icon = R.drawable.ic_rule, switch = r.bool("enabled"), onSwitch = { on -> saveRule(ruleOf(r).copy(enabled = on), null) }) { draft = ruleOf(r) }
  }
  Row(Modifier.padding(horizontal = 20.dp, vertical = 10.dp)) { Pill("New rule", R.drawable.ic_plus) { draft = RuleDraft() } }
  RuleEditor(draft) { draft = it }
}

/**
 * The rule editor sheet. [draft] null = closed; [onChange] gets edits, and null when it closes.
 * Threads open it prefilled with a sender (Make a rule).
 */
@Composable
fun RuleEditor(draft: RuleDraft?, onChange: (RuleDraft?) -> Unit) {
  val d = draft
  Sheet(d != null, { onChange(null) }, title = if (d?.id == null) "New rule" else "Edit rule", scroll = true) {
    if (d == null) return@Sheet
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Field("Name (optional)", d.name, { onChange(d.copy(name = it)) })
      T("When mail…", size = 11.5f, mono = true, color = c.inkFaint)
      Field("From contains", d.from, { onChange(d.copy(from = it)) }, placeholder = "orbit.ci", mono = true)
      Field("To contains", d.to, { onChange(d.copy(to = it)) }, placeholder = "support@", mono = true)
      Field("Subject contains", d.subject, { onChange(d.copy(subject = it)) })
      SettingRow("Has attachments") { Switch(d.files, { onChange(d.copy(files = it)) }) }
      SettingRow("From a mailing list") { Switch(d.list, { onChange(d.copy(list = it)) }) }
      T("…then", size = 11.5f, mono = true, color = c.inkFaint)
      Segments(listOf("" to "Stay", "archive" to "Done", "aside" to "Aside", "later" to "Later", "trash" to "Trash"), d.moveTo, { onChange(d.copy(moveTo = it)) })
      Segments(listOf("" to "Any") + Kind.entries.map { it.key to it.label }, d.kind, { onChange(d.copy(kind = it)) })
      SettingRow("Mark read") { Switch(d.markRead, { onChange(d.copy(markRead = it)) }) }
      SettingRow("Pin") { Switch(d.star, { onChange(d.copy(star = it)) }) }
      Field("Add label", d.label, { onChange(d.copy(label = it)) })
      Field("Forward to", d.forwardTo, { onChange(d.copy(forwardTo = it)) }, placeholder = "name@example.com", keyboard = KeyboardType.Email, hint = "A confirmed outside mailbox (Senders and privacy).")
      Button("Save rule", Modifier.fillMaxWidth(), enabled = d.from.isNotBlank() || d.to.isNotBlank() || d.subject.isNotBlank() || d.files || d.list) { saveRule(d); onChange(null) }
      if (d.id != null) Button("Delete rule", Modifier.fillMaxWidth(), kind = Btn.Ghost, height = 44.dp) { val id = d.id; onChange(null); Api.run("Rule deleted") { Api.m("rules:remove", "id" to id) } }
    }
  }
}


// ---------------- senders and privacy ----------------

@Composable
private fun Senders() {
  val lists = live("people:lists").objs
  val images = live("people:imageAllowList").objs
  val dests = live("aliases:destinations").objs
  var email by remember { mutableStateOf("") }
  listOf("allow" to "Approved senders", "block" to "Blocked senders").forEach { (l, title) ->
    Caption(title)
    val entries = lists.filter { it.s("list") == l }
    if (entries.isEmpty()) T(if (l == "allow") "Senders you let in from the Screener show up here." else "Senders you block show up here.", Modifier.padding(horizontal = 20.dp, vertical = 6.dp), size = 13f, color = c.inkSoft)
    entries.forEach { e ->
      ToolRow(e.s("sender"), listOfNotNull(e.str("kind")?.let { k -> Kind.of(k).label }, "since ${ago(e.long("at"))}").joinToString(" · "), mono = e.s("sender").trimStart('@').take(1).uppercase(), right = "Remove") {
        Api.run("Removed") { Api.m("people:removeListEntry", "id" to e.s("id")) }
      }
    }
  }
  Caption("Images always load from")
  if (images.isEmpty()) T("Choose Always on a message’s held images to add a sender.", Modifier.padding(horizontal = 20.dp, vertical = 6.dp), size = 13f, color = c.inkSoft)
  images.forEach { e -> ToolRow(e.s("sender"), null, icon = R.drawable.ic_image, right = "Remove") { Api.run("Removed") { Api.m("people:removeImageAllow", "id" to e.s("id")) } } }
  Caption("Outside mailboxes")
  T("Aliases and rules can forward to these once you confirm the link sent to each.", Modifier.padding(horizontal = 20.dp, vertical = 4.dp), size = 12.5f, color = c.inkSoft, lineHeight = 18f)
  dests.forEach { d ->
    ToolRow(d.s("email"), if (d.bool("verified")) "confirmed" else if (d.long("sentAt") > 0) "waiting for the link sent ${ago(d.long("sentAt"))}" else "sending a link…", icon = R.drawable.ic_out, right = "Remove") {
      Api.run("Removed") { Api.m("aliases:removeDestination", "id" to d.s("id")) }
    }
  }
  Row(Modifier.padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
    Field(null, email, { email = it }, Modifier.weight(1f), placeholder = "you@gmail.com", keyboard = KeyboardType.Email, ime = ImeAction.Done)
    Button("Add", kind = Btn.Secondary, height = 50.dp, enabled = email.contains('@')) {
      val e = email.trim(); email = ""
      Api.run("Confirmation link sent to $e") { Api.m("aliases:addDestination", "email" to e) }
    }
  }
}

// ---------------- broadcasts ----------------

@Composable
private fun BroadcastSettings() {
  val s = live("settings:get").obj ?: return Loading()
  var postal by remember(s.s("postalAddress")) { mutableStateOf(s.s("postalAddress")) }
  Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
    Field("Postal address", postal, { postal = it }, minLines = 3, placeholder = "Halcyon Studio\n12 Harbour Road, Bristol BS1 5TT, UK", hint = "Required in every broadcast’s footer by anti-spam law.")
    if (postal != s.s("postalAddress")) Button("Save", Modifier.fillMaxWidth()) { update("postalAddress" to postal, said = "Postal address saved") }
    T("How broadcasts are sent", size = 13f, weight = W.Semi)
    T(
      "Each person gets their own email through Resend (100 per request), so every recipient counts toward your Resend quota. Delivery, opens, clicks, bounces and spam reports come back through EchoMail’s webhook. Opens and clicks need tracking turned on for the domain in Resend.",
      size = 12.5f, color = c.inkSoft, lineHeight = 19f,
    )
  }
}

// ---------------- usage ----------------

@Composable
private fun Usage() {
  val u = live("usage:get").obj
  val s = live("settings:get").obj
  if (u == null || s == null) return Loading()
  val line = s.int("usageWarnAt", 80)
  val scope = rememberCoroutineScope()
  var checking by remember { mutableStateOf(false) }
  // A read, not a send: Resend counts emails toward the quota, not API calls.
  fun check() {
    checking = true
    scope.launch {
      try {
        val r = Api.a("usageActions:refresh").obj
        echo(
          when {
            r == null -> "Couldn’t reach Resend"
            !r.bool("ok") -> r.str("error") ?: "Couldn’t reach Resend"
            r.bool("reported") -> "Usage refreshed from Resend"
            else -> "Resend didn’t report usage on that check. It updates with your next send."
          },
        )
      } catch (e: Exception) {
        echo(e.message ?: "Couldn’t reach Resend")
      } finally {
        checking = false
      }
    }
  }
  Card(Modifier.padding(horizontal = 16.dp), padding = androidx.compose.foundation.layout.PaddingValues(16.dp)) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
      T("Plan detected from Resend", Modifier.weight(1f), size = 12f, color = c.inkFaint)
      T(when (u.str("plan")) { "free" -> "Free"; "paid" -> "Paid"; else -> "Not seen yet" }, size = 12f, mono = true)
      Button("Refresh", kind = Btn.Secondary, busy = checking, height = 34.dp) { check() }
    }
    val daily = u.o("daily")
    if (daily != null) {
      Row(Modifier.padding(top = 14.dp), verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        T("${daily.int("used")}", size = 36f, mono = true, weight = W.Medium)
        T("/ ${daily.int("limit")} today", Modifier.padding(bottom = 6.dp), size = 14f, color = c.inkSoft)
      }
      T("Sent and received both count. Free accounts stop receiving at ${daily.int("limit")}. Resets in ${(daily.long("resetsIn") / 3_600_000)}h ${(daily.long("resetsIn") / 60_000) % 60}m.", size = 12f, color = c.inkSoft, lineHeight = 18f)
      DayCells(daily.int("used"), daily.int("limit", 100), line)
      Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        T("■ used", size = 11.5f, color = c.inkFaint)
        T("□ past your warning line", size = 11.5f, color = c.inkFaint)
      }
    } else T(if (u.str("plan") == "paid") "Paid plans have no daily cap." else "Nothing measured yet. Tap Refresh, or usage shows up after EchoMail’s next call to Resend.", Modifier.padding(top = 10.dp), size = 12.5f, color = c.inkSoft, lineHeight = 19f)
    u.o("monthly")?.let { m ->
      Spacer(Modifier.height(12.dp))
      T("This month: ${m.int("used")}${m.num("limit")?.let { " of ${it.toInt()}" } ?: ""}", size = 13f)
      m.num("limit")?.let { Meter(m.int("used") / it.toFloat()) }
    }
    u.o("stopped")?.let { st -> T("Resend stopped ${if (st.s("kind") == "daily") "today’s" else "this month’s"} mail ${ago(st.long("at"))}.", Modifier.padding(top = 10.dp), size = 13f, weight = W.Medium) }
    val storage = u.o("storage")
    T("Storage: ${bytes(storage.long("bytes"))} in ${plural(storage.int("files"), "file")}${if (storage.bool("partial")) "+" else ""}", Modifier.padding(top = 12.dp), size = 12.5f, mono = true, color = c.inkFaint)
  }
  Caption("Warn me at")
  Segments(listOf(70 to "70%", 80 to "80%", 90 to "90%"), line, { update("usageWarnAt" to it) }, Modifier.padding(horizontal = 16.dp))
  T("Limits stay out of sight until usage passes this line.", Modifier.padding(horizontal = 20.dp, vertical = 8.dp), size = 12.5f, color = c.inkSoft)
  SettingRow("Tell me when 5 emails are left today") { Switch(s.bool("notifyLowQuota", true), { update("notifyLowQuota" to it) }) }
}

@Composable
private fun Meter(f: Float) {
  val p = c
  androidx.compose.foundation.layout.Box(Modifier.padding(top = 10.dp).fillMaxWidth().height(6.dp).kc(RoundedCornerShape(3.dp), p)) {
    androidx.compose.foundation.layout.Box(Modifier.fillMaxWidth(f.coerceIn(0f, 1f)).height(6.dp).then(Modifier.kc(RoundedCornerShape(3.dp), p.copy(raised = p.ink, line = p.ink))))
  }
}

// ---------------- account ----------------

private enum class AccountSheet { Reconnect, Codes, TwoOn, TwoOff, Password, Delete, Everywhere }

@Composable
private fun Account() {
  val me by Session.me.collectAsState()
  val scope = rememberCoroutineScope()
  val ctx = LocalContext.current
  var sheet by remember { mutableStateOf<AccountSheet?>(null) }
  var password by remember { mutableStateOf("") }
  var newPassword by remember { mutableStateOf("") }
  var code by remember { mutableStateOf("") }
  var confirmText by remember { mutableStateOf("") }
  var codes by remember { mutableStateOf<List<String>?>(null) }
  var secret by remember { mutableStateOf<Pair<String, String>?>(null) }
  var error by remember { mutableStateOf<String?>(null) }
  var busy by remember { mutableStateOf(false) }
  fun close() { sheet = null; password = ""; newPassword = ""; code = ""; confirmText = ""; error = null; codes = null; secret = null }
  fun go(block: suspend () -> Unit) {
    busy = true; error = null
    scope.launch { try { block() } catch (e: Exception) { error = e.message } finally { busy = false } }
  }
  val m = me ?: return Loading()
  SettingRow("Signed in as", m.username) {}
  Hairline(Modifier.padding(horizontal = 20.dp))
  SettingRow(
    "Resend",
    if (m.resendKind == null) "Not connected" else "${if (m.resendKind == "apiKey") "API key" else "Connected with Resend"} · ${if (m.resendStatus == "ok") "working" else "needs reconnect"}",
  ) { Pill("Reconnect") { sheet = AccountSheet.Reconnect } }
  SettingRow("Recovery codes left: ${m.recoveryCodesLeft}", "Each code resets your password once if you forget it, or stands in for a two-factor code.") { Pill("New codes") { sheet = AccountSheet.Codes } }
  SettingRow("Two-factor", if (m.twoFactor) "On: sign-in asks for a code from your authenticator app." else "Off. Turn it on to ask for a code at every sign-in.") {
    Switch(m.twoFactor, { if (it) sheet = AccountSheet.TwoOn else sheet = AccountSheet.TwoOff })
  }
  SettingRow("Password", "Changing it signs out every other device.") { Pill("Change") { sheet = AccountSheet.Password } }
  Caption("This phone")
  ToolRow("Sign out", "This phone only", icon = R.drawable.ic_out) { scope.launch { Session.signOut() } }
  ToolRow("Sign out everywhere", "Every device, this one too", icon = R.drawable.ic_shield) { sheet = AccountSheet.Everywhere }
  Caption("Danger")
  ToolRow("Delete account", "Mail, files, aliases, everything. Resend keeps its own copy.", icon = R.drawable.ic_trash) { sheet = AccountSheet.Delete }

  Sheet(sheet == AccountSheet.Reconnect, ::close, title = "Reconnect Resend") {
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      ConnectResend("Reconnect with Resend") { g ->
        val r = Api.a("account:reconnectResend", "grant" to g.toArg())
        Api.errorOf(r).also { if (it == null) { close(); haptic(Haptic.Confirm); echo("Resend reconnected") } }
      }
    }
  }

  Sheet(sheet == AccountSheet.Codes, ::close, title = if (codes == null) "New recovery codes" else "Save these codes") {
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      val cs = codes
      if (cs == null) {
        T("Your old codes stop working.", size = 13f, color = c.inkSoft)
        Field("Password", password, { password = it }, password = true, error = error)
        Button("Make new codes", Modifier.fillMaxWidth(), busy = busy, enabled = password.isNotEmpty()) {
          go { val r = Api.a("account:regenerateRecoveryCodes", "password" to password).obj; if (r.bool("ok")) codes = r.strs("recoveryCodes") else error = r.s("error") }
        }
      } else {
        CodeGrid(cs)
        Button("Copy and close", Modifier.fillMaxWidth()) { copy(ctx, cs.joinToString("\n")); close() }
      }
    }
  }

  Sheet(sheet == AccountSheet.TwoOn, ::close, title = "Turn on two-factor", scroll = true) {
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      val sc = secret
      if (sc == null) {
        Field("Password", password, { password = it }, password = true, error = error)
        Button("Continue", Modifier.fillMaxWidth(), busy = busy, enabled = password.isNotEmpty()) {
          go { val r = Api.a("account:beginTwoFactor", "password" to password).obj; if (r.bool("ok")) secret = r.s("secret") to r.s("uri") else error = r.s("error") }
        }
      } else {
        T("Add EchoMail to your authenticator app, then type the code it shows.", size = 13f, color = c.inkSoft, lineHeight = 19f)
        Button("Open authenticator app", Modifier.fillMaxWidth(), kind = Btn.Secondary) {
          runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(sc.second))) }.onFailure { echo("No authenticator app found", "Copy the key instead") }
        }
        T(sc.first.chunked(4).joinToString(" "), Modifier.fillMaxWidth().kc(RoundedCornerShape(14.dp), c).padding(14.dp), size = 14f, mono = true)
        Pill("Copy key") { copy(ctx, sc.first) }
        Field("Code", code, { code = it }, mono = true, keyboard = KeyboardType.Number, error = error)
        Button("Turn on", Modifier.fillMaxWidth(), busy = busy, enabled = code.length >= 6) {
          go { val r = Api.a("account:confirmTwoFactor", "code" to code.trim()); val e = Api.errorOf(r); if (e == null) { close(); echo("Two-factor is on") } else error = e }
        }
      }
    }
  }

  Sheet(sheet == AccountSheet.TwoOff, ::close, title = "Turn off two-factor") {
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Field("Password", password, { password = it }, password = true)
      Field("Code", code, { code = it }, mono = true, keyboard = KeyboardType.Ascii, error = error)
      Button("Turn off", Modifier.fillMaxWidth(), busy = busy, enabled = password.isNotEmpty() && code.isNotBlank()) {
        go { val r = Api.a("account:disableTwoFactor", "password" to password, "code" to code.trim()); val e = Api.errorOf(r); if (e == null) { close(); echo("Two-factor is off") } else error = e }
      }
    }
  }

  Sheet(sheet == AccountSheet.Password, ::close, title = "Change password") {
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Field("Current password", password, { password = it }, password = true)
      Field("New password", newPassword, { newPassword = it }, password = true, hint = "At least 10 characters.", error = error)
      Button("Change password", Modifier.fillMaxWidth(), busy = busy, enabled = password.isNotEmpty() && newPassword.isNotEmpty()) {
        go {
          val r = Api.a("account:changePassword", "currentPassword" to password, "newPassword" to newPassword, "device" to Config.DEVICE).obj
          if (r.bool("ok")) { Session.begin(r.s("sessionToken")); close(); echo("Password changed", "other devices are signed out") } else error = r.s("error")
        }
      }
    }
  }

  ConfirmSheet(sheet == AccountSheet.Everywhere, "Sign out everywhere?", "Every device signs out, this phone too.", "Sign out everywhere", onConfirm = { close(); scope.launch { Session.signOut(everywhere = true) } }, onDismiss = ::close)

  Sheet(sheet == AccountSheet.Delete, ::close, title = "Delete your account", scroll = true) {
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      T("Everything in EchoMail goes: mail, files, aliases, lists and settings. It can’t be undone.", size = 13f, color = c.inkSoft, lineHeight = 19f)
      Field("Password", password, { password = it }, password = true)
      if (m.twoFactor) Field("Two-factor code", code, { code = it }, mono = true, keyboard = KeyboardType.Ascii)
      Field("Type delete to confirm", confirmText, { confirmText = it }, mono = true, error = error)
      Button("Delete everything", Modifier.fillMaxWidth(), busy = busy, enabled = confirmText.trim() == "delete" && password.isNotEmpty()) {
        go {
          val r = Api.a("account:deleteAccount", "password" to password, "code" to code.ifBlank { null }, "confirm" to confirmText.trim())
          val e = Api.errorOf(r)
          if (e == null) { close(); Session.signOut() } else error = e
        }
      }
    }
  }
}

// ---------------- data ----------------

@Composable
private fun Data() {
  val ctx = LocalContext.current
  val scope = rememberCoroutineScope()
  val addresses = live("domains:addresses").objs
  val runs = live("history:latest").objs
  var exporting by remember { mutableStateOf<Int?>(null) }
  Caption("Export")
  SettingRow("Export all mail", "Every message as JSON lines, with links to its attachments. Share the file anywhere.") {
    if (exporting != null) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) { Spinner(14.dp); T("$exporting", size = 12f, mono = true) }
    else Pill("Export") {
      exporting = 0
      scope.launch {
        try {
          val file = File(ctx.cacheDir, "attachments/echomail-export.jsonl").apply { parentFile?.mkdirs() }
          withContext(Dispatchers.IO) { file.writeText("") }
          var cursor: Any = JsonNull
          var n = 0
          while (true) {
            val r = Api.a("exportActions:page", "cursor" to cursor, "size" to 100).obj
            if (!r.bool("ok")) throw Exception(r.s("error"))
            val items = r.a("items")
            withContext(Dispatchers.IO) { file.appendText(items.joinToString("") { it.encode() + "\n" }) }
            n += items.size
            exporting = n
            if (r.bool("done")) break
            cursor = r.s("cursor")
          }
          val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.files", file)
          ctx.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("application/jsonl").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), "Save the export"))
          echo("Exported", plural(n, "message"))
        } catch (e: Exception) {
          echo("Export stopped", e.message)
        } finally {
          exporting = null
        }
      }
    }
  }
  Caption("History from Resend")
  T("Bring in mail Resend still holds for an address from before EchoMail. Duplicates are skipped.", Modifier.padding(horizontal = 20.dp, vertical = 4.dp), size = 12.5f, color = c.inkSoft, lineHeight = 18f)
  addresses.forEach { a ->
    val run = runs.firstOrNull { it.s("addressId") == a.s("id") }
    val active = run != null && run.s("status") in setOf("queued", "scanning", "importing")
    ToolRow(
      a.s("address"),
      run?.let { "${it.s("status")} · ${it.int("imported")} imported · ${it.int("duplicates")} already here" } ?: "not brought in yet",
      icon = R.drawable.ic_download,
      right = if (active) "Stop" else "Bring in",
      bar = if (active && run.int("found") > 0) run.int("done").toFloat() / run.int("found") else null,
    ) {
      if (active) Api.run("Stopped") { Api.m("history:cancel", "runId" to run.s("id")) } else Api.run("Bringing in history") { Api.m("history:start", "addressId" to a.s("id")) }
    }
  }
  Caption("Import mail")
  ImportMail()
  val imports = live("imports:list").objs
  imports.forEach { i ->
    val running = i.s("status") == "running"
    ToolRow(
      i.s("name"),
      "${i.s("status")} · ${i.int("imported")} in · ${i.int("duplicates")} already here${if (i.int("failed") > 0) " · ${i.int("failed")} unreadable" else ""}${i.str("error")?.let { " · $it" } ?: ""}",
      icon = R.drawable.ic_upload,
      bar = if (i.s("format") == "mbox" && i.long("size") > 0) (i.long("offset").toFloat() / i.long("size")).coerceIn(0f, 1f) else null,
      right = if (running) "Pause" else "Remove",
    ) {
      if (running) Api.run("Paused") { Api.m("imports:setStatus", "importId" to i.s("id"), "status" to "paused") }
      else Api.run("Removed from the list") { Api.m("imports:remove", "importId" to i.s("id")) }
    }
  }
}

@Composable
fun Loading() {
  Row(Modifier.fillMaxWidth().padding(top = 60.dp), horizontalArrangement = Arrangement.Center) { Spinner(20.dp) }
}


/** One cell per email today (Free's daily 100): filled = used, outlined = past the warning line. */
@Composable
private fun DayCells(used: Int, limit: Int, line: Int) {
  val p = c
  val n = limit.coerceIn(1, 200)
  val warnFrom = Math.round(n * line / 100f)
  androidx.compose.foundation.Canvas(Modifier.padding(top = 12.dp).fillMaxWidth().height(((n + 19) / 20 * 14).dp)) {
    val cols = 20
    val gap = 3.dp.toPx()
    val cell = (size.width - gap * (cols - 1)) / cols
    val h = minOf(cell, 11.dp.toPx())
    for (i in 0 until n) {
      val x = (i % cols) * (cell + gap)
      val y = (i / cols) * (h + gap)
      val r = androidx.compose.ui.geometry.CornerRadius(2.dp.toPx())
      when {
        i < used -> drawRoundRect(p.ink, topLeft = androidx.compose.ui.geometry.Offset(x, y), size = androidx.compose.ui.geometry.Size(cell, h), cornerRadius = r)
        i >= warnFrom -> drawRoundRect(p.inkFaint, topLeft = androidx.compose.ui.geometry.Offset(x, y), size = androidx.compose.ui.geometry.Size(cell, h), cornerRadius = r, style = androidx.compose.ui.graphics.drawscope.Stroke(1.dp.toPx()))
        else -> drawRoundRect(p.lift, topLeft = androidx.compose.ui.geometry.Offset(x, y), size = androidx.compose.ui.geometry.Size(cell, h), cornerRadius = r)
      }
    }
  }
}

@Composable
private fun ImportMail() {
  val ctx = LocalContext.current
  val scope = rememberCoroutineScope()
  var placeIn by remember { mutableStateOf("archive") }
  var progress by remember { mutableStateOf<String?>(null) }
  val pick = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.OpenDocument()) { uri ->
    if (uri == null) return@rememberLauncherForActivityResult
    scope.launch {
      try {
        progress = "Reading…"
        importFile(ctx, uri, placeIn) { progress = it }
        progress = null
      } catch (e: Exception) {
        progress = null
        echo("Import stopped", e.message)
      }
    }
  }
  T("An .mbox file (from a takeout or another app) or an .eml file, read on this phone and sent in batches. Duplicates are skipped by Message-ID, threads are rebuilt, labels kept, and no Resend quota is used. Attachments come along when you import on the desktop app.", Modifier.padding(horizontal = 20.dp, vertical = 4.dp), size = 12.5f, color = c.inkSoft, lineHeight = 18f)
  Segments(listOf("archive" to "Put in Done", "inbox" to "Put in Inbox"), placeIn, { placeIn = it }, Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
  Row(Modifier.padding(horizontal = 20.dp), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
    if (progress != null) { Spinner(14.dp); T(progress ?: "", size = 12.5f, mono = true, color = c.inkSoft) }
    else Pill("Choose a file", R.drawable.ic_upload) { pick.launch(arrayOf("*/*")) }
  }
}

/** Reads an mbox (resuming at the server's offset) or one .eml, and sends it in batches of up to ~2.5 MB. */
private suspend fun importFile(ctx: android.content.Context, uri: android.net.Uri, placeIn: String, say: (String) -> Unit) {
  val cr = ctx.contentResolver
  var name = "mail"
  var size = 0L
  cr.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME, android.provider.OpenableColumns.SIZE), null, null, null)?.use { c0 ->
    if (c0.moveToFirst()) { c0.getString(0)?.let { name = it }; size = c0.getLong(1) }
  }
  val format = if (name.lowercase().endsWith(".eml")) "eml" else "mbox"
  val fingerprint = withContext(Dispatchers.IO) {
    val md = java.security.MessageDigest.getInstance("SHA-256")
    cr.openInputStream(uri)?.use { s -> val buf = ByteArray(1 shl 20); val n = s.read(buf); if (n > 0) md.update(buf, 0, n) }
    md.update(size.toString().toByteArray())
    md.digest().joinToString("") { "%02x".format(it) }
  }
  val imp = Api.m("imports:start", "name" to name, "format" to format, "size" to size, "fingerprint" to fingerprint, "placeIn" to placeIn).obj
  val id = imp.s("id")
  var imported = imp.int("imported")
  suspend fun send(messages: List<Map<String, Any?>>, offset: Long, failed: Int) {
    val r = Api.m("imports:addBatch", "importId" to id, "offset" to offset, "messages" to messages, "failed" to failed.takeIf { it > 0 }).obj
    imported += r.int("imported")
  }
  if (format == "eml") {
    val bin = withContext(Dispatchers.IO) { cr.openInputStream(uri)?.use { String(it.readBytes(), Charsets.ISO_8859_1) } } ?: ""
    send(listOf(com.echomail.android.data.Mime.parse(bin).toArg()), 1, 0)
  } else {
    var offset = imp.long("offset")
    withContext(Dispatchers.IO) {
      cr.openInputStream(uri)?.use { input ->
        var skipped = 0L
        while (skipped < offset) { val n = input.skip(offset - skipped); if (n <= 0) break; skipped += n }
        var carry = ""
        val buf = ByteArray(4 shl 20)
        while (true) {
          val n = input.read(buf)
          val eof = n <= 0
          val chunk = carry + (if (eof) "" else String(buf, 0, n, Charsets.ISO_8859_1))
          val (raw, consumed) = com.echomail.android.data.Mime.splitMbox(chunk, eof)
          var batch = mutableListOf<Map<String, Any?>>()
          var bytes = 0
          var failed = 0
          raw.forEachIndexed { i, m ->
            val parsed = runCatching { com.echomail.android.data.Mime.parse(m).toArg() }.getOrNull()
            if (parsed == null) failed++ else { batch.add(parsed); bytes += m.length }
            // Mid-chunk batches record the chunk's start: a resume re-reads at most one chunk, and the server
            // skips what it already has by Message-ID.
            if (bytes > 2_500_000 || batch.size >= 40) {
              kotlinx.coroutines.runBlocking { send(batch, offset, failed) }
              batch = mutableListOf(); bytes = 0; failed = 0
              withContext(Dispatchers.Main) { say("$imported imported · ${if (size > 0) (offset * 100 / size) else 0}%") }
            }
          }
          offset += consumed
          if (batch.isNotEmpty() || failed > 0 || (eof && raw.isEmpty())) kotlinx.coroutines.runBlocking { send(batch, offset, failed) }
          withContext(Dispatchers.Main) { say("$imported imported · ${if (size > 0) (offset * 100 / size) else 100}%") }
          carry = chunk.substring(consumed)
          if (eof) break
        }
      }
    }
  }
  Api.m("imports:setStatus", "importId" to id, "status" to "done")
  com.echomail.android.ui.haptic(com.echomail.android.ui.Haptic.Confirm)
  echo("Imported $name", plural(imported, "message"))
}
