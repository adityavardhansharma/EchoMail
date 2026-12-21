package com.echomail.android.screens

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyItemScope
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.layout.LazyLayoutCacheWindow
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.echomail.android.R
import com.echomail.android.data.Act
import com.echomail.android.data.Actions
import com.echomail.android.data.Api
import com.echomail.android.data.Box as Place
import com.echomail.android.data.Kind
import com.echomail.android.data.Lessons
import com.echomail.android.data.num
import com.echomail.android.data.SyncRow
import com.echomail.android.data.ThreadPrefetcher
import com.echomail.android.data.ThreadStore
import com.echomail.android.data.bool
import com.echomail.android.data.live
import com.echomail.android.data.long
import com.echomail.android.data.o
import com.echomail.android.data.obj
import com.echomail.android.data.objs
import com.echomail.android.data.os
import com.echomail.android.data.s
import com.echomail.android.data.snoozeOptions
import com.echomail.android.data.str
import com.echomail.android.ui.BareField
import com.echomail.android.ui.Btn
import com.echomail.android.ui.Button
import com.echomail.android.ui.Caption
import com.echomail.android.ui.Chip
import com.echomail.android.ui.ConfirmSheet
import com.echomail.android.ui.DockClearance
import com.echomail.android.ui.DockItem
import com.echomail.android.ui.DockSpec
import com.echomail.android.ui.Empty
import com.echomail.android.ui.Haptic
import com.echomail.android.ui.Icon
import com.echomail.android.ui.LocalNav
import com.echomail.android.ui.LocalShell
import com.echomail.android.ui.Note
import com.echomail.android.ui.ProvideDock
import com.echomail.android.ui.RoundButton
import com.echomail.android.ui.Route
import com.echomail.android.ui.Segments
import com.echomail.android.ui.Sheet
import com.echomail.android.ui.SheetRow
import com.echomail.android.ui.T
import com.echomail.android.ui.W
import com.echomail.android.ui.c
import com.echomail.android.ui.echo
import com.echomail.android.ui.haptic
import com.echomail.android.ui.kc
import com.echomail.android.ui.plural
import com.echomail.android.ui.press
import com.echomail.android.ui.combinedPress
import com.echomail.android.ui.shortTime
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filter

private enum class MainSheet { Picker, Menu, Snooze, CatchUp, BulkMore, Kind, Labels, EmptyBox }

/** Isolated back handlers so reading `isTopPage()` never recomposes the full MainScreen on push/pop. */
@Composable
private fun MainBackHandlers(sel: MutableList<String>, place: Place) {
  val top = com.echomail.android.ui.isTopPage()
  BackHandler(top && sel.isNotEmpty()) { sel.clear() }
  BackHandler(top && Places.search && sel.isEmpty()) { Places.search = false }
  BackHandler(top && !Places.search && sel.isEmpty() && (place != Place.Inbox || Places.senderInbox != null || Places.label != null || Places.addressId != null)) {
    Places.go(Place.Inbox)
    Places.addressId = null
    Places.addressLabel = null
  }
}

/** Isolated dock provider so reading `nav.entries.size` never recomposes MainScreen's LazyColumn on push/pop. */
@Composable
private fun MainDock(sel: MutableList<String>, onSnooze: () -> Unit, onBulkMore: () -> Unit, compose: () -> Unit) {
  ProvideDock(
    when {
      sel.isNotEmpty() -> DockSpec(
        key = "bulk",
        items = listOf(
          DockItem(R.drawable.ic_check, "Done") { Lessons.hit("bulk"); Actions.act(sel.toList(), Act.Done); sel.clear() },
          DockItem(R.drawable.ic_later, "Reply later") { Actions.act(sel.toList(), Act.Later); sel.clear() },
          DockItem(R.drawable.ic_snooze, "Snooze", onClick = onSnooze),
          DockItem(R.drawable.ic_more, "More", onClick = onBulkMore),
        ),
        circle = R.drawable.ic_close,
        onCircle = { sel.clear() },
      )
      else -> placesDock(compose)
    },
  )
}

/** The places dock: Inbox, two slots, Places. The circle writes. */
@Composable
fun placesDock(compose: () -> Unit): DockSpec {
  val nav = LocalNav.current
  val shell = LocalShell.current
  val slots = DockSlots.slots
  val atMain = nav.entries.size == 1
  val version by ThreadStore.version.collectAsState()
  val laterDot = remember(version) { ThreadStore.hasUnread(Place.Later) }
  return DockSpec(
    key = "places",
    items = listOf(
      DockItem(R.drawable.ic_inbox, "Inbox", active = atMain && Places.place == Place.Inbox && !Places.search && !shell.panel) { openSlot(Slot("place:inbox"), nav, shell) },
    ) + slots.map { s ->
      val active = !shell.panel && when {
        s.place != null -> atMain && Places.place == s.place && !Places.search
        s.isSearch -> atMain && Places.search
        else -> (nav.top.route as? Route.Tool)?.tool == s.tool?.key
      }
      DockItem(s.icon, s.label, active = active, dot = s.place == Place.Later && laterDot) {
        if (s.isSearch && Places.search && atMain) Places.search = false else openSlot(s, nav, shell)
      }
    } + DockItem(if (shell.panel) R.drawable.ic_close else R.drawable.ic_grid, "Places", active = shell.panel) { shell.panel = !shell.panel; if (shell.panel) Lessons.hit("places") },
    circle = R.drawable.ic_compose,
    onCircle = { shell.panel = false; compose() },
  )
}

