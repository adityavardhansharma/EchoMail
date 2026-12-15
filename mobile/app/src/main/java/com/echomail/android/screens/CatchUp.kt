package com.echomail.android.screens

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.echomail.android.R
import com.echomail.android.data.Act
import com.echomail.android.data.Actions
import com.echomail.android.data.Box as Place
import com.echomail.android.data.Kind
import com.echomail.android.data.Lessons
import com.echomail.android.data.SyncRow
import com.echomail.android.data.ThreadStore
import com.echomail.android.data.snoozeOptions
import com.echomail.android.ui.Btn
import com.echomail.android.ui.Button
import com.echomail.android.ui.DockItem
import com.echomail.android.ui.DockSpec
import com.echomail.android.ui.Emphasized
import com.echomail.android.ui.Glyph
import com.echomail.android.ui.Haptic
import com.echomail.android.ui.Icon
import com.echomail.android.ui.LocalNav
import com.echomail.android.ui.LocalShell
import com.echomail.android.ui.ProvideDock
import com.echomail.android.ui.Rings
import com.echomail.android.ui.RoundButton
import com.echomail.android.ui.Route
import com.echomail.android.ui.T
import com.echomail.android.ui.W
import com.echomail.android.ui.c
import com.echomail.android.ui.echo
import com.echomail.android.ui.haptic
import com.echomail.android.ui.kc
import com.echomail.android.ui.press
import com.echomail.android.ui.shortTime
import com.echomail.android.ui.softShadow
import kotlinx.coroutines.launch
import kotlin.math.abs

private enum class Dir(val label: String, val icon: Int) {
  Right("Done", R.drawable.ic_check),
  Left("Later", R.drawable.ic_later),
  Up("Snooze", R.drawable.ic_snooze),
  Down("Set aside", R.drawable.ic_aside),
}

private val SET_LABEL = mapOf("unread" to "Unread", "all" to "Everything in Inbox", "people" to "People", "news" to "Newsletters and updates", "later" to "Reply later")

private fun pick(set: String): List<String> {
  val inbox = ThreadStore.select(Place.Inbox)
  val rows = when (set) {
    "later" -> ThreadStore.select(Place.Later)
    "unread" -> inbox.filter { it.unread }
    "people" -> inbox.filter { it.kind == Kind.Person }
    "news" -> inbox.filter { it.kind != Kind.Person }
    else -> inbox
  }
  return rows.map { it.id }
}

/**
 * Catch up: one email per card. Right: done. Left: later (it stays unread in the inbox). Up: snooze, with
 * times on the card. Down: set aside. Tap: open the thread. The dock becomes Later · Aside · Snooze · Done
 * and the circle replies. Each card is its own composable, so a new card always starts centred.
 */
