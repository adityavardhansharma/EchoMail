package com.echomail.android.screens

import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.echomail.android.R
import com.echomail.android.data.Api
import com.echomail.android.data.ConvexException
import com.echomail.android.data.bool
import com.echomail.android.data.int
import com.echomail.android.data.live
import com.echomail.android.data.long
import com.echomail.android.data.o
import com.echomail.android.data.obj
import com.echomail.android.data.objs
import com.echomail.android.data.os
import com.echomail.android.data.parseJson
import com.echomail.android.data.s
import com.echomail.android.data.snoozeOptions
import com.echomail.android.data.str
import com.echomail.android.data.text
import com.echomail.android.ui.BareField
import com.echomail.android.ui.Haptic
import com.echomail.android.ui.Icon
import com.echomail.android.ui.LocalNav
import com.echomail.android.ui.RoundButton
import com.echomail.android.ui.Route
import com.echomail.android.ui.Sheet
import com.echomail.android.ui.SheetRow
import com.echomail.android.ui.Spinner
import com.echomail.android.ui.Switch
import com.echomail.android.ui.T
import com.echomail.android.ui.W
import com.echomail.android.ui.bytes
import com.echomail.android.ui.c
import com.echomail.android.ui.echo
import com.echomail.android.ui.haptic
import com.echomail.android.ui.press
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

private enum class ComposeSheet { From, Later, Templates }

/**
 * Writing: a draft on the server from the first keystroke, saved as you type. Send goes through the undo
 * window (Settings › Undo send), with Undo in the echo; Send later picks a time. Close keeps the draft.
 */