@OptIn(ExperimentalFoundationApi::class, ExperimentalLayoutApi::class)
@Composable
fun MainScreen(route: Route.Main) {
  val p = c
  val nav = LocalNav.current
  val shell = LocalShell.current
  val version by ThreadStore.version.collectAsState()
  val ready by ThreadStore.ready.collectAsState()
  // Tells Android when the app is really usable, which is what it compiles ahead for next time.
  androidx.activity.compose.ReportDrawnWhen { ready }
  val place = Places.place
  val settings = live("settings:get")?.obj
  val viewMode = settings.str("viewMode") ?: "classic"
  val bundlesOn = settings.bool("bundles", true)
  val addresses = live("domains:addresses").objs
  val senderInboxes = live("senderInboxes:list").objs
  val splits = live("splits:list").objs

  val sel = remember { mutableStateListOf<String>() }
  var sheet by remember { mutableStateOf<MainSheet?>(null) }
  var pending by remember { mutableStateOf<List<String>>(emptyList()) }
  var tab by remember { mutableStateOf<String?>(null) }
  val expanded = remember { mutableStateListOf<String>() }
  // Rows half a screen ahead are composed between frames instead of on the frame that scrolls them in.
  val listState = rememberLazyListState(cacheWindow = remember { LazyLayoutCacheWindow(aheadFraction = 0.5f, behindFraction = 0.25f) })

  // Rows slide only right after the user's own edit (a swipe, Done, opening a bundle). Changes that arrive from
  // sync while scrolling must not animate: rows gliding to new places mid-scroll read as the list moving against
  // the finger, with bare background where they were.
  val edits by ThreadStore.edits.collectAsState()
  var moving by remember { mutableStateOf(false) }
  val firstRun = remember { booleanArrayOf(true) }
  LaunchedEffect(edits, expanded.size) {
    if (firstRun[0]) { firstRun[0] = false; return@LaunchedEffect }
    moving = true
    delay(900)
    moving = false
  }

  LaunchedEffect(place, Places.addressId, Places.senderInbox, Places.label) {
    sel.clear()
    tab = null
    listState.scrollToItem(0)
  }

  val senderRows = Places.senderInbox?.let { (id, _) -> live("senderInboxes:threads", "id" to id).objs.map(SyncRow::of) }
  val rows: List<SyncRow> = remember(version, place, Places.addressId, Places.label, senderRows) {
    senderRows ?: ThreadStore.select(place, Places.addressId, Places.label)
  }

  // Tabs and Streams split the inbox by category; Split adds the user's own split searches.
  val tabs: List<Pair<String, String>> = if (place == Place.Inbox && senderRows == null) when (viewMode) {
    "tabs", "streams" -> listOf("all" to "All") + Kind.entries.map { it.key to it.label }
    "split" -> listOf("all" to "All") + splits.map { "split:" + it.s("id") to it.s("name") }
    else -> emptyList()
  } else emptyList()
  val splitQuery = tab?.takeIf { it.startsWith("split:") }?.let { id -> splits.firstOrNull { "split:" + it.s("id") == id }?.s("query") }
  val splitRows = splitQuery?.let { q -> rememberSearch(q) }
  // The rows are the same list object until one of them changes, so all that hangs off them is worked out once per
  // real change, not on every sync answer and every recomposition.
  val shown = remember(splitRows, rows, tab, viewMode) {
    when {
      splitRows != null -> splitRows
      tab != null && tab != "all" && viewMode == "tabs" -> rows.filter { it.kind.key == tab }
      else -> rows
    }
  }

  val title = Places.senderInbox?.second ?: Places.label ?: if (place == Place.Inbox) (Places.addressLabel ?: "Inbox") else place.label
  val unread = remember(shown) { shown.count { it.unread } }
  val streams = remember(shown, viewMode) { if (viewMode == "streams") shown.groupBy { it.kind } else emptyMap() }
  val subtitle = when (place) {
    Place.Inbox -> "$unread unread · ${if (Places.addressId == null) "All inboxes" else "one inbox"}"
    Place.Snoozed -> plural(shown.size, "thread") + " · back when it’s time"
    Place.Screener -> plural(shown.size, "new sender") + " waiting"
    Place.Drafts -> "kept as you type"
    else -> "$unread unread · ${plural(shown.size, "thread")}"
  }

  fun compose() = nav.push(Route.Compose())
  fun open(r: SyncRow) {
    if (Places.search) Places.search = false
    nav.push(Route.Thread(r.id))
  }
  fun toggle(r: SyncRow) {
    if (sel.isEmpty()) Lessons.hit("select")
    if (r.id in sel) sel.remove(r.id) else sel.add(r.id)
  }
  fun onAct(r: SyncRow, a: Act) {
    when (a) { Act.Done -> "done"; Act.Pin -> "pin"; Act.Later -> "later"; Act.Snooze -> "snooze"; else -> null }?.let { Lessons.hit(it) }
    if (place == Place.Screener) Lessons.hit("screener")
    when {
      a == Act.Snooze -> { pending = listOf(r.id); sheet = MainSheet.Snooze }
      a == Act.Delete -> { pending = listOf(r.id); sheet = MainSheet.EmptyBox }
      place == Place.Screener && a == Act.Inbox -> Actions.screen(r.id, true)
      place == Place.Screener && a == Act.Spam -> Actions.screen(r.id, false)
      else -> Actions.act(listOf(r.id), a)
    }
  }
  fun focus() {
    val first = shown.firstOrNull { it.unread } ?: shown.firstOrNull()
    if (first == null) echo("Nothing here to focus on") else { Lessons.hit("focus"); nav.push(Route.Thread(first.id, focus = place)) }
  }

  MainBackHandlers(sel = sel, place = place)
  MainDock(sel = sel, onSnooze = { pending = sel.toList(); sheet = MainSheet.Snooze }, onBulkMore = { sheet = MainSheet.BulkMore }, compose = ::compose)

  Column(Modifier.fillMaxSize().statusBarsPadding()) {
    AnimatedContent(
      targetState = when { sel.isNotEmpty() -> 1; Places.search -> 2; else -> 0 },
      transitionSpec = { fadeIn(tween(180)).togetherWith(fadeOut(tween(120))) },
      label = "header",
    ) { mode ->
      when (mode) {
        1 -> Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 18.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
          RoundButton(R.drawable.ic_close) { sel.clear() }
          T("${sel.size} selected", Modifier.weight(1f), size = 24f, weight = W.Semi)
          T(if (sel.size == shown.size) "None" else "All", Modifier.press { if (sel.size == shown.size) sel.clear() else { sel.clear(); sel.addAll(shown.map { it.id }) } }.padding(8.dp), size = 14f, weight = W.Medium, color = p.inkSoft)
        }
        2 -> SearchHeader()
        else -> Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 16.dp, top = 8.dp, bottom = 10.dp), verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
          Column(Modifier.weight(1f).press(scaleTo = 0.98f) { haptic(Haptic.Select); Lessons.hit("picker"); sheet = MainSheet.Picker }, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
              T(title, Modifier.weight(1f, fill = false), size = 30f, weight = W.Semi, lineHeight = 36f, lines = 1)
              Icon(R.drawable.ic_down, 18.dp, p.inkFaint, Modifier.padding(top = 4.dp))
            }
            T(subtitle, size = 11.5f, mono = true, color = p.inkFaint, lines = 1)
          }
          Row(Modifier.height(44.dp).kc(RoundedCornerShape(22.dp), p).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            HeaderButton(R.drawable.ic_focus) { focus() }
            HeaderButton(R.drawable.ic_stack) { sheet = MainSheet.CatchUp }
            HeaderButton(R.drawable.ic_more) { sheet = MainSheet.Menu }
          }
        }
      }
    }

    if (Places.search) {
      SearchBody(onOpen = ::open)
      return@Column
    }

    if (tabs.isNotEmpty() && sel.isEmpty()) {
      Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, bottom = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        tabs.forEach { (k, label) ->
          val on = (tab ?: "all") == k
          Chip(label, on = on) { haptic(Haptic.Select); tab = k }
        }
      }
    }

    if (place == Place.Drafts) {
      DraftsList()
      return@Column
    }

    // Setup: an account with no domain yet can't receive anything, so the inbox says what to do first.
    val domains = live("domains:list")
    if (place == Place.Inbox && domains != null && domains.objs.isEmpty() && shown.isEmpty()) {
      Empty(
        "Add your domain",
        "EchoMail receives and sends mail on a domain you own, through your Resend account. Add it, put a few records at your DNS host, and mail starts arriving here.",
        action = { Button("Add a domain", icon = R.drawable.ic_globe) { nav.push(Route.Tool("domains")) } },
      )
      return@Column
    }
    val pendingDomain = domains.objs.firstOrNull { !it.bool("canReceive") }
    val empty = shown.isEmpty() && (ready || senderRows != null)
    if (empty) {
      val (t, x) = emptyCopy(place)
      Empty(t, x)
      return@Column
    }

    val useBundles = place == Place.Inbox && viewMode == "classic" && bundlesOn && senderRows == null && Places.label == null
    val bundledEntries = remember(useBundles, shown, expanded.toList()) {
      if (useBundles) buildBundledEntries(shown, expanded.toSet()) else emptyList()
    }
    val selSet = remember(sel.toList()) { if (sel.isEmpty()) emptySet() else sel.toHashSet() }
    val latestShown = androidx.compose.runtime.rememberUpdatedState(shown)
    val latestBundled = androidx.compose.runtime.rememberUpdatedState(bundledEntries)

    LaunchedEffect(listState, shown.size) {
      snapshotFlow { listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0 }
        .distinctUntilChanged()
        .filter { it >= shown.size - 15 }
        .collect { if (senderRows == null && splitRows == null) ThreadStore.loadOlder() }
    }

    // Prefetch all visible rows (including bundled newsletters) + 5 lookahead rows once scrolling settles.
    // Only while this list is the page in front: it stays composed under an open thread, and every sync change
    // to the list would otherwise queue prefetches that compete with the thread being read.
    val navForPrefetch = com.echomail.android.ui.LocalNav.current
    val entryForPrefetch = com.echomail.android.ui.LocalEntry.current
    LaunchedEffect(listState, useBundles) {
      snapshotFlow {
        if (navForPrefetch.top.id != entryForPrefetch) return@snapshotFlow emptyList<String>()
        if (listState.isScrollInProgress) return@snapshotFlow emptyList<String>()
        val visible = listState.layoutInfo.visibleItemsInfo
        if (visible.isEmpty()) return@snapshotFlow emptyList<String>()
        val firstIdx = visible.first().index
        val lastIdx = visible.last().index + 5
        if (useBundles) {
          val entries = latestBundled.value
          val out = ArrayList<String>(16)
          val start = firstIdx.coerceAtLeast(0)
          val end = lastIdx.coerceAtMost(entries.lastIndex)
          for (i in start..end) {
            when (val e = entries[i]) {
              is BundledEntry.Single -> out.add(e.row.id)
              is BundledEntry.Group -> e.members.firstOrNull()?.let { out.add(it.id) }
            }
          }
          out
        } else {
          val rowsNow = latestShown.value
          val start = firstIdx.coerceAtLeast(0)
          val end = lastIdx.coerceAtMost(rowsNow.lastIndex)
          if (start <= end) (start..end).map { rowsNow[it].id } else emptyList()
        }
      }
        .distinctUntilChanged()
        .collect { targets ->
          if (targets.isNotEmpty()) {
            delay(120)
            if (!listState.isScrollInProgress) ThreadPrefetcher.prefetchMany(targets)
          }
        }
    }

    LazyColumn(state = listState, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = DockClearance)) {
      if (place == Place.Screener) item("note", contentType = "note") { Note("First-time senders wait here. Swipe right to let them in, left to screen them out.") }
      if (place == Place.Inbox) item("quota", contentType = "note") { QuotaNote() }
      if (place == Place.Inbox && pendingDomain != null) item("setup", contentType = "note") {
        Note("Finish setting up ${pendingDomain.s("name")}: some DNS records aren’t verified yet, so mail may not arrive.", "Open") { nav.push(Route.Tool("domains")) }
      }
      if (place == Place.Inbox && viewMode == "streams" && tab == null && splitRows == null) {
        Kind.entries.forEach { k ->
          val group = streams[k].orEmpty()
          if (group.isNotEmpty()) {
            item("h-${k.key}", contentType = "caption") { Caption("${k.label} · ${group.count { it.unread }} unread") }
            rowItems(group, place, selSet, ::open, ::toggle, ::onAct, moving)
          }
        }
      } else if (useBundles) {
        bundledItems(bundledEntries, expanded, place, selSet, ::open, ::toggle, ::onAct, moving)
      } else {
        rowItems(shown, place, selSet, ::open, ::toggle, ::onAct, moving)
      }
      if (ThreadStore.canLoadOlder && senderRows == null) item("more", contentType = "spinner") {
        Box(Modifier.fillMaxWidth().height(56.dp), contentAlignment = Alignment.Center) { com.echomail.android.ui.Spinner() }
      }
    }
  }

  // ---- sheets ----
  Sheet(sheet == MainSheet.Picker, { sheet = null }, scroll = true) {
    T("Inboxes", Modifier.padding(start = 14.dp, bottom = 6.dp), size = 11.5f, mono = true, color = p.inkFaint)
    SheetRow("All inboxes", R.drawable.ic_inbox, "${ThreadStore.unread(Place.Inbox)}", selected = place == Place.Inbox && Places.addressId == null && Places.senderInbox == null && Places.label == null) {
      Places.go(Place.Inbox); Places.addressId = null; Places.addressLabel = null; sheet = null
    }
    addresses.forEach { a ->
      SheetRow(a.s("address"), R.drawable.ic_mail, "${ThreadStore.unread(Place.Inbox, a.s("id"))}", selected = Places.addressId == a.s("id")) {
        Places.go(Place.Inbox); Places.addressId = a.s("id"); Places.addressLabel = a.s("address").substringBefore('@'); sheet = null
      }
    }
    if (senderInboxes.isNotEmpty()) {
      T("Senders", Modifier.padding(start = 14.dp, top = 10.dp, bottom = 6.dp), size = 11.5f, mono = true, color = p.inkFaint)
      senderInboxes.forEach { s ->
        Row(Modifier.fillMaxWidth()) {
          SheetRow(s.s("name"), R.drawable.ic_user, s.long("unread").takeIf { it > 0 }?.toString(), selected = Places.senderInbox?.first == s.s("id")) {
            Places.go(Place.Inbox); Places.senderInbox = s.s("id") to s.s("name"); sheet = null
          }
        }
      }
    }
    SheetRow("Manage sender inboxes", R.drawable.ic_settings, faint = true) { sheet = null; nav.push(Route.Tool("senders")) }
    val labels = remember(version) { ThreadStore.labels() }
    if (labels.isNotEmpty()) {
      T("Labels", Modifier.padding(start = 14.dp, top = 10.dp, bottom = 6.dp), size = 11.5f, mono = true, color = p.inkFaint)
      labels.forEach { l ->
        SheetRow(l, R.drawable.ic_tag, selected = Places.label == l) { Places.go(Place.Inbox); Places.label = l; sheet = null }
      }
    }
    T("View", Modifier.padding(start = 14.dp, top = 10.dp, bottom = 6.dp), size = 11.5f, mono = true, color = p.inkFaint)
    Segments(
      listOf("classic" to "Classic", "tabs" to "Tabs", "streams" to "Streams", "split" to "Split"),
      viewMode,
      { v -> Api.run { Api.m("settings:update", "viewMode" to v) } },
      Modifier.padding(horizontal = 8.dp),
    )
  }

  Sheet(sheet == MainSheet.Menu, { sheet = null }) {
    SheetRow("Select", R.drawable.ic_check) { sheet = null; shown.firstOrNull()?.let { sel.add(it.id) } }
    SheetRow("Mark all read", R.drawable.ic_mail) {
      sheet = null
      val ids = shown.filter { it.unread }.map { it.id }
      if (ids.isNotEmpty()) Actions.act(ids, Act.Read)
    }
    SheetRow("Focus mode", R.drawable.ic_focus) { sheet = null; focus() }
    SheetRow("Catch up", R.drawable.ic_stack) { sheet = MainSheet.CatchUp }
    if (place == Place.Trash || place == Place.Spam) SheetRow(if (place == Place.Trash) "Empty trash" else "Delete all spam", R.drawable.ic_trash) {
      pending = shown.map { it.id }; sheet = MainSheet.EmptyBox
    }
    SheetRow("Search", R.drawable.ic_search) { sheet = null; Places.search = true }
  }

  Sheet(sheet == MainSheet.Snooze, { sheet = null; pending = emptyList() }, title = "Snooze until") {
    snoozeOptions().forEach { o ->
      SheetRow(o.label, detail = o.whenText) {
        val ids = pending
        sheet = null; pending = emptyList(); sel.clear()
        Actions.act(ids, Act.Snooze, until = o.at, untilLabel = o.whenText)
      }
    }
    val ctx = androidx.compose.ui.platform.LocalContext.current
    SheetRow("Pick a date and time", R.drawable.ic_calendar, faint = true) {
      val ids = pending
      sheet = null; pending = emptyList(); sel.clear()
      com.echomail.android.ui.pickDateTime(ctx) { at, label -> Actions.act(ids, Act.Snooze, until = at, untilLabel = label) }
    }
  }

  Sheet(sheet == MainSheet.CatchUp, { sheet = null }) {
    Column(Modifier.padding(start = 14.dp, end = 14.dp, bottom = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
      T("Catch up on", size = 17f, weight = W.Semi)
      T("One email at a time. Right: done. Left: later, it stays unread. Up: snooze. Down: set aside. Tap to open.", size = 13f, color = p.inkSoft, lineHeight = 19f)
    }
    val inbox = remember(version) { ThreadStore.select(Place.Inbox) }
    listOf(
      Triple("unread", "Unread", R.drawable.ic_inbox) to inbox.count { it.unread },
      Triple("all", "Everything in Inbox", R.drawable.ic_stack) to inbox.size,
      Triple("people", "People", R.drawable.ic_user) to inbox.count { it.kind == Kind.Person },
      Triple("news", "Newsletters and updates", R.drawable.ic_broadcast) to inbox.count { it.kind != Kind.Person },
      Triple("later", "Reply later", R.drawable.ic_later) to ThreadStore.select(Place.Later).size,
    ).forEach { (t, n) ->
      SheetRow(t.second, t.third, "$n", faint = n == 0) {
        if (n == 0) echo("Nothing to catch up on there") else { sheet = null; nav.push(Route.CatchUp(t.first)) }
      }
    }
  }

  Sheet(sheet == MainSheet.BulkMore, { sheet = null }) {
    val ids = sel.toList()
    val rowsSel = ids.mapNotNull { ThreadStore[it] }
    fun run(a: Act) { sheet = null; Actions.act(ids, a); sel.clear() }
    if (rowsSel.any { !it.starred }) SheetRow("Pin", R.drawable.ic_pin) { run(Act.Pin) } else SheetRow("Unpin", R.drawable.ic_pin) { run(Act.Unpin) }
    if (rowsSel.any { it.unread }) SheetRow("Mark read", R.drawable.ic_mail) { run(Act.Read) } else SheetRow("Mark unread", R.drawable.ic_unread) { run(Act.Unread) }
    SheetRow("Set aside", R.drawable.ic_aside) { run(Act.Aside) }
    SheetRow("Move to inbox", R.drawable.ic_inbox) { run(Act.Inbox) }
    SheetRow("Move to category", R.drawable.ic_stack) { sheet = MainSheet.Kind }
    SheetRow("Labels", R.drawable.ic_tag) { sheet = MainSheet.Labels }
    SheetRow("Spam", R.drawable.ic_spam) { run(Act.Spam) }
    SheetRow("Trash", R.drawable.ic_trash) { run(Act.Trash) }
  }

  KindSheet(sheet == MainSheet.Kind, onDismiss = { sheet = null }) { k, forSender ->
    sheet = null
    Actions.setKind(sel.toList(), k, forSender)
    sel.clear()
  }

  LabelSheet(sheet == MainSheet.Labels, ids = sel.toList(), onDismiss = { sheet = null; sel.clear() })

  ConfirmSheet(
    visible = sheet == MainSheet.EmptyBox,
    title = if (pending.size == 1) "Delete this thread forever?" else "Delete ${pending.size} threads forever?",
    text = "They can’t be brought back.",
    confirm = "Delete forever",
    onConfirm = { val ids = pending; sheet = null; pending = emptyList(); Actions.act(ids, Act.Delete) },
    onDismiss = { sheet = null; pending = emptyList() },
  )

  EditDockSheet()
  FirstRunLessons(settings.num("phoneLessonsAt")?.toLong(), settings != null)
  AskForNotifications()
}