@Composable
fun CatchUpScreen(route: Route.CatchUp) {
  val p = c
  val nav = LocalNav.current
  val shell = LocalShell.current
  val version by ThreadStore.version.collectAsState()
  val ids = remember { pick(route.set) }
  var idx by remember { mutableIntStateOf(0) }
  var snoozing by remember { mutableStateOf(false) }
  /** Where the card is being dragged, and whether it's past the line: the matching dock button lights up. */
  var drag by remember { mutableStateOf<Pair<Dir, Boolean>?>(null) }
  val tally = remember { mutableStateMapOf("done" to 0, "later" to 0, "snooze" to 0, "aside" to 0) }
  val current: SyncRow? = remember(version, idx) { ids.getOrNull(idx)?.let { ThreadStore[it] } }
  val end = idx >= ids.size
  androidx.compose.runtime.LaunchedEffect(Unit) { Lessons.hit("cuopen") }
  androidx.compose.runtime.LaunchedEffect(idx) {
    val upcoming = ids.drop(idx).take(3)
    if (upcoming.isNotEmpty()) com.echomail.android.data.ThreadPrefetcher.prefetchMany(upcoming)
  }
  // A thread that left the set some other way (done on desktop) is skipped.
  if (!end && current == null) idx++

  fun next(key: String, label: String, apply: () -> Unit) {
    val at = idx
    val row = current ?: return
    apply()
    tally[key] = (tally[key] ?: 0) + 1
    snoozing = false
    idx = at + 1
    Lessons.hit("cu$key")
    echo(label, "${row.participants.firstOrNull()?.short ?: ""} · ${at + 1} of ${ids.size}", undo = {
      Lessons.hit("cuundo")
      idx = at
      tally[key] = maxOf(0, (tally[key] ?: 1) - 1)
      if (key != "later") Actions.act(listOf(row.id), Act.Inbox, silent = true)
      echo("The card is back on top")
    })
  }
  val done = { next("done", "Done") { current?.let { Actions.act(listOf(it.id), Act.Done, silent = true) } } }
  val later = { next("later", "Left unread in Inbox") {} }
  val aside = { next("aside", "Set aside") { current?.let { Actions.act(listOf(it.id), Act.Aside, silent = true) } } }
  fun snooze(at: Long, whenText: String) = next("snooze", "Snoozed until $whenText") {
    current?.let { Actions.act(listOf(it.id), Act.Snooze, until = at, untilLabel = whenText, silent = true) }
  }

  ProvideDock(
    if (end || current == null) null else DockSpec(
      key = "catchup",
      items = listOf(
        DockItem(R.drawable.ic_later, "Later", active = drag?.first == Dir.Left, lit = drag == (Dir.Left to true), onClick = later),
        DockItem(R.drawable.ic_aside, "Set aside", active = drag?.first == Dir.Down, lit = drag == (Dir.Down to true), onClick = aside),
        DockItem(R.drawable.ic_snooze, "Snooze", active = snoozing || drag?.first == Dir.Up, lit = drag == (Dir.Up to true)) { snoozing = !snoozing },
        DockItem(R.drawable.ic_check, "Done", active = drag?.first == Dir.Right, lit = drag == (Dir.Right to true), onClick = done),
      ),
      circle = R.drawable.ic_reply,
      onCircle = { current.let { nav.push(Route.Compose(mode = "new", to = it.participants.firstOrNull()?.address, threadId = it.id)) } },
    ),
  )

  Column(Modifier.fillMaxSize().statusBarsPadding()) {
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
      RoundButton(R.drawable.ic_close) { nav.pop() }
      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        T("Catch up", size = 17f, weight = W.Semi)
        T("${minOf(idx + 1, ids.size)} of ${ids.size} · ${SET_LABEL[route.set] ?: ""}", size = 11.5f, mono = true, color = p.inkFaint)
      }
    }
    val pct by animateFloatAsState(if (ids.isEmpty()) 1f else idx.toFloat() / ids.size, tween(240, easing = Emphasized), label = "pct")
    Box(Modifier.padding(horizontal = 20.dp).fillMaxWidth().height(2.dp).clip(RoundedCornerShape(1.dp)).background(p.line)) {
      Box(Modifier.fillMaxWidth(pct).height(2.dp).clip(RoundedCornerShape(1.dp)).background(p.ink))
    }
    if (end) {
      EndCard(ids.size, route.set, tally) { nav.pop() }
      return@Column
    }
    Box(Modifier.weight(1f).fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 18.dp, bottom = 150.dp)) {
      if (idx + 1 < ids.size) {
        Box(
          Modifier.fillMaxSize().graphicsLayer { translationY = 14.dp.toPx(); scaleX = 0.94f; scaleY = 0.94f; alpha = 0.55f }
            .kc(RoundedCornerShape(28.dp), p),
        )
      }
      val row = current
      if (row != null) {
        // A new key per card: its drag state starts fresh, centred, every time.
        androidx.compose.runtime.key(row.id, idx) {
          Card(
            row = row,
            enabled = !snoozing,
            onSwipe = { d ->
              when (d) {
                Dir.Right -> done()
                Dir.Left -> later()
                Dir.Down -> aside()
                Dir.Up -> snoozing = true
              }
            },
            onTap = { Lessons.hit("cuthread"); nav.push(Route.Thread(row.id)) },
            onDrag = { drag = it },
          )
        }
      }
      androidx.compose.animation.AnimatedVisibility(
        snoozing,
        modifier = Modifier.align(Alignment.BottomCenter),
        enter = slideInVertically(spring(dampingRatio = 0.85f, stiffness = Spring.StiffnessMediumLow)) { it / 2 } + fadeIn(),
        exit = slideOutVertically(tween(180)) { it / 2 } + fadeOut(tween(140)),
      ) {
        Column(
          Modifier.padding(10.dp).fillMaxWidth().softShadow(20.dp, RoundedCornerShape(22.dp), p).clip(RoundedCornerShape(22.dp)).background(p.base).border(1.dp, p.line, RoundedCornerShape(22.dp)).padding(12.dp),
          verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          T("Snooze until", Modifier.padding(horizontal = 4.dp), size = 11.5f, mono = true, color = p.inkFaint)
          snoozeOptions().chunked(2).forEach { pair ->
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
              pair.forEach { o ->
                Column(
                  Modifier.weight(1f).height(52.dp).kc(RoundedCornerShape(16.dp), p).press { snooze(o.at, o.whenText) }.padding(horizontal = 14.dp),
                  verticalArrangement = Arrangement.spacedBy(2.dp, Alignment.CenterVertically),
                ) {
                  T(o.label, size = 13.5f, weight = W.Medium, lines = 1)
                  T(o.whenText, size = 11f, mono = true, color = p.inkFaint)
                }
              }
              if (pair.size == 1) Spacer(Modifier.weight(1f))
            }
          }
          val ctx = androidx.compose.ui.platform.LocalContext.current
          T("Pick a date and time", Modifier.fillMaxWidth().press { com.echomail.android.ui.pickDateTime(ctx) { at, label -> snooze(at, label) } }.padding(vertical = 6.dp), size = 13f, color = p.ink, align = TextAlign.Center)
          T("Not now", Modifier.fillMaxWidth().press { snoozing = false }.padding(vertical = 8.dp), size = 13f, color = p.inkSoft, align = TextAlign.Center)
        }
      }
    }
  }
}

