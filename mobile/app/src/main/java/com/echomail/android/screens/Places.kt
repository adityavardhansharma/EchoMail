package com.echomail.android.screens

import androidx.activity.compose.BackHandler
import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import com.echomail.android.R
import com.echomail.android.data.Box as Place
import com.echomail.android.data.Prefs
import com.echomail.android.data.ThreadStore
import com.echomail.android.ui.Haptic
import com.echomail.android.ui.Icon
import com.echomail.android.ui.Nav
import com.echomail.android.ui.Route
import com.echomail.android.ui.ShellState
import com.echomail.android.ui.T
import com.echomail.android.ui.W
import com.echomail.android.ui.c
import com.echomail.android.ui.haptic
import com.echomail.android.ui.kc
import com.echomail.android.ui.press
import com.echomail.android.ui.softShadow

/** Tools behind the dock's grid button. */
enum class Tool(val key: String, val label: String, @DrawableRes val icon: Int) {
  Files("files", "Files", R.drawable.ic_file),
  Contacts("contacts", "Contacts", R.drawable.ic_contacts),
  Cleanup("cleanup", "Cleanup", R.drawable.ic_bars),
  Broadcasts("broadcasts", "Broadcasts", R.drawable.ic_broadcast),
  Lists("lists", "Lists", R.drawable.ic_list),
  Aliases("aliases", "Aliases", R.drawable.ic_at),
  Domains("domains", "Domains", R.drawable.ic_globe),
  Team("team", "Team", R.drawable.ic_team),
  Settings("settings", "Settings", R.drawable.ic_settings);

  companion object {
    fun of(key: String) = entries.firstOrNull { it.key == key }
  }
}

@DrawableRes
fun placeIcon(p: Place): Int = when (p) {
  Place.Inbox -> R.drawable.ic_inbox
  Place.Later -> R.drawable.ic_later
  Place.Aside -> R.drawable.ic_aside
  Place.Snoozed -> R.drawable.ic_snooze
  Place.Screener -> R.drawable.ic_screener
  Place.Pinned -> R.drawable.ic_pin
  Place.Drafts -> R.drawable.ic_drafts
  Place.Sent -> R.drawable.ic_sent
  Place.Archive -> R.drawable.ic_done
  Place.Spam -> R.drawable.ic_spam
  Place.Trash -> R.drawable.ic_trash
}

/** The mail places in the panel's top lattice, three to a row. */
val PanelPlaces = listOf(Place.Aside, Place.Snoozed, Place.Screener, Place.Pinned, Place.Drafts, Place.Sent, Place.Archive, Place.Spam, Place.Trash)

/** A dock slot: a place, a tool, or search. Stored as "place:later", "tool:files", "search". */
data class Slot(val key: String) {
  val place: Place? get() = key.removePrefix("place:").takeIf { key.startsWith("place:") }?.let { Place.of(it) }
  val tool: Tool? get() = key.removePrefix("tool:").takeIf { key.startsWith("tool:") }?.let { Tool.of(it) }
  val isSearch: Boolean get() = key == "search"
  val label: String get() = place?.label ?: tool?.label ?: "Search"
  @get:DrawableRes val icon: Int get() = place?.let(::placeIcon) ?: tool?.icon ?: R.drawable.ic_search
}

val Dockable: List<Slot> = listOf(
  "place:later", "search", "place:aside", "place:snoozed", "place:screener", "place:pinned", "place:drafts", "place:sent", "place:archive",
  "tool:files", "tool:contacts", "tool:cleanup", "tool:aliases", "tool:broadcasts", "tool:lists", "tool:domains", "tool:team", "tool:settings",
).map(::Slot)

object DockSlots {
  private val default = listOf(Slot("place:later"), Slot("search"))
  var slots by mutableStateOf(load())
    private set

  private fun load(): List<Slot> = Prefs.string("dockSlots")?.split(',')?.map(::Slot)?.takeIf { it.size == 2 } ?: default

  fun set(index: Int, slot: Slot) {
    val next = slots.toMutableList()
    val other = next.indexOf(slot)
    if (other >= 0 && other != index) next[other] = next[index]
    next[index] = slot
    slots = next
    com.echomail.android.data.Lessons.hit("editdock")
    Prefs.putString("dockSlots", next.joinToString(",") { it.key })
  }

  fun reset() {
    slots = default
    Prefs.putString("dockSlots", null)
  }
}

/** Where the list is: the place, and (for the inbox) one address or all of them, or a sender inbox. */
class MainPlace {
  var place by mutableStateOf(Place.Inbox)
  var addressId by mutableStateOf<String?>(null)
  var addressLabel by mutableStateOf<String?>(null)
  var senderInbox by mutableStateOf<Pair<String, String>?>(null)
  var label by mutableStateOf<String?>(null)
  var search by mutableStateOf(false)
  var dockEdit by mutableStateOf(false)