/**
 * Resend's limits stay out of sight until usage passes the line set in Settings › Usage and limits; then the
 * inbox says how much is left (or that Resend stopped), once a day until dismissed.
 */
@Composable
private fun QuotaNote() {
  val st = live("usage:status").obj ?: return
  val key = "quotaDismissed-${st.s("day")}-${st.s("kind")}"
  var gone by remember(key) { mutableStateOf(com.echomail.android.data.Prefs.flag(key)) }
  if (gone) return
  val text = if (st.bool("stopped")) "Resend stopped ${if (st.s("kind") == "daily") "today’s" else "this month’s"} mail. ${if (st.s("kind") == "daily") "It starts again at midnight UTC." else "Upgrade in Resend or wait for the next cycle."}"
  else "${st.long("left")} emails left ${if (st.s("kind") == "daily") "today" else "this month"} on your Resend plan (${st.long("pct")}% used)."
  Note(text, "OK") { com.echomail.android.data.Prefs.putFlag(key, true); gone = true }
}

/** Android 13+: ask once for notifications, after the first look at the inbox. */
@Composable
private fun AskForNotifications() {
  if (android.os.Build.VERSION.SDK_INT < 33) return
  val ctx = androidx.compose.ui.platform.LocalContext.current
  val ask = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestPermission()) { ok ->
    com.echomail.android.data.Notifier.setEnabled(ctx, ok)
  }
  LaunchedEffect(Unit) {
    if (com.echomail.android.data.Prefs.flag("askedNotify") || com.echomail.android.data.Notifier.allowed(ctx)) return@LaunchedEffect
    delay(4_000)
    com.echomail.android.data.Prefs.putFlag("askedNotify", true)
    ask.launch(android.Manifest.permission.POST_NOTIFICATIONS)
  }
}