@OptIn(ExperimentalLayoutApi::class, kotlinx.coroutines.FlowPreview::class)
@Composable
fun ComposeScreen(route: Route.Compose) {
  val p = c
  val nav = LocalNav.current
  val ctx = LocalContext.current
  val scope = rememberCoroutineScope()
  var draftId by remember { mutableStateOf(route.draftId) }
  var loaded by remember { mutableStateOf(false) }
  var to by remember { mutableStateOf(route.to ?: "") }
  var cc by remember { mutableStateOf("") }
  var bcc by remember { mutableStateOf("") }
  var subject by remember { mutableStateOf("") }
  var body by remember { mutableStateOf("") }
  var fromAddressId by remember { mutableStateOf<String?>(null) }
  var fromAliasId by remember { mutableStateOf<String?>(null) }
  var followUp by remember { mutableStateOf(0) }
  var showCc by remember { mutableStateOf(false) }
  var sheet by remember { mutableStateOf<ComposeSheet?>(null) }
  var sending by remember { mutableStateOf(false) }
  var error by remember { mutableStateOf<String?>(null) }
  val uploads = remember { mutableStateListOf<String>() }

  val settings = live("settings:get").obj
  val addresses = live("domains:addresses").objs
  val aliases = live("aliases:sendable").objs
  val sharedFrom = live("shared:sendable").objs
  // Writing a reply in a shared thread: the team sees "replying" until the composer closes.
  val team = route.threadId?.let { live("shared:threadMeta", "threadId" to it).obj }
  LaunchedEffect(team != null) {
    val tid = route.threadId ?: return@LaunchedEffect
    if (team == null) return@LaunchedEffect
    while (true) {
      runCatching { Api.m("shared:heartbeat", "threadId" to tid, "state" to "replying") }
      delay(20_000)
    }
  }
  val draft = draftId?.let { live("drafts:get", "draftId" to it).obj }

  // Start (or open) the draft.
  LaunchedEffect(Unit) {
    com.echomail.android.data.Lessons.hit("compose")
    if (draftId == null) {
      draftId = runCatching {
        Api.m("drafts:start", "mode" to route.mode, "messageId" to route.messageId, "to" to route.to).text
      }.onFailure { error = it.message }.getOrNull()
    }
  }
  // Fill the fields once from the server's copy (it prefills replies: To, Re: subject, the quote).
  LaunchedEffect(draft != null) {
    val d = draft ?: return@LaunchedEffect
    if (loaded) return@LaunchedEffect
    to = d.s("to").ifEmpty { to }
    cc = d.s("cc")
    bcc = d.s("bcc")
    showCc = cc.isNotEmpty() || bcc.isNotEmpty()
    subject = d.s("subject")
    body = d.s("body")
    fromAddressId = d.str("fromAddressId")
    fromAliasId = d.str("fromAliasId")
    followUp = d.int("followUpDays")
    loaded = true
  }

  suspend fun save() {
    val id = draftId ?: return
    Api.m(
      "drafts:save", "draftId" to id, "to" to to, "cc" to cc, "bcc" to bcc, "subject" to subject, "body" to body,
      "fromAddressId" to fromAddressId, "fromAliasId" to (fromAliasId ?: kotlinx.serialization.json.JsonNull), "followUpDays" to followUp,
    )
  }
  // Saved as you type, three quarters of a second after the last key.
  LaunchedEffect(loaded) {
    if (!loaded) return@LaunchedEffect
    snapshotFlow { listOf(to, cc, bcc, subject, body, fromAddressId, fromAliasId, followUp) }.drop(1).debounce(750).collect { runCatching { save() } }
  }

  fun close() {
    scope.launch {
      runCatching { save() }
      if (to.isNotBlank() || subject.isNotBlank() || body.isNotBlank()) echo("Kept as draft")
      else draftId?.let { id -> runCatching { Api.m("drafts:discard", "draftId" to id) } }
    }
    nav.pop()
  }

  fun send(at: Long? = null, whenText: String? = null) {
    val id = draftId ?: return
    if (sending || uploads.isNotEmpty()) return
    if (to.isBlank()) {
      error = "Add someone to send it to."
      haptic(Haptic.Reject)
      return
    }
    sending = true
    error = null
    scope.launch {
      try {
        save()
        val undoSeconds = settings.int("undoSeconds", 10)
        if (at == null && undoSeconds == 0) {
          val r = Api.a("sendActions:send", "draftId" to id)
          Api.errorOf(r)?.let { throw ConvexException(it) }
          haptic(Haptic.Confirm)
          echo("Sent", to)
          nav.pop()
          return@launch
        }
        val q = Api.m("drafts:queueSend", "draftId" to id, "at" to at).obj
        haptic(Haptic.Confirm)
        val sendAt = q.long("sendAt")
        nav.pop()
        if (at != null) {
          echo("Sends $whenText", to, undo = { cancel(id, nav) })
        } else {
          echo("Sending", "in ${((sendAt - System.currentTimeMillis()) / 1000).coerceAtLeast(1)} s · $to", undo = { cancel(id, nav) }, ms = (undoSeconds * 1000L).coerceAtLeast(3000))
        }
      } catch (e: Exception) {
        sending = false
        haptic(Haptic.Reject)
        error = e.message
      }
    }
  }

  // Attachments go straight to storage, then onto the draft.
  val pick = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
    val id = draftId ?: return@rememberLauncherForActivityResult
    uris.forEach { uri ->
      scope.launch {
        val (name, size) = withContext(Dispatchers.IO) { fileInfo(ctx, uri) }
        uploads += name
        try {
          upload(ctx, uri, id, name, size)
        } catch (e: Exception) {
          error = "$name: ${e.message}"
        } finally {
          uploads -= name
        }
      }
    }
  }

  BackHandler(com.echomail.android.ui.isTopPage()) { if (sheet != null) sheet = null else close() }

  val title = when (route.mode) { "reply" -> "Reply"; "replyAll" -> "Reply all"; "forward" -> "Forward"; else -> "New message" }
  val fromLabel = fromAliasId?.let { a -> aliases.firstOrNull { it.s("id") == a }?.s("address") }
    ?: fromAddressId?.let { a -> (addresses + sharedFrom).firstOrNull { it.s("id") == a }?.s("address") }
    ?: addresses.firstOrNull { it.bool("canSend") }?.s("address") ?: "…"

  Column(Modifier.fillMaxSize().background(p.raised).statusBarsPadding().imePadding()) {
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
      RoundButton(R.drawable.ic_down) { close() }
      T(title, Modifier.weight(1f), size = 15f, weight = W.Semi, align = androidx.compose.ui.text.style.TextAlign.Center)
      Box(
        Modifier.size(44.dp).clip(CircleShape).background(Brush.verticalGradient(listOf(p.primaryTop, p.primary))).press(enabled = !sending, scaleTo = 0.9f) { send() },
        contentAlignment = Alignment.Center,
      ) { if (sending) Spinner(18.dp, p.onPrimary) else Icon(R.drawable.ic_up, 20.dp, p.onPrimary) }
    }
    Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
      ComposeRow("From") {
        Row(Modifier.weight(1f).press { sheet = ComposeSheet.From }, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
          T(fromLabel, Modifier.weight(1f, fill = false), size = 13f, mono = true, lines = 1)
          Icon(R.drawable.ic_down, 14.dp, p.inkFaint)
        }
      }
      ComposeRow("To") {
        BareField(to, { to = it }, "Name or address", Modifier.weight(1f), keyboard = KeyboardType.Email)
        if (!showCc) T("Cc", Modifier.press { showCc = true }.padding(6.dp), size = 13f, color = p.inkFaint)
      }
      Suggestions(to) { to = it }
      if (showCc) {
        ComposeRow("Cc") { BareField(cc, { cc = it }, "", Modifier.weight(1f), keyboard = KeyboardType.Email) }
        Suggestions(cc) { cc = it }
        ComposeRow("Bcc") { BareField(bcc, { bcc = it }, "", Modifier.weight(1f), keyboard = KeyboardType.Email) }
      }
      ComposeRow("Subject") { BareField(subject, { subject = it }, "Subject", Modifier.weight(1f), weight = W.Medium, caps = true) }
      BareField(
        body, { body = it }, "Write, or type / for snippets",
        Modifier.fillMaxWidth().heightIn(min = 240.dp).padding(horizontal = 20.dp, vertical = 16.dp),
        singleLine = false, ime = ImeAction.Default, caps = true,
      )
      val atts = draft.os("attachments")
      if (atts.isNotEmpty() || uploads.isNotEmpty()) {
        FlowRow(Modifier.padding(horizontal = 20.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
          atts.forEach { a ->
            Row(
              Modifier.height(34.dp).clip(RoundedCornerShape(17.dp)).border(1.dp, p.line, RoundedCornerShape(17.dp)).padding(start = 12.dp, end = 4.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
              Icon(R.drawable.ic_attach, 14.dp, p.inkSoft)
              T(a.s("filename"), size = 12f, mono = true, color = p.inkSoft, lines = 1)
              T(bytes(a.long("size")), size = 11f, mono = true, color = p.inkFaint)
              Box(Modifier.size(28.dp).clip(CircleShape).press { Api.run { Api.m("drafts:detach", "attachmentId" to a.s("id")) } }, contentAlignment = Alignment.Center) {
                Icon(R.drawable.ic_close, 14.dp, p.inkFaint)
              }
            }
          }
          uploads.forEach { n ->
            Row(Modifier.height(34.dp).clip(RoundedCornerShape(17.dp)).background(p.lift).padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
              Spinner(12.dp)
              T(n, size = 12f, mono = true, color = p.inkSoft, lines = 1)
            }
          }
        }
      }
      error?.let { T(it, Modifier.padding(horizontal = 20.dp, vertical = 10.dp), size = 13f, lineHeight = 19f) }
      Spacer(Modifier.height(20.dp))
    }
    // Snippets: type / and a few letters at the start of a word; matching templates and snippets ride above
    // the keyboard, and picking one replaces the /word with its text.
    val slash = Regex("(?:^|\\s)/([\\w-]*)$").find(body)
    val snippets = live("templates:list", enabled = slash != null).objs
    if (slash != null) {
      val word = slash.groupValues[1].lowercase()
      val hits = snippets.filter { it.s("name").lowercase().replace(' ', '-').startsWith(word) || it.s("name").lowercase().contains(word) }.take(6)
      if (hits.isNotEmpty()) Row(
        Modifier.fillMaxWidth().background(p.raised).horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        hits.forEach { t ->
          ToolChip(if (t.s("kind") == "template") R.drawable.ic_list else R.drawable.ic_copy, t.s("name")) {
            val cut = body.length - slash.groupValues[1].length - 1
            body = body.substring(0, cut) + t.s("body")
            if (t.s("kind") == "template" && subject.isBlank()) subject = t.s("subject")
            haptic(Haptic.Select)
          }
        }
      } else if (snippets.isEmpty()) T("No snippets yet: make them in Settings › Writing", Modifier.fillMaxWidth().background(p.raised).padding(horizontal = 20.dp, vertical = 8.dp), size = 12f, color = p.inkFaint)
    }
    // The tool strip rides on the keyboard.
    Row(
      Modifier.fillMaxWidth().background(p.raised).navigationBarsPadding().padding(horizontal = 12.dp, vertical = 8.dp).horizontalScroll(rememberScrollState()),
      horizontalArrangement = Arrangement.spacedBy(6.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      ToolChip(R.drawable.ic_attach, "Attach") { pick.launch(arrayOf("*/*")) }
      ToolChip(R.drawable.ic_list, "Templates") { sheet = ComposeSheet.Templates }
      ToolChip(R.drawable.ic_later, "Send later") { sheet = ComposeSheet.Later }
      Row(Modifier.height(36.dp).padding(start = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        T("Follow up", size = 13f, color = p.inkSoft)
        Switch(followUp > 0, { followUp = if (it) (settings.int("followUpDays").takeIf { d -> d > 0 } ?: 3) else 0 })
      }
    }
  }

  Sheet(sheet == ComposeSheet.From, { sheet = null }, title = "Send from", scroll = true) {
    addresses.filter { it.bool("canSend") }.forEach { a ->
      SheetRow(a.s("address"), R.drawable.ic_mail, selected = fromAliasId == null && (fromAddressId ?: addresses.firstOrNull()?.s("id")) == a.s("id")) {
        fromAddressId = a.s("id"); fromAliasId = null; sheet = null
      }
    }
    if (sharedFrom.isNotEmpty()) {
      T("Shared inboxes", Modifier.padding(start = 14.dp, top = 10.dp, bottom = 6.dp), size = 11.5f, mono = true, color = p.inkFaint)
      sharedFrom.filter { it.bool("canSend") }.forEach { a ->
        SheetRow(a.s("address"), R.drawable.ic_team, selected = fromAliasId == null && fromAddressId == a.s("id")) { fromAddressId = a.s("id"); fromAliasId = null; sheet = null }
      }
    }
    if (aliases.isNotEmpty()) {
      T("Aliases", Modifier.padding(start = 14.dp, top = 10.dp, bottom = 6.dp), size = 11.5f, mono = true, color = p.inkFaint)
      aliases.forEach { a ->
        SheetRow(a.s("address"), R.drawable.ic_at, a.str("label"), selected = fromAliasId == a.s("id")) { fromAliasId = a.s("id"); sheet = null }
      }
    }
  }

  Sheet(sheet == ComposeSheet.Later, { sheet = null }, title = "Send later") {
    snoozeOptions().forEach { o -> SheetRow(o.label, detail = o.whenText) { sheet = null; send(o.at, o.whenText) } }
    SheetRow("Pick a date and time", R.drawable.ic_calendar, faint = true) { sheet = null; com.echomail.android.ui.pickDateTime(ctx) { at, label -> send(at, label) } }
  }

  val templates = live("templates:list", enabled = sheet == ComposeSheet.Templates).objs
  Sheet(sheet == ComposeSheet.Templates, { sheet = null }, title = "Templates and snippets", scroll = true) {
    if (templates.isEmpty()) T("Make templates in Settings › Writing.", Modifier.padding(14.dp), size = 13f, color = p.inkSoft)
    templates.forEach { t ->
      SheetRow(t.s("name"), if (t.s("kind") == "template") R.drawable.ic_list else R.drawable.ic_copy, t.s("kind")) {
        sheet = null
        if (t.s("kind") == "template" && subject.isBlank()) subject = t.s("subject")
        body = if (body.isBlank()) t.s("body") else body.trimEnd() + "\n\n" + t.s("body")
      }
    }
  }
}

private fun cancel(draftId: String, nav: com.echomail.android.ui.Nav) {
  Api.run {
    val r = Api.m("drafts:cancelSend", "draftId" to draftId)
    val err = Api.errorOf(r)
    if (err != null) echo("Too late", err) else {
      echo("Not sent", "back in the draft")
      nav.push(Route.Compose(draftId = draftId))
    }
  }
}

@Composable
private fun ComposeRow(label: String, content: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit) {
  val p = c
  Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 20.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
    T(label, Modifier.width(56.dp), size = 14f, color = p.inkFaint)
    content()
  }
  Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
}