  fun go(p: Place) {
    place = p
    senderInbox = null
    label = null
    search = false
  }
}

val Places = MainPlace()

/** Opens a slot from the dock or the panel. */
fun openSlot(slot: Slot, nav: Nav, shell: ShellState) {
  shell.panel = false
  val place = slot.place
  val tool = slot.tool
  when {
    place != null -> {
      if (nav.entries.size > 1) nav.home()
      Places.go(place)
    }
    tool != null -> {
      // From the panel or the dock, tools take each other's place instead of stacking: Settings, then
      // Settings again, is one page, and Back from any tool goes straight to the list.
      val top = nav.top.route
      when {
        top is Route.Tool && top.tool == tool.key && top.arg == null -> Unit
        top is Route.Tool || top == Route.Lessons -> {
          while (nav.entries.size > 2) nav.entries.removeAt(nav.entries.lastIndex - 1)
          nav.replace(Route.Tool(tool.key))
        }
        nav.entries.size > 1 -> { nav.home(); nav.push(Route.Tool(tool.key)) }
        else -> nav.push(Route.Tool(tool.key))
      }
    }
    slot.isSearch -> {
      if (nav.entries.size > 1) nav.home()
      Places.search = true
      com.echomail.android.data.Lessons.hit("search")
    }
  }
}

/**
 * The places panel: a compact lattice above the dock, never full screen. Mail places with counts on top,
 * tools under them, and Lessons and Edit dock at the foot. The dock stays visible under it.
 */
@Composable
fun BoxScope.PlacesPanel(shell: ShellState, nav: Nav) {
  val p = c
  BackHandler(shell.panel) { shell.panel = false }
  AnimatedVisibility(shell.panel, enter = fadeIn(tween(200)), exit = fadeOut(tween(160))) {
    Box(
      Modifier
        .fillMaxSize()
        .background(p.overlay)
        .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { shell.panel = false },
    )
  }
  val version by ThreadStore.version.collectAsState()
  AnimatedVisibility(
    shell.panel,
    modifier = Modifier.align(Alignment.BottomCenter),
    enter = fadeIn(tween(160)) + scaleIn(spring(dampingRatio = 0.82f, stiffness = Spring.StiffnessMediumLow), initialScale = 0.9f, transformOrigin = TransformOrigin(0.82f, 1f)) +
      slideInVertically(spring(dampingRatio = 0.82f, stiffness = Spring.StiffnessMediumLow)) { it / 10 },
    exit = fadeOut(tween(140)) + scaleOut(tween(160), targetScale = 0.94f, transformOrigin = TransformOrigin(0.82f, 1f)) + slideOutVertically(tween(160)) { it / 14 },
  ) {
    val counts = remember(version) {
      PanelPlaces.associateWith { pl -> if (pl == Place.Sent || pl == Place.Archive || pl == Place.Drafts) 0 else ThreadStore.select(pl).size }
    }
    Column(
      Modifier
        .navigationBarsPadding()
        .padding(start = 12.dp, end = 12.dp, bottom = 96.dp)
        .fillMaxWidth()
        .softShadow(40.dp, RoundedCornerShape(28.dp), p)
        .kc(RoundedCornerShape(28.dp), p)
        .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {}
        .padding(6.dp),
    ) {
      Lattice(PanelPlaces.chunked(3)) { pl ->
        val active = Places.place == pl && nav.entries.size == 1 && !Places.search
        Column(
          Modifier
            .fillMaxWidth()
            .height(72.dp)
            .background(if (active) p.lift else p.raised)
            .press(scaleTo = 0.97f) { haptic(Haptic.Select); openSlot(Slot("place:${pl.key}"), nav, shell) }
            .padding(start = 14.dp, end = 14.dp, top = 12.dp, bottom = 11.dp),
          verticalArrangement = Arrangement.SpaceBetween,
        ) {
          Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Icon(placeIcon(pl), 18.dp, p.inkSoft)
            Box(Modifier.weight(1f))
            val n = counts[pl] ?: 0
            if (n > 0) {
              if (pl == Place.Screener) {
                Box(Modifier.height(20.dp).clip(RoundedCornerShape(10.dp)).border(1.dp, p.inkFaint, RoundedCornerShape(10.dp)).padding(horizontal = 5.dp), contentAlignment = Alignment.Center) {
                  T("$n", size = 11f, mono = true)
                }
              } else T("$n", size = 11.5f, mono = true)
            }
          }
          T(pl.label, size = 13.5f, weight = W.Medium, lines = 1)
        }
      }
      T("Tools", Modifier.padding(start = 14.dp, top = 12.dp, bottom = 6.dp), size = 11f, mono = true, color = p.inkFaint)
      Lattice(Tool.entries.chunked(3)) { t ->
        Row(
          Modifier
            .fillMaxWidth()
            .height(46.dp)
            .background(p.raised)
            .press(scaleTo = 0.97f) { haptic(Haptic.Select); openSlot(Slot("tool:${t.key}"), nav, shell) }
            .padding(horizontal = 14.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          Icon(t.icon, 16.dp, p.inkSoft)
          T(t.label, size = 13f, color = p.inkSoft, lines = 1)
        }
      }
      Row(Modifier.fillMaxWidth().height(40.dp).padding(start = 14.dp, end = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        T("Lessons", Modifier.press { shell.panel = false; if (nav.top.route != Route.Lessons) { if (nav.entries.size > 1) nav.replace(Route.Lessons) else nav.push(Route.Lessons) } }, size = 12.5f, weight = W.Medium, color = p.inkSoft)
        Box(Modifier.weight(1f))
        T("Edit dock", Modifier.press { shell.panel = false; Places.dockEdit = true }, size = 12.5f, weight = W.Medium, color = p.inkSoft)
      }
    }
  }
}

/** Rows of three equal cells on a hairline grid, inside one rounded card. */
@Composable
private fun <T> Lattice(rows: List<List<T>>, cell: @Composable (T) -> Unit) {
  val p = c
  Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(22.dp)).background(p.line), verticalArrangement = Arrangement.spacedBy(1.dp)) {
    rows.forEach { row ->
      Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(1.dp)) {
        row.forEach { Box(Modifier.weight(1f)) { cell(it) } }
        repeat(3 - row.size) { Box(Modifier.weight(1f).height(1.dp)) }
      }
    }
  }
}