@Composable
private fun HeaderButton(icon: Int, onClick: () -> Unit) {
  Box(Modifier.size(40.dp).clip(CircleShape).press(scaleTo = 0.88f) { haptic(Haptic.Select); onClick() }, contentAlignment = Alignment.Center) {
    Icon(icon, 20.dp)
  }
}

/** A row's add, remove and move animation: on only while [moving], otherwise rows jump straight to their place. */
private fun LazyItemScope.rowMotion(moving: Boolean): Modifier =
  if (moving) Modifier.animateItem(fadeInSpec = tween(220), placementSpec = tween(260, easing = com.echomail.android.ui.Emphasized), fadeOutSpec = tween(160))
  else Modifier.animateItem(fadeInSpec = null, placementSpec = null, fadeOutSpec = null)

private fun LazyListScope.rowItems(
  rows: List<SyncRow>,
  place: Place,
  sel: Set<String>,
  open: (SyncRow) -> Unit,
  toggle: (SyncRow) -> Unit,
  onAct: (SyncRow, Act) -> Unit,
  moving: Boolean,
) {
  items(rows, key = { it.id }, contentType = { "row" }) { r ->
    Box(rowMotion(moving)) {
      MailRow(r, place, selMode = sel.isNotEmpty(), selected = r.id in sel, onOpen = { open(r) }, onSelect = { toggle(r) }, onAct = { onAct(r, it) })
    }
  }
}