@Composable
private fun Card(row: SyncRow, enabled: Boolean, onSwipe: (Dir) -> Unit, onTap: () -> Unit, onDrag: (Pair<Dir, Boolean>?) -> Unit) {
  val p = c
  val scope = rememberCoroutineScope()
  val density = LocalDensity.current
  val x = remember { Animatable(0f) }
  val y = remember { Animatable(0f) }
  var axis by remember { mutableStateOf<Char?>(null) }
  var stamp by remember { mutableStateOf<Pair<Dir, Boolean>?>(null) }
  var gone by remember { mutableStateOf(false) }
  val armX = with(density) { 110.dp.toPx() }
  val armY = with(density) { 100.dp.toPx() }

  fun dirOf(dx: Float, dy: Float): Dir = if (axis == 'x') (if (dx > 0) Dir.Right else Dir.Left) else (if (dy < 0) Dir.Up else Dir.Down)

  BoxWithConstraints(Modifier.fillMaxSize()) {
    val w = with(density) { maxWidth.toPx() }
    val h = with(density) { maxHeight.toPx() }
    Column(
      Modifier
        .fillMaxSize()
        .graphicsLayer {
          translationX = x.value
          translationY = y.value
          rotationZ = x.value / 22f / density.density
        }
        .softShadow(30.dp, RoundedCornerShape(28.dp), p)
        .kc(RoundedCornerShape(28.dp), p)
        .pointerInput(enabled) {
          if (!enabled) return@pointerInput
          detectDragGestures(
            onDragStart = { axis = null; stamp = null; onDrag(null) },
            onDragEnd = {
              val dx = x.value
              val dy = y.value
              val d = if (axis != null) dirOf(dx, dy) else null
              val armed = d != null && (if (axis == 'x') abs(dx) >= armX else abs(dy) >= armY)
              stamp = null
              onDrag(null)
              scope.launch {
                if (d == null || !armed || d == Dir.Up) {
                  if (armed && d == Dir.Up) onSwipe(Dir.Up)
                  launch { x.animateTo(0f, spring(dampingRatio = 0.75f, stiffness = Spring.StiffnessMediumLow)) }
                  y.animateTo(0f, spring(dampingRatio = 0.75f, stiffness = Spring.StiffnessMediumLow))
                } else {
                  gone = true
                  val tx = when (d) { Dir.Right -> w * 1.3f; Dir.Left -> -w * 1.3f; else -> dx }
                  val ty = if (d == Dir.Down) h * 1.2f else dy
                  launch { x.animateTo(tx, tween(200, easing = com.echomail.android.ui.EmphasizedAccel)) }
                  y.animateTo(ty, tween(200, easing = com.echomail.android.ui.EmphasizedAccel))
                  onSwipe(d)
                }
              }
            },
            onDragCancel = {
              stamp = null
              onDrag(null)
              scope.launch { launch { x.animateTo(0f, spring()) }; y.animateTo(0f, spring()) }
            },
          ) { change, drag ->
            if (gone) return@detectDragGestures
            change.consume()
            val nx = x.value + drag.x
            val ny = y.value + drag.y
            if (axis == null && (abs(nx) > 8 || abs(ny) > 8)) axis = if (abs(nx) > abs(ny)) 'x' else 'y'
            val ax = axis ?: return@detectDragGestures
            scope.launch {
              x.snapTo(if (ax == 'x') nx else nx * 0.25f)
              y.snapTo(if (ax == 'y') ny else ny * 0.25f)
            }
            val d = dirOf(nx, ny)
            val armed = if (ax == 'x') abs(nx) >= armX else abs(ny) >= armY
            val prev = stamp
            if (prev == null || prev.first != d || prev.second != armed) {
              if (prev?.second != armed || (armed && prev.first != d)) {
                haptic(if (!armed) Haptic.Deactivate else when (d) { Dir.Right -> Haptic.Tick; Dir.Left -> Haptic.Low; Dir.Up -> Haptic.Tick2; Dir.Down -> Haptic.Low2 })
              }
              stamp = d to armed
              onDrag(d to armed)
            }
          }
        }
        .press(scaleTo = 0.99f, onClick = onTap)
        .padding(20.dp),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Glyph(row.kind, true, 9.dp)
        T(row.participants.firstOrNull()?.short ?: "(unknown)", Modifier.weight(1f), size = 16f, weight = W.Semi, lines = 1)
        T(shortTime(row.lastMessageAt), size = 12f, mono = true, color = p.inkFaint)
      }
      T(
        listOfNotNull(row.participants.firstOrNull()?.address, if (row.messageCount > 1) "${row.messageCount} messages" else "1 message").joinToString(" · "),
        size = 11.5f, mono = true, color = p.inkFaint, lines = 1,
      )
      T(row.subject.ifBlank { "(no subject)" }, Modifier.padding(top = 8.dp), size = 22f, weight = W.Semi, lineHeight = 28f, lines = 3)
      T(row.snippet, Modifier.weight(1f).padding(top = 4.dp), size = 15f, lineHeight = 24f, lines = 9)
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        row.highlight?.let { h ->
          Row(Modifier.height(30.dp).clip(RoundedCornerShape(15.dp)).background(p.lift).padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
            Glyph(Kind.Record, true, 6.dp)
            T(h.label ?: h.title ?: "Booking", size = 12f, mono = true, lines = 1)
          }
        }
        if (row.attachmentCount > 0) {
          Row(Modifier.height(30.dp).clip(RoundedCornerShape(15.dp)).border(1.dp, p.line, RoundedCornerShape(15.dp)).padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Icon(R.drawable.ic_attach, 14.dp, p.inkSoft)
            T(if (row.attachmentCount == 1) "1 attachment" else "${row.attachmentCount} attachments", size = 12f, mono = true, color = p.inkSoft)
          }
        }
      }
      T("Tap to open the thread", Modifier.fillMaxWidth(), size = 11f, mono = true, color = p.inkFaint, align = TextAlign.Center)
    }
    // The stamp sits on the side the card is leaving toward, never over the sender.
    val s = stamp
    AnimatedContent(
      targetState = s,
      modifier = Modifier.align(
        when (s?.first) { Dir.Right -> Alignment.TopEnd; Dir.Left -> Alignment.TopStart; Dir.Up -> Alignment.BottomCenter; Dir.Down -> Alignment.TopCenter; null -> Alignment.TopEnd },
      ).padding(18.dp).graphicsLayer { translationX = x.value; translationY = y.value },
      transitionSpec = { (fadeIn(tween(120)) + scaleIn(tween(160), 0.8f)).togetherWith(fadeOut(tween(100))) },
      label = "stamp",
    ) { st ->
      if (st == null) {
        Spacer(Modifier.size(1.dp))
        return@AnimatedContent
      }
      val (d, armed) = st
      Row(
        Modifier.height(36.dp).clip(RoundedCornerShape(18.dp)).background(if (armed) p.ink else p.lift).border(if (armed) 0.dp else 1.dp, p.edge, RoundedCornerShape(18.dp)).padding(horizontal = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Icon(d.icon, 18.dp, if (armed) p.onPrimary else p.inkSoft)
        T(d.label, size = 14f, weight = W.Semi, color = if (armed) p.onPrimary else p.inkSoft)
      }
    }
  }
}

@Composable
private fun EndCard(total: Int, set: String, tally: Map<String, Int>, onBack: () -> Unit) {
  val p = c
  Column(Modifier.fillMaxWidth().padding(start = 32.dp, end = 32.dp, top = 70.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(14.dp)) {
    Rings(132.dp)
    T("All caught up", size = 26f, weight = W.Semi, lineHeight = 32f)
    T("$total emails from ${SET_LABEL[set] ?: "your inbox"}, one at a time.", size = 14f, color = p.inkSoft, lineHeight = 21f, align = TextAlign.Center)
    Row(Modifier.padding(top = 8.dp).fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(p.line), horizontalArrangement = Arrangement.spacedBy(1.dp)) {
      listOf("done" to "Done", "later" to "Later", "snooze" to "Snoozed", "aside" to "Aside").forEach { (k, label) ->
        Column(Modifier.weight(1f).background(p.raised).padding(vertical = 14.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
          T("${tally[k] ?: 0}", size = 22f, mono = true, weight = W.Medium)
          T(label, size = 12f, color = p.inkSoft)
        }
      }
    }
    Button("Back to the inbox", Modifier.padding(top = 10.dp), kind = Btn.Secondary, height = 48.dp, onClick = onBack)
  }
}