/** People you've written with, as you type the last address in a field. */
@Composable
private fun Suggestions(field: String, onPick: (String) -> Unit) {
  val p = c
  val last = field.substringAfterLast(',').trim()
  var hits by remember { mutableStateOf<List<JsonObject>>(emptyList()) }
  LaunchedEffect(last) {
    if (last.length < 2 || last.contains('@') && last.substringAfter('@').contains('.')) {
      hits = emptyList()
      return@LaunchedEffect
    }
    delay(150)
    hits = runCatching { Api.q("people:suggest", "q" to last.lowercase()).objs.take(4) }.getOrDefault(emptyList())
  }
  if (hits.isEmpty()) return
  Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
    hits.forEach { h ->
      Column(
        Modifier.clip(RoundedCornerShape(14.dp)).background(p.lift).press {
          val head = field.substringBeforeLast(',', "").trim()
          onPick((if (head.isEmpty()) "" else "$head, ") + h.s("address") + ", ")
          hits = emptyList()
        }.padding(horizontal = 12.dp, vertical = 6.dp),
      ) {
        h.str("name")?.let { T(it, size = 13f, weight = W.Medium, lines = 1) }
        T(h.s("address"), size = 11f, mono = true, color = p.inkFaint, lines = 1)
      }
    }
  }
}