private sealed interface BundledEntry {
  val key: String
  data class Single(val row: SyncRow, val indented: Boolean = false) : BundledEntry {
    override val key: String get() = row.id
  }
  data class Group(val groupKey: String, val members: List<SyncRow>, val open: Boolean) : BundledEntry {
    override val key: String get() = "bundle-$groupKey"
  }
}

private fun buildBundledEntries(rows: List<SyncRow>, expanded: Set<String>): List<BundledEntry> {
  val groups = rows.filter { it.kind != Kind.Person }.groupBy { it.primaryAddress }.filterValues { it.size >= 2 }
  if (groups.isEmpty()) return rows.map { BundledEntry.Single(it) }
  val firstOf = groups.mapValues { it.value.first().id }
  val inGroup = HashMap<String, String>(rows.size)
  for ((g, list) in groups) for (r in list) inGroup[r.id] = g
  val out = ArrayList<BundledEntry>(rows.size)
  for (r in rows) {
    val g = inGroup[r.id]
    if (g == null) {
      out.add(BundledEntry.Single(r))
    } else if (firstOf[g] == r.id) {
      val members = groups.getValue(g)
      val open = g in expanded
      out.add(BundledEntry.Group(g, members, open))
      if (open) {
        for (m in members) out.add(BundledEntry.Single(m, indented = true))
      }
    }
  }
  return out
}

