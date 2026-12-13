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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.echomail.android.R
import com.echomail.android.auth.copy
import com.echomail.android.data.Api
import com.echomail.android.data.Kind
import com.echomail.android.data.SyncRow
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
import com.echomail.android.data.strs
import com.echomail.android.data.text
import com.echomail.android.screens.MailRow
import com.echomail.android.settings.Loading
import com.echomail.android.ui.Btn
import com.echomail.android.ui.Button
import com.echomail.android.ui.Caption
import com.echomail.android.ui.ConfirmSheet
import com.echomail.android.ui.Empty
import com.echomail.android.ui.Field
import com.echomail.android.ui.LocalNav
import com.echomail.android.ui.Note
import com.echomail.android.ui.Pill
import com.echomail.android.ui.Route
import com.echomail.android.ui.Segments
import com.echomail.android.ui.SettingRow
import com.echomail.android.ui.Sheet
import com.echomail.android.ui.SheetRow
import com.echomail.android.ui.Switch
import com.echomail.android.ui.T
import com.echomail.android.ui.ToolRow
import com.echomail.android.ui.W
import com.echomail.android.ui.ago
import com.echomail.android.ui.c
import com.echomail.android.ui.echo
import com.echomail.android.ui.plural
import kotlinx.serialization.json.JsonObject
import kotlinx.coroutines.launch

// ---------------- lists ----------------

/** Lists: who broadcasts go to, with sign-up forms for your site. */
@Composable
fun ListsTool(id: String?) {
  if (id != null) return ListDetail(id)
  val nav = LocalNav.current
  val lists = live("lists:all")
  val forms = live("lists:forms").objs
  var creating by remember { mutableStateOf(false) }
  var name by remember { mutableStateOf("") }
  var desc by remember { mutableStateOf("") }
  ToolPage("Lists", lists?.let { "${lists.objs.size} lists · ${lists.objs.sumOf { it.o("counts").int("subscribed") }} subscribed" }, action = "New list", onAction = { creating = true }) {
    when {
      lists == null -> Loading()
      lists.objs.isEmpty() -> Empty("No lists yet", "A list is who a broadcast goes to. Add people by hand, or let a sign-up form on your site fill it.")
      else -> lists.objs.forEach { l ->
        val counts = l.o("counts")
        ToolRow(l.s("name"), "${counts.int("subscribed")} subscribed · ${counts.int("unsubscribed")} left${l.str("description")?.let { " · $it" } ?: ""}", icon = R.drawable.ic_list, chevron = true) { nav.push(Route.Tool("lists", l.s("id"))) }
      }
    }
    if (forms.isNotEmpty()) {
      Caption("Sign-up forms")
      forms.forEach { f -> ToolRow(f.s("name"), "${f.s("list")} · ${f.int("submissions")} sign-ups${if (f.bool("doubleOptIn")) " · double opt-in" else ""}", icon = R.drawable.ic_link) }
    }
  }
  Sheet(creating, { creating = false }, title = "New list") {
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Field("Name", name, { name = it }, placeholder = "Newsletter", autoCaps = true)
      Field("Description", desc, { desc = it }, placeholder = "Optional")
      Button("Make list", Modifier.fillMaxWidth(), enabled = name.isNotBlank()) {
        creating = false
        val n = name; val d = desc; name = ""; desc = ""
        Api.run("List made") { Api.m("lists:create", "name" to n, "description" to d.ifBlank { null }) }
      }
    }
  }
}

