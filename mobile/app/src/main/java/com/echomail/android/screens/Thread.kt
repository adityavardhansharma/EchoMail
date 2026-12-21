package com.echomail.android.screens

import android.content.Intent
import android.net.Uri
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.echomail.android.R
import com.echomail.android.data.Act
import com.echomail.android.data.Actions
import com.echomail.android.data.Api
import com.echomail.android.data.Box as Place
import com.echomail.android.data.Kind
import com.echomail.android.data.Lessons
import com.echomail.android.data.Live
import com.echomail.android.data.SyncRow
import com.echomail.android.data.ThreadCache
import com.echomail.android.data.ThreadStore
import com.echomail.android.data.a
import com.echomail.android.data.bool
import com.echomail.android.data.has
import com.echomail.android.data.liveState
import com.echomail.android.data.live
import com.echomail.android.data.objs
import com.echomail.android.data.obj
import com.echomail.android.data.long
import com.echomail.android.data.int
import com.echomail.android.data.o
import com.echomail.android.data.obj
import com.echomail.android.data.os
import com.echomail.android.data.s
import com.echomail.android.data.snoozeOptions
import com.echomail.android.data.str
import com.echomail.android.data.strs
import com.echomail.android.data.text
import com.echomail.android.ui.Avatar
import com.echomail.android.ui.Btn
import com.echomail.android.ui.Button
import com.echomail.android.ui.ConfirmSheet
import com.echomail.android.ui.DockClearance
import com.echomail.android.ui.DockItem
import com.echomail.android.ui.DockSpec
import com.echomail.android.ui.Empty
import com.echomail.android.ui.Field
import com.echomail.android.ui.Glyph
import com.echomail.android.ui.Haptic
import com.echomail.android.ui.Icon
import com.echomail.android.ui.LocalNav
import com.echomail.android.ui.ProvideDock
import com.echomail.android.ui.RoundButton
import com.echomail.android.ui.Route
import com.echomail.android.ui.Sheet
import com.echomail.android.ui.SheetRow
import com.echomail.android.ui.Spinner
import com.echomail.android.ui.T
import com.echomail.android.ui.W
import com.echomail.android.ui.bytes
import com.echomail.android.ui.c
import com.echomail.android.ui.echo
import com.echomail.android.ui.haptic
import com.echomail.android.ui.kc
import com.echomail.android.ui.longTime
import com.echomail.android.ui.press
import com.echomail.android.ui.combinedPress
import com.echomail.android.ui.shortTime
import kotlinx.serialization.json.JsonObject

private enum class ThreadSheet { More, Snooze, Kind, Labels, Rename, Trash, Unsubscribe, Message, Merge, Merged, LetIn }