/**
 * Bundles: two or more threads from the same newsletter or service share one row. People are never bundled.
 * Tap opens the bundle in place; swiping right clears the whole bundle.
 */
private fun LazyListScope.bundledItems(
  entries: List<BundledEntry>,
  expanded: MutableList<String>,
  place: Place,
  sel: Set<String>,
  open: (SyncRow) -> Unit,
  toggle: (SyncRow) -> Unit,
  onAct: (SyncRow, Act) -> Unit,
  moving: Boolean,
) {
  items(
    items = entries,
    key = { it.key },
    contentType = { when (it) { is BundledEntry.Group -> "bundle"; is BundledEntry.Single -> if (it.indented) "indented" else "row" } },
  ) { entry ->
    when (entry) {
      is BundledEntry.Single -> Box(if (entry.indented) rowMotion(moving).padding(start = 18.dp) else rowMotion(moving)) {
        MailRow(entry.row, place, sel.isNotEmpty(), entry.row.id in sel, { open(entry.row) }, { toggle(entry.row) }, { onAct(entry.row, it) })
      }
      is BundledEntry.Group -> Box(rowMotion(moving)) {
        BundleRow(
          entry.members,
          open = entry.open,
          onToggle = { if (entry.groupKey in expanded) expanded.remove(entry.groupKey) else expanded.add(entry.groupKey) },
          onDoneAll = { Actions.act(entry.members.map { it.id }, Act.Done) },
        )
      }
    }
  }
}

@Composable
private fun BundleRow(members: List<SyncRow>, open: Boolean, onToggle: () -> Unit, onDoneAll: () -> Unit) {
  val p = c
  val first = members.first()
  val unread = members.count { it.unread }
  // A bundle row swipes like a row: right clears all of it.
  MailRow(
    row = first.copy(
      subject = "${members.size} from ${first.participants.firstOrNull()?.short ?: "this sender"}",
      snippet = first.subject,
      messageCount = 1,
      unread = unread > 0,
    ),
    box = Place.Archive,
    selMode = false,
    selected = open,
    onOpen = { haptic(Haptic.Select); onToggle() },
    onSelect = { onToggle() },
    onAct = { a -> if (a == Act.Inbox || a == Act.Done) onDoneAll() else onDoneAll() },
    sub = if (open) "close" else shortTime(first.lastMessageAt),
  )
}