@Composable
private fun ListDetail(id: String) {
  val p = c
  val ctx = LocalContext.current
  val nav = LocalNav.current
  var status by remember { mutableStateOf("all") }
  var q by remember { mutableStateOf("") }
  val list = live("lists:all").objs.firstOrNull { it.s("id") == id }
  val data = live("lists:contacts", "listId" to id, "status" to (if (status == "all") null else status), "q" to q.ifBlank { null }).obj
  val forms = live("lists:forms").objs.filter { it.s("listId") == id }
  val site = live("lists:siteUrl")?.text
  val addresses = live("domains:addresses").objs.filter { it.bool("canSend") }
  var adding by remember { mutableStateOf(false) }
  var paste by remember { mutableStateOf("") }
  var open by remember { mutableStateOf<JsonObject?>(null) }
  var del by remember { mutableStateOf(false) }
  var form by remember { mutableStateOf(false) }
  var formName by remember { mutableStateOf("") }
  var doubleOpt by remember { mutableStateOf(true) }
  // CSV: read the file, find the columns, then add people 500 at a time.
  val scope = androidx.compose.runtime.rememberCoroutineScope()
  val importCsv = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.OpenDocument()) { uri ->
    if (uri == null) return@rememberLauncherForActivityResult
    scope.launch {
      try {
        val text = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { ctx.contentResolver.openInputStream(uri)?.use { it.readBytes().decodeToString() } } ?: ""
        val people = peopleFromCsv(text)
        if (people.isEmpty()) { echo("No addresses found", "The file needs a column of email addresses."); return@launch }
        echo("Adding ${people.size} people…", ms = 60_000)
        var added = 0
        people.chunked(500).forEach { chunk ->
          Api.m("lists:addContacts", "listId" to id, "contacts" to chunk, "source" to "csv")
          added += chunk.size
        }
        com.echomail.android.ui.haptic(com.echomail.android.ui.Haptic.Confirm)
        echo("Imported", plural(added, "person", "people"))
      } catch (e: Exception) {
        echo("Import stopped", e.message)
      }
    }
  }
  ToolPage(
    list?.s("name") ?: "List",
    data?.let { "${it.int("total")} people" },
    action = "Add people", onAction = { adding = true },
    chips = listOf("all" to "All", "subscribed" to "Subscribed", "unsubscribed" to "Unsubscribed", "pending" to "Pending", "bounced" to "Bounced"),
    chip = status, onChip = { status = it },
  ) {
    Field(null, q, { q = it }, Modifier.padding(horizontal = 16.dp, vertical = 4.dp), placeholder = "Search this list", ime = ImeAction.Search)
    when {
      data == null -> Loading()
      data.os("contacts").isEmpty() -> Empty("No one here yet", "Add people by hand, or with a sign-up form.")
      else -> data.os("contacts").forEach { ct ->
        ToolRow(ct.str("name") ?: ct.s("email"), "${ct.s("email")} · ${ct.s("status")}${ct.strs("tags").takeIf { it.isNotEmpty() }?.let { " · " + it.joinToString(", ") } ?: ""}", mono = (ct.str("name") ?: ct.s("email")).take(1).uppercase(), faded = ct.s("status") != "subscribed") { open = ct }
      }
    }
    Caption("Sign-up forms")
    forms.forEach { f ->
      ToolRow(f.s("name"), "${f.int("submissions")} sign-ups · tap to copy its link", icon = R.drawable.ic_link, right = "Remove") { Api.run("Form removed") { Api.m("lists:removeForm", "id" to f.s("id")) } }
      if (site != null) Row(Modifier.padding(start = 20.dp, bottom = 8.dp)) { Pill("Copy link") { copy(ctx, "$site/f/${f.s("publicId")}") } }
    }
    Row(Modifier.padding(horizontal = 20.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
      Pill("Import CSV", R.drawable.ic_upload) { importCsv.launch(arrayOf("text/csv", "text/comma-separated-values", "text/plain", "application/vnd.ms-excel")) }
      Pill("New form", R.drawable.ic_plus) { form = true }
      Pill("Delete list", R.drawable.ic_trash) { del = true }
    }
  }
  Sheet(adding, { adding = false }, title = "Add people") {
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Field(null, paste, { paste = it }, minLines = 4, placeholder = "ana@example.com\nBo Li <bo@example.com>", hint = "One per line or separated by commas. Only add people who asked to hear from you.")
      Button("Add", Modifier.fillMaxWidth(), enabled = paste.contains('@')) {
        val people = paste.split('\n', ',', ';').mapNotNull { raw ->
          val t = raw.trim()
          val email = Regex("[^<\\s]+@[^>\\s]+").find(t)?.value ?: return@mapNotNull null
          val name = t.substringBefore('<').trim().takeIf { it.isNotEmpty() && it != email }
          mapOf("email" to email.lowercase(), "name" to name)
        }
        adding = false; paste = ""
        Api.run(plural(people.size, "person", "people") + " added") { Api.m("lists:addContacts", "listId" to id, "contacts" to people, "source" to "manual") }
      }
    }
  }
  val ct = open
  Sheet(ct != null, { open = null }) {
    if (ct == null) return@Sheet
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
      T(ct.str("name") ?: ct.s("email"), size = 18f, weight = W.Semi)
      T("${ct.s("email")} · ${ct.int("opens")} opens · ${ct.int("clicks")} clicks · joined ${ago(ct.long("createdAt"))}", size = 11.5f, mono = true, color = p.inkFaint)
      Segments(listOf("subscribed" to "Subscribed", "unsubscribed" to "Unsubscribed"), ct.s("status"), { s -> open = null; Api.run { Api.m("lists:updateContact", "contactId" to ct.s("id"), "status" to s) } })
      var cname by remember(ct.s("id")) { mutableStateOf(ct.s("name")) }
      var tags by remember(ct.s("id")) { mutableStateOf(ct.strs("tags").joinToString(", ")) }
      var fields by remember(ct.s("id")) { mutableStateOf(ct.o("fields")?.entries?.joinToString("\n") { (k, v) -> "$k=${(v as? kotlinx.serialization.json.JsonPrimitive)?.content ?: ""}" } ?: "") }
      Field("Name", cname, { cname = it })
      Field("Tags", tags, { tags = it }, placeholder = "customer, beta", hint = "Separate with commas. Segments and forms use them.")
      Field("Fields", fields, { fields = it }, minLines = 2, mono = true, placeholder = "company=Harbor\ncity=Bristol", hint = "One per line, as name=value. Broadcasts can merge them in.")
      Button("Save", Modifier.fillMaxWidth(), kind = Btn.Secondary, height = 46.dp) {
        val map = fields.lines().mapNotNull { l -> l.split('=', limit = 2).takeIf { it.size == 2 && it[0].isNotBlank() }?.let { it[0].trim() to it[1].trim() } }.toMap()
        open = null
        Api.run("Saved") { Api.m("lists:updateContact", "contactId" to ct.s("id"), "name" to cname, "tags" to tags, "fields" to map) }
      }
      // What every broadcast did with them.
      val act = live("lists:activity", "contactId" to ct.s("id")).obj
      val sends = act.os("sends")
      if (sends.isNotEmpty()) {
        T("Broadcasts", size = 12.5f, weight = W.Medium, color = p.inkSoft)
        sends.take(12).forEach { r ->
          Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            T(r.s("broadcast"), Modifier.weight(1f), size = 13.5f, lines = 1)
            T(
              listOfNotNull(r.s("status"), r.long("openedAt").takeIf { it > 0 }?.let { "opened" }, r.long("clickedAt").takeIf { it > 0 }?.let { "clicked" }).joinToString(" · "),
              size = 11.5f, mono = true, color = p.inkFaint,
            )
          }
        }
      } else if (act != null) T("No broadcasts sent to them yet.", size = 12.5f, color = p.inkFaint)
      SheetRow("Remove from list", R.drawable.ic_trash) { open = null; Api.run("Removed") { Api.m("lists:removeContacts", "contactIds" to listOf(ct.s("id"))) } }
    }
  }
  Sheet(form, { form = false }, title = "New sign-up form") {
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Field("Name", formName, { formName = it }, placeholder = "Footer form")
      SettingRow("Double opt-in", "People confirm by email before they’re added.") { Switch(doubleOpt, { doubleOpt = it }) }
      Button("Make form", Modifier.fillMaxWidth(), enabled = formName.isNotBlank() && addresses.isNotEmpty()) {
        form = false
        val n = formName; formName = ""
        Api.run("Form made") { Api.m("lists:saveForm", "listId" to id, "name" to n, "doubleOptIn" to doubleOpt, "fromAddressId" to addresses.first().s("id"), "tags" to "") }
      }
    }
  }
  ConfirmSheet(del, "Delete ${list?.s("name") ?: "this list"}?", "Its people and forms go too. Sent broadcasts keep their reports.", "Delete", onConfirm = {
    del = false; nav.pop(); Api.run("List deleted") { Api.m("lists:remove", "listId" to id) }
  }, onDismiss = { del = false })
}