/**
 * A thread. Messages stack oldest to newest; the newest and any unread are open, older ones fold to one line.
 * The dock becomes Done · Reply later · Snooze · More and the circle replies. In Focus mode, finishing a thread
 * moves straight to the next one in that place.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ThreadScreen(route: Route.Thread) {
  val p = c
  val nav = LocalNav.current
  val ctx = LocalContext.current
  val version by ThreadStore.version.collectAsState()
  val row = remember(version, route.id) { ThreadStore[route.id] }
  val state = liveState("mail:threadMeta", "threadId" to route.id)
  val liveMeta = (state as? Live.Value)?.value?.obj
  val cachedFlow = remember(route.id) { ThreadCache.observeMeta(route.id) }
  val cachedMeta by cachedFlow.collectAsState()
  androidx.compose.runtime.DisposableEffect(route.id) {
    onDispose {
      ThreadCache.releaseObserver(route.id)
      com.echomail.android.data.OpenTiming.abandoned(route.id)
    }
  }
  LaunchedEffect(route.id) {
    if (cachedFlow.value == null) ThreadCache.loadMeta(route.id)
  }
  LaunchedEffect(route.id, liveMeta) {
    if (liveMeta != null) ThreadCache.putMeta(route.id, liveMeta)
  }
  val meta = liveMeta ?: cachedMeta
  var sheet by remember { mutableStateOf<ThreadSheet?>(null) }
  val opened = remember(route.id) { mutableStateListOf<String>() }
  var showImages by remember(route.id) { mutableStateOf(false) }
  /** The message a long press opened the menu for. */
  var menuFor by remember(route.id) { mutableStateOf<JsonObject?>(null) }
  var contactFor by remember(route.id) { mutableStateOf<String?>(null) }
  var rule by remember(route.id) { mutableStateOf<com.echomail.android.settings.RuleDraft?>(null) }

  LaunchedEffect(route.id) {
    com.echomail.android.ui.Echo.clear()
    Lessons.hit("open")
  }
  // Opening a thread reads it, quietly. Marking read changes the thread, so the server re-runs and re-sends
  // threadMeta and the list updates; at 360ms that landed while the bodies were still loading. 1.2s is after
  // the slide and the first paint, and still well before anyone leaves a thread they opened.
  val unreadNow = androidx.compose.runtime.rememberUpdatedState(row?.unread == true)
  /** Set by "Mark unread": leaving then must not read it again. */
  val keepUnread = remember(route.id) { booleanArrayOf(false) }
  LaunchedEffect(route.id, row?.unread) {
    if (row?.unread == true) {
      kotlinx.coroutines.delay(1_200)
      Actions.act(listOf(route.id), Act.Read, silent = true)
    }
  }
  // Going back before then still reads it, as it did before the delay grew.
  androidx.compose.runtime.DisposableEffect(route.id) {
    onDispose { if (unreadNow.value && !keepUnread[0]) Actions.act(listOf(route.id), Act.Read, silent = true) }
  }

  val focusRows = remember(version, route.focus) { route.focus?.let { ThreadStore.select(it) } }
  val pos = focusRows?.indexOfFirst { it.id == route.id }?.takeIf { it >= 0 }
  LaunchedEffect(route.id, route.focus) {
    kotlinx.coroutines.delay(400)
    val upcoming = if (focusRows != null) {
      focusRows.filter { it.id != route.id }.sortedByDescending { it.unread }.take(2).map { it.id }
    } else {
      val folder = row?.folder?.let { Place.of(it) } ?: Place.Inbox
      val siblings = ThreadStore.select(folder)
      val idx = siblings.indexOfFirst { it.id == route.id }
      if (idx >= 0) listOfNotNull(siblings.getOrNull(idx + 1)?.id, siblings.getOrNull(idx - 1)?.id) else emptyList()
    }
    if (upcoming.isNotEmpty()) com.echomail.android.data.ThreadPrefetcher.prefetchMany(upcoming)
    if (route.focus != null) upcoming.firstOrNull()?.let { preparePage(ctx, it, p) }
  }
  fun next(): SyncRow? {
    val list = route.focus?.let { ThreadStore.select(it) } ?: return null
    return list.firstOrNull { it.id != route.id && it.unread } ?: list.firstOrNull { it.id != route.id }
  }
  /** After an action that takes the thread away: the next one in Focus mode, else back to the list. */
  fun leave() {
    val n = next()
    if (route.focus != null && n != null) nav.replace(Route.Thread(n.id, route.focus)) else nav.pop()
  }
  fun act(a: Act) {
    Actions.act(listOf(route.id), a)
    if (a != Act.Pin && a != Act.Unpin && a != Act.Read && a != Act.Unread) leave()
  }
  val messages = meta.os("messages")
  val last = messages.lastOrNull()
  fun reply(mode: String) {
    val shared = ThreadCache.getShared(route.id)?.meta
    // In a shared inbox the server starts (or reopens) the team's draft, sent as the shared address.
    if (shared != null && shared.s("role") != "viewer") {
      Api.run {
        val id = Api.m("shared:startReply", "threadId" to route.id, "mode" to mode).text
        if (id != null) nav.push(Route.Compose(mode = mode, draftId = id, threadId = route.id))
      }
      return
    }
    val target = messages.lastOrNull { it.str("direction") == "in" } ?: last
    nav.push(Route.Compose(mode = mode, messageId = target?.s("id"), threadId = route.id))
  }
  val screener = (row?.folder ?: meta.str("folder")) == "screener"

  ProvideDock(
    if (screener) DockSpec(
      key = "screener-thread",
      items = listOf(
        DockItem(R.drawable.ic_check, "Let in") { sheet = ThreadSheet.LetIn },
        DockItem(R.drawable.ic_spam, "Screen out") { Actions.screen(route.id, false); leave() },
        DockItem(R.drawable.ic_more, "More") { sheet = ThreadSheet.More },
      ),
      circle = R.drawable.ic_reply,
      onCircle = { reply("reply") },
    ) else DockSpec(
      key = "thread",
      items = listOf(
        DockItem(R.drawable.ic_check, "Done") { Lessons.hit("threaddone"); act(Act.Done) },
        DockItem(R.drawable.ic_later, "Reply later") { act(Act.Later) },
        DockItem(R.drawable.ic_snooze, "Snooze") { sheet = ThreadSheet.Snooze },
        DockItem(R.drawable.ic_more, "More") { sheet = ThreadSheet.More },
      ),
      circle = R.drawable.ic_reply,
      onCircle = { Lessons.hit("reply"); reply("reply") },
    ),
  )

  Column(Modifier.fillMaxSize().statusBarsPadding()) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
      RoundButton(R.drawable.ic_back) { nav.pop() }
      Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
        if (pos != null && focusRows != null) T("Focus · ${pos + 1} of ${focusRows.size}", size = 11.5f, mono = true, color = p.inkFaint)
      }
      RoundButton(R.drawable.ic_more) { sheet = ThreadSheet.More }
    }
    when {
      state is Live.Failed && meta == null -> Empty("This thread didn’t open", state.message)
      state is Live.Value && liveMeta == null -> Empty("This thread is gone", "It was deleted, or it belongs to another account.")
      meta == null && row == null -> Box(Modifier.fillMaxWidth().padding(top = 80.dp), contentAlignment = Alignment.Center) { Spinner(22.dp) }
      meta == null && row != null -> Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, top = 14.dp, bottom = DockClearance),
        verticalArrangement = Arrangement.spacedBy(18.dp),
      ) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
          T(row.subject.ifBlank { "(no subject)" }, size = 24f, weight = W.Semi, lineHeight = 30f)
          if (row.realSubject != null) T("Renamed for you · was “${row.realSubject}”", size = 11.5f, mono = true, color = p.inkFaint)
          FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(
              Modifier.height(26.dp).clip(RoundedCornerShape(13.dp)).background(p.lift).padding(horizontal = 10.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(7.dp),
            ) {
              Glyph(row.kind, true, 7.dp)
              T(row.kind.label, size = 12f, color = p.inkSoft)
            }
            row.labels.forEach { l ->
              Box(Modifier.height(26.dp).clip(RoundedCornerShape(13.dp)).border(1.dp, p.line, RoundedCornerShape(13.dp)).padding(horizontal = 10.dp), contentAlignment = Alignment.Center) {
                T(l, size = 12f, color = p.inkSoft)
              }
            }
          }
        }
        Column(Modifier.fillMaxWidth().padding(top = 6.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
          Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
          Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Avatar(row.from)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
              T(row.from, size = 15f, weight = W.Semi, lines = 1)
              T(longTime(row.lastMessageAt), size = 11f, mono = true, color = p.inkFaint, lines = 1)
            }
          }
          MailBodySkeleton()
        }
      }
      else -> Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, top = 14.dp, bottom = DockClearance),
        verticalArrangement = Arrangement.spacedBy(18.dp),
      ) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
          T(meta.s("subject").ifBlank { "(no subject)" }, size = 24f, weight = W.Semi, lineHeight = 30f)
          if (meta.str("realSubject") != null) T("Renamed for you · was “${meta.s("realSubject")}”", size = 11.5f, mono = true, color = p.inkFaint)
          FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            val kind = Kind.of(meta.str("kind"))
            Row(
              Modifier.height(26.dp).clip(RoundedCornerShape(13.dp)).background(p.lift).press { sheet = ThreadSheet.Kind }.padding(horizontal = 10.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(7.dp),
            ) {
              Glyph(kind, true, 7.dp)
              T(kind.label, size = 12f, color = p.inkSoft)
            }
            meta.strs("labels").forEach { l ->
              Box(Modifier.height(26.dp).clip(RoundedCornerShape(13.dp)).border(1.dp, p.line, RoundedCornerShape(13.dp)).padding(horizontal = 10.dp), contentAlignment = Alignment.Center) {
                T(l, size = 12f, color = p.inkSoft)
              }
            }
            last?.str("recipientAddress")?.let { T("to $it", size = 11.5f, mono = true, color = p.inkFaint) }
          }
          meta.o("alias")?.let { al ->
            T("via alias ${al.s("address")}${if (al.bool("on")) "" else " (off)"}", size = 11.5f, mono = true, color = p.inkFaint)
          }
        }
        TeamPanel(route.id)
        val firstUnread = messages.indexOfFirst { it.bool("unread") }
        messages.forEachIndexed { i, m ->
          val id = m.s("id")
          val open = id in opened || i == messages.lastIndex || (firstUnread >= 0 && i >= firstUnread)
          androidx.compose.runtime.key(id) {
            Message(
              m,
              open = open,
              showImages = showImages || m.bool("imagesAllowed"),
              onToggle = { if (id in opened) opened.remove(id) else opened.add(id) },
              onAllowImages = { sender ->
                showImages = true
                Api.run("Images from $sender will load from now on") { Api.m("mail:allowImages", "sender" to sender) }
              },
              onShowOnce = { showImages = true },
              onMailto = { addr -> nav.push(Route.Compose(to = addr)) },
              onRetry = { Api.run("Sending again") { Api.m("delivery:retry", "messageId" to id) } },
              onMenu = { menuFor = m; sheet = ThreadSheet.Message },
              onSender = { contactFor = m.o("from").s("address") },
              onShown = { com.echomail.android.data.OpenTiming.shown(route.id) },
            )
          }
        }
        if (row?.noReply == true) T("The sender doesn’t read replies to this address.", size = 12.5f, color = p.inkFaint)
      }
    }
  }

  // ---- sheets ----
  Sheet(sheet == ThreadSheet.More, { sheet = null }, scroll = true) {
    val starred = row?.starred ?: meta.bool("starred")
    SheetRow("Reply all", R.drawable.ic_replyall) { sheet = null; reply("replyAll") }
    SheetRow("Forward", R.drawable.ic_forward) { sheet = null; reply("forward") }
    SheetRow(if (starred) "Unpin" else "Pin", R.drawable.ic_pin) { sheet = null; act(if (starred) Act.Unpin else Act.Pin) }
    SheetRow("Mark unread", R.drawable.ic_unread) { sheet = null; keepUnread[0] = true; Actions.act(listOf(route.id), Act.Unread); nav.pop() }
    SheetRow("Set aside", R.drawable.ic_aside) { sheet = null; act(Act.Aside) }
    if ((row?.folder ?: "") != "inbox") SheetRow("Move to inbox", R.drawable.ic_inbox) { sheet = null; act(Act.Inbox) }
    SheetRow("Move to category", R.drawable.ic_stack) { sheet = ThreadSheet.Kind }
    SheetRow("Labels", R.drawable.ic_tag) { sheet = ThreadSheet.Labels }
    SheetRow("Rename for me", R.drawable.ic_drafts) { sheet = ThreadSheet.Rename }
    SheetRow("Merge another thread in", R.drawable.ic_merge) { sheet = ThreadSheet.Merge }
    if (meta.bool("hasMerges")) SheetRow("Merged into this thread", R.drawable.ic_stack) { sheet = ThreadSheet.Merged }
    if (messages.any { it.has("unsubscribe") && !it.has("unsubscribedAt") }) SheetRow("Unsubscribe", R.drawable.ic_out) { sheet = ThreadSheet.Unsubscribe }
    last?.o("from")?.s("address")?.let { addr ->
      SheetRow("Make a rule for ${addr.substringBefore('@')}", R.drawable.ic_rule) {
        sheet = null
        rule = com.echomail.android.settings.RuleDraft(name = last.o("from").str("name") ?: addr, from = addr)
      }
      SheetRow("Block ${addr.substringBefore('@')}", R.drawable.ic_shield) {
        sheet = null
        Api.run("Blocked $addr") { Api.m("people:setSender", "address" to addr, "list" to "block") }
        act(Act.Spam)
      }
    }
    SheetRow(if (row?.folder == "spam") "Not spam" else "Spam", R.drawable.ic_spam) { sheet = null; act(if (row?.folder == "spam") Act.NotSpam else Act.Spam) }
    SheetRow(if (row?.folder == "trash") "Delete forever" else "Trash", R.drawable.ic_trash) {
      if (row?.folder == "trash") sheet = ThreadSheet.Trash else { sheet = null; act(Act.Trash) }
    }
  }

  // One message: reply to it, forward it, copy it. (Long press on its header.)
  val mm = menuFor
  Sheet(sheet == ThreadSheet.Message, { sheet = null }) {
    if (mm == null) return@Sheet
    val who = mm.o("from").let { it.str("name") ?: it.s("address") }
    T("$who · ${longTime(mm.long("date"))}", Modifier.padding(start = 14.dp, bottom = 8.dp), size = 11.5f, mono = true, color = p.inkFaint)
    SheetRow("Reply to this message", R.drawable.ic_reply) { sheet = null; nav.push(Route.Compose(mode = "reply", messageId = mm.s("id"), threadId = route.id)) }
    SheetRow("Reply all to this message", R.drawable.ic_replyall) { sheet = null; nav.push(Route.Compose(mode = "replyAll", messageId = mm.s("id"), threadId = route.id)) }
    SheetRow("Forward this message", R.drawable.ic_forward) { sheet = null; nav.push(Route.Compose(mode = "forward", messageId = mm.s("id"), threadId = route.id)) }
    SheetRow("Copy its text", R.drawable.ic_copy) {
      sheet = null
      com.echomail.android.auth.copy(ctx, mm.str("text") ?: mm.s("snippet"))
    }
    SheetRow("About ${mm.o("from").let { it.str("name") ?: it.s("address") }}", R.drawable.ic_user) { sheet = null; contactFor = mm.o("from").s("address") }
    SheetRow("Write to ${mm.o("from").s("address").substringBefore('@')}", R.drawable.ic_compose) { sheet = null; nav.push(Route.Compose(to = mm.o("from").s("address"))) }
    if (messages.size > 1) SheetRow("Move into its own thread", R.drawable.ic_merge) {
      sheet = null
      Api.run {
        val fresh = Api.m("threads:split", "messageId" to mm.s("id")).text
        haptic(Haptic.Confirm)
        echo("Moved into its own thread", undo = null)
        if (fresh != null) nav.push(Route.Thread(fresh))
      }
    }
  }

  // Merge: threads that look like the same conversation, newest first. The merged one's messages join this one.
  val candidates = live("threads:candidates", "threadId" to route.id, enabled = sheet == ThreadSheet.Merge).objs
  var remember by remember { mutableStateOf(true) }
  Sheet(sheet == ThreadSheet.Merge, { sheet = null }, title = "Merge another thread in", scroll = true) {
    T("Its messages join this thread. You can take it back later.", Modifier.padding(start = 14.dp, end = 14.dp, bottom = 8.dp), size = 13f, color = p.inkSoft)
    if (candidates.isEmpty()) T("Nothing similar found.", Modifier.padding(14.dp), size = 13f, color = p.inkFaint)
    candidates.forEach { t ->
      SheetRow(t.s("subject").ifBlank { "(no subject)" }, R.drawable.ic_mail, "${t.s("why")} · ${shortTime(t.long("lastMessageAt"))}") {
        sheet = null
        Api.run("Merged") { Api.m("threads:merge", "intoId" to route.id, "fromId" to t.s("id"), "remember" to remember) }
      }
    }
    com.echomail.android.ui.SettingRow("Keep future replies together", "New mail in either thread lands here.") { com.echomail.android.ui.Switch(remember, { remember = it }) }
  }

  val merges = live("threads:merges", "threadId" to route.id, enabled = sheet == ThreadSheet.Merged).objs
  Sheet(sheet == ThreadSheet.Merged, { sheet = null }, title = "Merged into this thread") {
    if (merges.isEmpty()) T("Nothing was merged here.", Modifier.padding(14.dp), size = 13f, color = p.inkFaint)
    merges.forEach { mg ->
      SheetRow(mg.s("subject").ifBlank { "(no subject)" }, R.drawable.ic_undo, "${mg.int("messages")} · take back") {
        sheet = null
        Api.run("Taken back out") { Api.m("threads:unmerge", "mergeId" to mg.s("id")) }
      }
    }
  }

  // The Screener's yes: let them in, filed where their mail belongs from now on.
  Sheet(sheet == ThreadSheet.LetIn, { sheet = null }, title = "Let them in as") {
    val sender = last?.o("from")?.let { it.str("name") ?: it.s("address") } ?: "this sender"
    T("Their mail skips the Screener from now on and lands here.", Modifier.padding(start = 14.dp, end = 14.dp, bottom = 8.dp), size = 13f, color = p.inkSoft)
    Kind.entries.forEach { k ->
      SheetRow(k.label, detail = if (k == Kind.of(meta.str("kind"))) "suggested" else null) {
        sheet = null
        Lessons.hit("screener")
        Actions.screen(route.id, true, k)
        echo("Let in as ${k.label}", sender)
        leave()
      }
    }
  }

  com.echomail.android.tools.ContactSheet(contactFor) { contactFor = null }
  com.echomail.android.settings.RuleEditor(rule) { rule = it }

  Sheet(sheet == ThreadSheet.Snooze, { sheet = null }, title = "Snooze until") {
    snoozeOptions().forEach { o ->
      SheetRow(o.label, detail = o.whenText) {
        sheet = null
        Actions.act(listOf(route.id), Act.Snooze, until = o.at, untilLabel = o.whenText)
        leave()
      }
    }
    SheetRow("Pick a date and time", R.drawable.ic_calendar, faint = true) {
      sheet = null
      com.echomail.android.ui.pickDateTime(ctx) { at, label -> Actions.act(listOf(route.id), Act.Snooze, until = at, untilLabel = label); leave() }
    }
  }

  KindSheet(sheet == ThreadSheet.Kind, onDismiss = { sheet = null }) { k, forSender ->
    sheet = null
    Actions.setKind(listOf(route.id), k, forSender)
  }
  LabelSheet(sheet == ThreadSheet.Labels, ids = listOf(route.id), onDismiss = { sheet = null })

  var newName by remember(route.id) { mutableStateOf("") }
  Sheet(sheet == ThreadSheet.Rename, { sheet = null }, title = "Rename for me") {
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      T("Only you see the new name. Replies keep the real subject.", size = 13f, color = p.inkSoft, lineHeight = 19f)
      Field(null, newName.ifEmpty { meta.s("subject") }, { newName = it }, placeholder = "Subject")
      Button("Rename", Modifier.fillMaxWidth()) {
        val s = newName.ifEmpty { meta.s("subject") }
        sheet = null
        Api.run("Renamed") { Api.m("threads:rename", "threadId" to route.id, "subject" to s) }
      }
    }
  }

  ConfirmSheet(
    sheet == ThreadSheet.Trash, "Delete this thread forever?", "It can’t be brought back.", "Delete forever",
    onConfirm = { sheet = null; Actions.act(listOf(route.id), Act.Delete); nav.pop() },
    onDismiss = { sheet = null },
  )

  val unsubMsg = messages.lastOrNull { it.has("unsubscribe") }
  ConfirmSheet(
    sheet == ThreadSheet.Unsubscribe,
    "Unsubscribe from ${last?.o("from")?.let { it.str("name") ?: it.s("address") } ?: "this sender"}?",
    "EchoMail asks the sender to stop. Mail already here stays.",
    "Unsubscribe",
    onConfirm = {
      sheet = null
      val mid = unsubMsg?.s("id") ?: return@ConfirmSheet
      Api.run {
        val r = Api.a("mailActions:unsubscribe", "messageId" to mid, "confirmed" to true).obj
        val err = Api.errorOf(r ?: JsonObject(emptyMap()))
        when {
          err != null -> echo("Couldn’t unsubscribe", err)
          r.str("how") == "open" -> r.str("url")?.let { openLink(ctx, Uri.parse(it)) }
          else -> echo("Unsubscribed", r.str("to"))
        }
      }
    },
    onDismiss = { sheet = null },
  )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Message(
  m: JsonObject,
  open: Boolean,
  showImages: Boolean,
  onToggle: () -> Unit,
  onAllowImages: (String) -> Unit,
  onShowOnce: () -> Unit,
  onMailto: (String) -> Unit,
  onRetry: () -> Unit,
  onMenu: () -> Unit,
  onSender: () -> Unit,
  onShown: () -> Unit,
) {
  val p = c
  val ctx = LocalContext.current
  val from = m.o("from")
  val name = from.str("name")?.takeIf { it.isNotBlank() } ?: from.s("address")
  val out = m.str("direction") == "out"
  val to = m.a("to").mapNotNull { (it as? JsonObject)?.let { o -> o.str("name") ?: o.s("address").substringBefore('@') } }
  Column(Modifier.fillMaxWidth().padding(top = 6.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
    Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
    Row(Modifier.fillMaxWidth().combinedPress(onToggle, onMenu), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
      Box(Modifier.press(scaleTo = 0.9f, onClick = onSender)) { Avatar(name) }
      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
          T(if (out) "You" else name, Modifier.weight(1f, fill = false), size = 15f, weight = W.Semi, lines = 1)
          m.str("sentBy")?.let { T("· $it", size = 12f, color = p.inkFaint, lines = 1) }
        }
        T(
          if (open) "${longTime(m.long("date"))} · to ${if (to.isEmpty()) "me" else to.joinToString(", ")}" else m.s("snippet"),
          size = if (open) 11f else 13f, mono = open, color = p.inkFaint, lines = 1,
        )
      }
      if (!open) T(shortTime(m.long("date")), size = 11.5f, mono = true, color = p.inkFaint)
    }
    if (open) {
      Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        m.o("delivery")?.let { d ->
          val status = d.s("status")
          val bad = status in setOf("bounced", "failed", "complained")
          Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            T("${status.replaceFirstChar { it.uppercase() }} · ${shortTime(d.long("at"))}${d.str("reason")?.let { " · $it" } ?: ""}", Modifier.weight(1f), size = 11.5f, mono = true, color = if (bad) p.ink else p.inkFaint)
            if (status == "failed") com.echomail.android.ui.Pill("Try again", height = 30.dp, onClick = onRetry)
          }
        }
        m.o("invite")?.let { Invite(m.s("id"), it) }
        val body = rememberBody(m)
        val html = body?.html
        val text = body?.text
        val id = m.s("id")
        // A thread drawn from the phone's copy can carry links that ran out; the live answer replaces those.
        val held = remember(id) { arrayOfNulls<Map<String, String>>(1) }
        val inline = remember(m) { com.echomail.android.data.EdgeUrl.keepOrRefresh(held[0], com.echomail.android.data.EdgeUrl.inlineOf(m)).also { held[0] = it } }
        val rendered = rememberRendered(html, p, inline)
        val hasRemote = rendered?.remote == true
        if (hasRemote && !showImages) {
          Row(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(p.raised).border(1.dp, p.line, RoundedCornerShape(14.dp)).padding(start = 14.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            Icon(R.drawable.ic_image, 16.dp, p.inkFaint)
            T("Images held back, so the sender can’t tell you opened it.", Modifier.weight(1f), size = 12.5f, color = p.inkSoft, lineHeight = 17f)
            T("Once", Modifier.press(onClick = onShowOnce).padding(8.dp), size = 12.5f, weight = W.Medium)
            T("Always", Modifier.press { onAllowImages(from.s("address")) }.padding(8.dp), size = 12.5f, weight = W.Medium)
          }
        }
        when {
          html != null && rendered == null -> MailBodySkeleton()
          html != null && rendered!!.simple -> SimpleHtmlBody(rendered.spanned!!, onMailto = onMailto)
          html != null -> {
            MailWebView(
              doc = rendered!!.doc!!,
              allowImages = showImages,
              dark = p.dark,
              messageId = id,
              onMailto = onMailto,
              heightGuessDp = rendered.heightGuessDp,
              onShown = onShown,
            )
          }
          text != null -> PlainTextBody(text, onMailto = onMailto)
          else -> MailBodySkeleton()
        }
        // Native bodies are on screen the frame after they're composed; a web page says so itself (MailWebView).
        if (html?.let { rendered?.simple } ?: (text != null)) LaunchedEffect(id) {
          androidx.compose.runtime.withFrameNanos { }
          onShown()
        }
        val atts = m.os("attachments").filter { !it.bool("inline") }
        if (atts.isNotEmpty()) {
          FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            atts.forEach { a -> AttachmentChip(a, onSave = { saveAttachment(ctx, a) }) { openAttachment(ctx, a) } }
          }
        }
        val reactions = m.os("reactions")
        if (reactions.isNotEmpty()) {
          Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            reactions.forEach { r -> T("${r.s("emoji")} ${r.o("from").let { it.str("name") ?: it.s("address") }}", Modifier.kc(RoundedCornerShape(13.dp), p).padding(horizontal = 10.dp, vertical = 4.dp), size = 12f) }
          }
        }
      }
    }
  }
}