private fun emptyCopy(place: Place): Pair<String, String> = when (place) {
  Place.Inbox -> "Inbox zero" to "Everything’s handled. New mail lands here."
  Place.Later -> "Nothing waiting on you" to "Swipe left on a thread to answer it later. Replying clears it."
  Place.Aside -> "Nothing set aside" to "Swipe left on a thread here to keep it out of the way without losing it."
  Place.Snoozed -> "Nothing snoozed" to "Swipe far left to bring a thread back at a better time."
  Place.Screener -> "No one waiting" to "First-time senders wait here until you let them in."
  Place.Pinned -> "Nothing pinned" to "Swipe far right to keep a thread at hand."
  Place.Sent -> "Nothing sent yet" to "What you send shows up here."
  Place.Archive -> "Nothing done yet" to "Swipe right on a thread to mark it done."
  Place.Spam -> "No spam" to "Mail you mark as spam waits here."
  Place.Trash -> "Trash is empty" to "Deleted threads wait here before they go."
  Place.Drafts -> "No drafts" to "Drafts are kept as you type."
}

/** A one-shot search, kept as live as a list needs: it reruns when [q] changes. */
@Composable
fun rememberSearch(q: String): List<SyncRow>? {
  var res by remember(q) { mutableStateOf<List<SyncRow>?>(null) }
  LaunchedEffect(q) {
    if (q.trim().length < 2) {
      res = null
      return@LaunchedEffect
    }
    delay(220)
    res = runCatching { Api.q("mail:search", "q" to q).obj.os("results").map(SyncRow::of) }.getOrNull()
  }
  return res
}

// ---------------- search, in place ----------------

private var searchQuery by mutableStateOf("")

@Composable
private fun SearchHeader() {
  val p = c
  val focus = remember { FocusRequester() }
  val fm = LocalFocusManager.current
  LaunchedEffect(Unit) { focus.requestFocus() }
  Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
    Row(Modifier.weight(1f).height(48.dp).kc(RoundedCornerShape(24.dp), p).padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
      Icon(R.drawable.ic_search, 18.dp, p.inkFaint)
      BareField(searchQuery, { searchQuery = it }, "Search mail, people, actions", Modifier.weight(1f).focusRequester(focus), ime = ImeAction.Search, onDone = { fm.clearFocus() })
    }
    RoundButton(R.drawable.ic_close, 48.dp) { searchQuery = ""; Places.search = false }
  }
}

private data class Command(val label: String, val icon: Int, val run: () -> Unit)

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SearchBody(onOpen: (SyncRow) -> Unit) {
  val p = c
  val nav = LocalNav.current
  val shell = LocalShell.current
  val q = searchQuery
  val version by ThreadStore.version.collectAsState()
  val server = rememberSearch(q)
  val local = remember(q, version) {
    val needle = q.trim().lowercase()
    if (needle.length < 2 || needle.contains(':')) emptyList()
    else ThreadStore.all().filter { r ->
      r.subject.lowercase().contains(needle) || r.snippet.lowercase().contains(needle) || r.participants.any { it.short.lowercase().contains(needle) || it.address.lowercase().contains(needle) }
    }.sortedByDescending { it.lastMessageAt }.take(40)
  }
  val results = server ?: local
  val commands = remember(q) {
    val n = q.trim().lowercase()
    if (n.isEmpty()) emptyList() else buildList {
      add(Command("Write a message", R.drawable.ic_compose) { nav.push(Route.Compose()) })
      add(Command("Catch up", R.drawable.ic_stack) { nav.push(Route.CatchUp("all")) })
      Place.entries.forEach { pl -> add(Command("Go to ${pl.label}", placeIcon(pl)) { Places.go(pl) }) }
      Tool.entries.forEach { t -> add(Command("Open ${t.label}", t.icon) { Places.search = false; nav.push(Route.Tool(t.key)) }) }
      add(Command("Lessons", R.drawable.ic_finger) { Places.search = false; nav.push(Route.Lessons) })
      add(Command("Edit dock", R.drawable.ic_grid) { Places.search = false; Places.dockEdit = true })
    }.filter { it.label.lowercase().contains(n) }.take(3)
  }
  val ops = listOf("from:", "to:", "is:unread", "has:attachment", "in:all", "label:")
  LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = DockClearance)) {
    item("ops") {
      FlowRow(Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, bottom = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        ops.forEach { o -> Chip(o, mono = true, height = 30.dp) { searchQuery = (q.trimEnd() + " " + o).trimStart() } }
      }
    }
    if (commands.isNotEmpty()) {
      item("cmd-h") { Caption("Actions", Modifier.padding(start = 20.dp, end = 20.dp, top = 4.dp, bottom = 6.dp)) }
      items(commands, key = { "cmd-" + it.label }) { cmd ->
        Row(Modifier.fillMaxWidth().height(52.dp).press(scaleTo = 0.98f) { cmd.run() }.padding(horizontal = 20.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
          Icon(cmd.icon, 20.dp, p.inkSoft)
          T(cmd.label, size = 15f)
        }
      }
    }
    if (q.trim().length < 2) {
      item("hint") { Caption("Type two letters or an operator", Modifier.padding(start = 20.dp, top = 10.dp)) }
    } else {
      item("res-h") {
        Caption(
          when {
            server == null && local.isEmpty() -> "Searching…"
            results.isEmpty() -> "No matches"
            else -> plural(results.size, "thread") + if (server == null) " on this phone" else ""
          },
          Modifier.padding(start = 20.dp, end = 20.dp, top = 10.dp, bottom = 6.dp),
        )
      }
      if (results.isNotEmpty()) item("save") {
        var naming by remember { mutableStateOf(false) }
        var name by remember { mutableStateOf("") }
        Row(Modifier.padding(start = 20.dp, bottom = 6.dp)) {
          com.echomail.android.ui.Pill("Save as a tab", R.drawable.ic_plus, height = 32.dp) { naming = true }
        }
        Sheet(naming, { naming = false }, title = "New split from this search") {
          Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            T(q, size = 13f, mono = true, color = p.inkSoft)
            com.echomail.android.ui.Field("Tab name", name, { name = it }, placeholder = "Receipts", autoCaps = true, hint = "Shows as a tab in the Split view.")
            Button("Save", Modifier.fillMaxWidth(), enabled = name.isNotBlank()) {
              naming = false
              Api.run("Saved as a tab") { Api.m("splits:create", "name" to name.trim(), "query" to q.trim()) }
            }
          }
        }
      }
      items(results, key = { "r-" + it.id }) { r ->
        MailRow(r, Place.of(r.folder), selMode = false, selected = false, onOpen = { onOpen(r) }, onSelect = {}, onAct = {}, swipe = false)
      }
    }
  }
}