// ---------------- team ----------------

/** Team: shared inboxes you belong to, their threads by status, and invites. */
@Composable
fun TeamTool(addressId: String?) {
  if (addressId != null) return TeamInbox(addressId)
  val nav = LocalNav.current
  val mine = live("shared:mine").obj
  ToolPage("Team", mine?.let { "${it.os("inboxes").size} shared inboxes" }) {
    if (mine == null) return@ToolPage Loading()
    Invites(mine)
    val inboxes = mine.os("inboxes")
    if (inboxes.isEmpty()) Empty("No shared inboxes", "Share one of your addresses with teammates from Settings › Team, or accept an invite.")
    inboxes.forEach { i ->
      ToolRow(i.s("address"), "${i.s("role")} · ${i.int("open")} open · ${i.int("mine")} yours${i.str("owner")?.let { o -> if (o.isNotBlank()) " · $o’s" else "" } ?: ""}", icon = R.drawable.ic_team, chevron = true) {
        nav.push(Route.Tool("team", i.s("addressId")))
      }
    }
  }
}

@Composable
private fun Invites(mine: JsonObject) {
  val invites = mine.os("invites")
  if (invites.isEmpty()) return
  Caption("Invites")
  invites.forEach { inv ->
    ToolRow(inv.s("address"), "${inv.s("from")} invited you as ${inv.s("role")}", icon = R.drawable.ic_mail)
    Row(Modifier.padding(start = 74.dp, bottom = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
      Pill("Join") { Api.run("Joined ${inv.s("address")}") { Api.m("shared:respond", "memberId" to inv.s("id"), "accept" to true) } }
      Pill("Decline") { Api.run("Declined") { Api.m("shared:respond", "memberId" to inv.s("id"), "accept" to false) } }
    }
  }
}

@Composable
private fun TeamInbox(addressId: String) {
  val nav = LocalNav.current
  var view by remember { mutableStateOf("open") }
  val data = live("shared:list", "addressId" to addressId, "view" to view).obj
  ToolPage(
    data?.s("address")?.substringBefore('@') ?: "Team",
    data?.let { "${it.s("role")} · ${it.os("rows").size} ${view}" },
    chips = listOf("open" to "Open", "mine" to "Mine", "unassigned" to "Unassigned", "pending" to "Pending", "done" to "Done"),
    chip = view, onChip = { view = it },
  ) {
    when {
      data == null -> Loading()
      data.os("rows").isEmpty() -> Empty("Nothing $view", "Threads to this shared address show up here.")
      else -> data.os("rows").forEach { r ->
        val row = SyncRow.of(r)
        MailRow(row, com.echomail.android.data.Box.Inbox, false, false, onOpen = { nav.push(Route.Thread(row.id)) }, onSelect = {}, onAct = {}, swipe = false, sub = r.str("assignee") ?: r.s("teamStatus"))
      }
    }
  }
}

/** Settings › Team: share your addresses and manage who's on each. */
@Composable
fun TeamSettings() {
  val addresses = live("domains:addresses").objs
  val mine = live("shared:mine").obj
  var open by remember { mutableStateOf<JsonObject?>(null) }
  if (mine != null) Invites(mine)
  Note("Share an address with teammates. Members can reply as it, assign threads and leave notes; viewers can read.")
  addresses.forEach { a -> ToolRow(a.s("address"), "tap to see members", icon = R.drawable.ic_team, chevron = true) { open = a } }
  val a = open
  val members = live("shared:members", "addressId" to (a?.s("id") ?: ""), enabled = a != null).objs
  var username by remember { mutableStateOf("") }
  var role by remember { mutableStateOf("member") }
  Sheet(a != null, { open = null }, title = a?.s("address"), scroll = true) {
    if (a == null) return@Sheet
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
      if (members.isEmpty()) T("Only you so far.", size = 13f, color = c.inkSoft)
      members.forEach { m ->
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          Column(Modifier.weight(1f)) {
            T(m.s("username"), size = 15f, weight = W.Medium)
            T("${m.s("role")} · ${m.s("status")}", size = 11.5f, mono = true, color = c.inkFaint)
          }
          Pill(if (m.s("role") == "member") "Make viewer" else "Make member", height = 32.dp) { Api.run { Api.m("shared:setRole", "memberId" to m.s("id"), "role" to if (m.s("role") == "member") "viewer" else "member") } }
          Pill("Remove", height = 32.dp) { Api.run("Removed") { Api.m("shared:removeMember", "memberId" to m.s("id")) } }
        }
      }
      Field("Invite by username", username, { username = it.trim().lowercase() }, mono = true, keyboard = KeyboardType.Ascii)
      Segments(listOf("member" to "Member", "viewer" to "Viewer"), role, { role = it })
      Button("Invite", Modifier.fillMaxWidth(), kind = Btn.Secondary, height = 46.dp, enabled = username.isNotBlank()) {
        val u = username; username = ""
        Api.run("Invited $u") { Api.m("shared:invite", "addressId" to a.s("id"), "username" to u, "role" to role) }
      }
    }
  }
}