@Composable
fun AttachmentChip(a: JsonObject, onSave: (() -> Unit)? = null, onClick: () -> Unit) {
  val p = c
  Row(
    Modifier.height(34.dp).clip(RoundedCornerShape(17.dp)).border(1.dp, p.line, RoundedCornerShape(17.dp)).combinedPress(onClick, onSave).padding(horizontal = 12.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    Icon(R.drawable.ic_attach, 14.dp, p.inkSoft)
    T(a.s("filename", "attachment"), size = 12f, mono = true, color = p.inkSoft, lines = 1)
    T(bytes(a.long("size")), size = 11f, mono = true, color = p.inkFaint)
  }
}

/** A short-lived link to an attachment: the one the payload carried, else a fresh one from files.signedUrls. */
suspend fun attachmentUrl(a: JsonObject, download: Boolean): String? {
  (if (download) a.str("downloadUrl") ?: a.str("url") else a.str("url") ?: a.str("downloadUrl"))?.let { return it }
  val r = Api.a("files:signedUrls", "attachmentIds" to listOf(a.s("id")), "download" to download).obj
  Api.errorOf(r ?: JsonObject(emptyMap()))?.let { throw com.echomail.android.data.ConvexException(it) }
  return r.o("urls").str(a.s("id"))
}

private val fileHttp get() = com.echomail.android.data.Http.client

/**
 * Opens an attachment in the app that handles its type: it's downloaded to the app's cache first (the links
 * expire in minutes, and viewers handle a local file better than a URL), then shared with that app.
 */
fun openAttachment(ctx: android.content.Context, a: JsonObject) {
  Api.run {
    echo("Opening ${a.s("filename", "the file")}…", ms = 20_000)
    val url = attachmentUrl(a, download = true) ?: throw com.echomail.android.data.ConvexException("This file isn’t stored yet. Try again in a moment.")
    val name = a.s("filename", "attachment").replace(Regex("[/\\\\:*?\"<>|]"), "_")
    val dir = java.io.File(ctx.cacheDir, "attachments/${a.s("id")}").apply { mkdirs() }
    val file = java.io.File(dir, name)
    kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
      if (!file.exists() || file.length() == 0L) {
        fileHttp.newCall(okhttp3.Request.Builder().url(url).build()).execute().use { r ->
          if (!r.isSuccessful) throw com.echomail.android.data.ConvexException("The download failed (${r.code}).")
          file.outputStream().use { out -> r.body!!.byteStream().copyTo(out) }
        }
      }
    }
    com.echomail.android.ui.Echo.clear()
    val type = a.str("contentType") ?: android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"
    val uri = androidx.core.content.FileProvider.getUriForFile(ctx, "${ctx.packageName}.files", file)
    val view = Intent(Intent.ACTION_VIEW).setDataAndType(uri, type).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
    runCatching { ctx.startActivity(Intent.createChooser(view, name).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
      .onFailure { echo("No app here opens this kind of file", name) }
  }
}

/** Saves an attachment to the phone's Downloads folder with the system download manager (it shows progress). */
fun saveAttachment(ctx: android.content.Context, a: JsonObject) {
  Api.run {
    val url = attachmentUrl(a, download = true) ?: throw com.echomail.android.data.ConvexException("This file isn’t stored yet. Try again in a moment.")
    val name = a.s("filename", "attachment").replace(Regex("[/\\\\:*?\"<>|]"), "_")
    val req = android.app.DownloadManager.Request(Uri.parse(url))
      .setTitle(name)
      .setNotificationVisibility(android.app.DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
      .setDestinationInExternalPublicDir(android.os.Environment.DIRECTORY_DOWNLOADS, name)
    (ctx.getSystemService(android.content.Context.DOWNLOAD_SERVICE) as android.app.DownloadManager).enqueue(req)
    haptic(Haptic.Confirm)
    echo("Saving to Downloads", name)
  }
}

@Composable
private fun Invite(messageId: String, inv: JsonObject) {
  val p = c
  if (inv.s("method") == "CANCEL") {
    T("Cancelled: ${inv.s("summary")}", size = 13f, color = p.inkSoft)
    return
  }
  Column(Modifier.fillMaxWidth().kc(RoundedCornerShape(18.dp), p).padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
      Icon(R.drawable.ic_calendar, 16.dp, p.inkSoft)
      T(inv.s("summary"), Modifier.weight(1f), size = 15f, weight = W.Semi)
    }
    val start = inv.long("start")
    if (start > 0) T(longTime(start) + (inv.str("location")?.let { " · $it" } ?: ""), size = 11.5f, mono = true, color = p.inkFaint)
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
      listOf("ACCEPTED" to "Yes", "TENTATIVE" to "Maybe", "DECLINED" to "No").forEach { (ans, label) ->
        Button(label, Modifier.weight(1f), kind = if (ans == "ACCEPTED") Btn.Primary else Btn.Secondary, height = 40.dp) {
          Api.run {
            val r = Api.a("mailActions:respondInvite", "messageId" to messageId, "answer" to ans, "confirmed" to true)
            val err = Api.errorOf(r)
            haptic(if (err == null) Haptic.Confirm else Haptic.Reject)
            echo(if (err == null) "Replied: $label" else "Couldn’t reply", err ?: inv.str("organizer"))
          }
        }
      }
    }
  }
}