// ---------------- drafts ----------------

@Composable
private fun DraftsList() {
  val p = c
  val nav = LocalNav.current
  val drafts = live("drafts:list").objs
  var discard by remember { mutableStateOf<String?>(null) }
  if (drafts.isEmpty()) {
    Empty("No drafts", "What you start writing is kept here as you type.")
    return
  }
  LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = DockClearance)) {
    items(drafts, key = { it.s("id") }) { d ->
      val sendAt = d.long("sendAt")
      ToolRowDraft(
        to = d.s("to").ifBlank { "(no recipient)" },
        subject = d.s("subject").ifBlank { "(no subject)" },
        snippet = d.s("snippet"),
        right = when {
          d.str("error") != null -> "failed"
          sendAt > 0 -> "sends ${shortTime(sendAt)}"
          else -> shortTime(d.long("updatedAt"))
        },
        onOpen = { nav.push(Route.Compose(draftId = d.s("id"))) },
        onDiscard = { discard = d.s("id") },
      )
    }
  }
  ConfirmSheet(
    visible = discard != null,
    title = "Discard this draft?",
    text = "It’s deleted for good, with its attachments.",
    confirm = "Discard",
    onConfirm = { val id = discard; discard = null; if (id != null) Api.run("Draft discarded") { Api.m("drafts:discard", "draftId" to id) } },
    onDismiss = { discard = null },
  )
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ToolRowDraft(to: String, subject: String, snippet: String, right: String, onOpen: () -> Unit, onDiscard: () -> Unit) {
  val p = c
  Row(
    Modifier.fillMaxWidth().combinedPress(onOpen, onDiscard).padding(horizontal = 20.dp, vertical = 12.dp),
    horizontalArrangement = Arrangement.spacedBy(14.dp),
  ) {
    Box(Modifier.width(18.dp).padding(top = 4.dp), contentAlignment = Alignment.TopCenter) { Icon(R.drawable.ic_drafts, 16.dp, p.inkFaint) }
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        T(to, Modifier.weight(1f), size = 15f, weight = W.Medium, lines = 1)
        T(right, size = 11.5f, mono = true, color = p.inkFaint)
      }
      T(subject, size = 14f, color = p.inkSoft, lines = 1)
      if (snippet.isNotBlank()) T(snippet, size = 13f, color = p.inkFaint, lines = 1)
    }
  }
}


@Composable
fun KindSheet(visible: Boolean, onDismiss: () -> Unit, onPick: (Kind, Boolean) -> Unit) {
  var forSender by remember { mutableStateOf(true) }
  Sheet(visible, onDismiss, title = "Move to category") {
    Kind.entries.forEach { k ->
      Row(Modifier.fillMaxWidth()) {
        SheetRow(k.label) { onPick(k, forSender) }
      }
    }
    com.echomail.android.ui.SettingRow("Future mail from them too", null) { com.echomail.android.ui.Switch(forSender, { forSender = it }) }
  }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun LabelSheet(visible: Boolean, ids: List<String>, onDismiss: () -> Unit) {
  val p = c
  var name by remember { mutableStateOf("") }
  val version by ThreadStore.version.collectAsState()
  val all = remember(version) { ThreadStore.labels() }
  val on = remember(version, ids) { ids.mapNotNull { ThreadStore[it] }.flatMap { it.labels }.toSet() }
  Sheet(visible, onDismiss, title = "Labels") {
    FlowRow(Modifier.padding(horizontal = 14.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
      all.forEach { l ->
        val has = l in on
        Chip(l, on = has) { if (has) Actions.setLabels(ids, remove = listOf(l)) else Actions.setLabels(ids, add = listOf(l)) }
      }
    }
    Row(Modifier.padding(start = 14.dp, end = 14.dp, top = 14.dp), verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
      com.echomail.android.ui.Field("New label", name, { name = it }, Modifier.weight(1f), placeholder = "receipts", ime = ImeAction.Done, onDone = {
        if (name.isNotBlank()) { Actions.setLabels(ids, add = listOf(name.trim())); name = "" }
      })
      Button("Add", kind = Btn.Secondary, height = 50.dp, enabled = name.isNotBlank()) { Actions.setLabels(ids, add = listOf(name.trim())); name = "" }
    }
    Spacer(Modifier.height(8.dp))
  }
}