@Composable
private fun ToolChip(icon: Int, label: String, onClick: () -> Unit) {
  val p = c
  Row(
    Modifier.height(36.dp).clip(RoundedCornerShape(18.dp)).background(p.lift).press(onClick = onClick).padding(horizontal = 12.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    Icon(icon, 16.dp, p.inkSoft)
    T(label, size = 13f, color = p.inkSoft)
  }
}

private fun fileInfo(ctx: android.content.Context, uri: Uri): Pair<String, Long> {
  var name = "attachment"
  var size = 0L
  ctx.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cur ->
    if (cur.moveToFirst()) {
      cur.getString(0)?.let { name = it }
      size = cur.getLong(1)
    }
  }
  return name to size
}

private val uploadHttp get() = com.echomail.android.data.Http.client

/** Uploads one file to wherever the server says (Cloudflare edge, R2 or Convex storage), then attaches it. */
private suspend fun upload(ctx: android.content.Context, uri: Uri, draftId: String, name: String, size: Long) {
  val type = ctx.contentResolver.getType(uri) ?: "application/octet-stream"
  val bytes = withContext(Dispatchers.IO) { ctx.contentResolver.openInputStream(uri)?.use { it.readBytes() } } ?: throw ConvexException("Couldn’t read the file.")
  val res = Api.a("files:uploadTarget", "size" to bytes.size, "contentType" to type, "preferEdge" to true).obj
  Api.errorOf(res ?: JsonObject(emptyMap()))?.let { throw ConvexException(it) }
  val t = res.o("target")
  val kind = t.s("kind")
  val body = bytes.toRequestBody(type.toMediaType())
  val req = Request.Builder().url(t.s("url")).header("Content-Type", type).let { if (kind == "convex") it.post(body) else it.put(body) }.build()
  val text = withContext(Dispatchers.IO) {
    uploadHttp.newCall(req).execute().use { r ->
      if (!r.isSuccessful) throw ConvexException("Upload failed (${r.code}).")
      r.body?.string().orEmpty()
    }
  }
  when (kind) {
    "edge" -> {
      val o = parseJson(text).obj
      if (!o.bool("ok")) throw ConvexException(o.s("error", "Upload failed."))
      Api.m(
        "drafts:attachReceipt", "draftId" to draftId, "filename" to name,
        "receipt" to mapOf("key" to o.s("key"), "size" to o.long("size"), "contentType" to o.s("contentType"), "exp" to o.long("exp"), "sig" to o.s("sig")),
      )
    }
    "r2" -> Api.a("files:attachUpload", "draftId" to draftId, "blob" to mapOf("kind" to "r2", "key" to t.s("key")), "filename" to name, "size" to bytes.size, "contentType" to type)
    else -> {
      val storageId = parseJson(text).obj.s("storageId")
      Api.a("files:attachUpload", "draftId" to draftId, "blob" to mapOf("kind" to "convex", "storageId" to storageId), "filename" to name, "size" to bytes.size, "contentType" to type)
    }
  }
  if (size < 0) echo("Attached", name)
}