/** Edit dock: Inbox and Places stay; pick a slot, then what goes in it. */
@Composable
fun EditDockSheet() {
  val p = c
  var sel by remember { mutableStateOf(0) }
  com.echomail.android.ui.Sheet(Places.dockEdit, onDismiss = { Places.dockEdit = false }) {
    Row(Modifier.fillMaxWidth().padding(start = 14.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        T("Edit dock", size = 16f, weight = W.Semi)
        T("Inbox and Places stay. Pick a slot, then what goes in it.", size = 12f, color = p.inkFaint)
      }
      com.echomail.android.ui.Pill("Done") { Places.dockEdit = false }
    }
    Row(Modifier.fillMaxWidth().padding(start = 8.dp, end = 8.dp, top = 14.dp, bottom = 12.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
      val slots = DockSlots.slots
      val preview = listOf(R.drawable.ic_inbox to "stays", slots[0].icon to "slot 1", slots[1].icon to "slot 2", R.drawable.ic_grid to "stays")
      preview.forEachIndexed { i, (icon, sub) ->
        val fixed = i == 0 || i == 3
        val on = !fixed && sel == i - 1
        val shape = RoundedCornerShape(20.dp)
        Column(
          Modifier
            .weight(1f)
            .height(62.dp)
            .clip(shape)
            .background(if (on) p.lift else p.raised)
            .border(if (on) 1.5.dp else 1.dp, if (on) p.ink else p.edge, shape)
            .press(enabled = !fixed) { haptic(Haptic.Back); sel = i - 1 },
          horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.spacedBy(5.dp, Alignment.CenterVertically),
        ) {
          Icon(icon, 20.dp, if (fixed) p.inkFaint else p.ink)
          T(sub, size = 10f, mono = true, color = p.inkFaint)
        }
      }
    }
    Lattice(Dockable.chunked(3)) { s ->
      val inSlot = DockSlots.slots.indexOf(s)
      Row(
        Modifier
          .fillMaxWidth()
          .height(46.dp)
          .background(if (inSlot == sel) p.lift else p.raised)
          .press(scaleTo = 0.97f) { haptic(Haptic.Back); DockSlots.set(sel, s); sel = if (sel == 0) 1 else 0 }
          .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Icon(s.icon, 16.dp, p.ink)
        T(s.label, Modifier.weight(1f), size = 13f, color = p.inkSoft, lines = 1)
        if (inSlot >= 0) T("${inSlot + 1}", size = 9.5f, mono = true, color = p.inkFaint)
      }
    }
    T(
      "Back to Reply later and Search",
      Modifier.padding(horizontal = 14.dp).height(40.dp).press { DockSlots.reset() }.padding(top = 12.dp),
      size = 12.5f,
      color = p.inkFaint,
    )
  }
}

