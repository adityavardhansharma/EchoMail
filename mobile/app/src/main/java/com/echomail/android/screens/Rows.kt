package com.echomail.android.screens

import androidx.annotation.DrawableRes
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import com.echomail.android.R
import com.echomail.android.data.Act
import com.echomail.android.data.Box as Place
import com.echomail.android.data.Kind
import com.echomail.android.data.SyncRow
import com.echomail.android.ui.Glyph
import com.echomail.android.ui.Haptic
import com.echomail.android.ui.Icon
import com.echomail.android.ui.T
import com.echomail.android.ui.W
import com.echomail.android.ui.c
import com.echomail.android.ui.haptic
import com.echomail.android.ui.shortTime
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.sign

private const val SHORT = 90f
private const val FAR = 200f

/** What each lane does in each place: right short, right far, left short, left far. Settings › Swipes can change them. */
fun swipesFor(box: Place): List<Act> = SwipePrefs.get(box) ?: defaultSwipes(box)

/** The canvas's lanes (Gesture grammar). */
fun defaultSwipes(box: Place): List<Act> = when (box) {
  Place.Later -> listOf(Act.Done, Act.Pin, Act.Aside, Act.Snooze)
  Place.Aside -> listOf(Act.Done, Act.Pin, Act.Inbox, Act.Snooze)
  Place.Pinned -> listOf(Act.Done, Act.Unpin, Act.Later, Act.Snooze)
  Place.Snoozed -> listOf(Act.Inbox, Act.Inbox, Act.Snooze, Act.Snooze)
  Place.Screener -> listOf(Act.Inbox, Act.Inbox, Act.Spam, Act.Spam)
  Place.Archive -> listOf(Act.Inbox, Act.Inbox, Act.Trash, Act.Trash)
  Place.Spam -> listOf(Act.NotSpam, Act.NotSpam, Act.Trash, Act.Trash)
  Place.Trash -> listOf(Act.Inbox, Act.Inbox, Act.Delete, Act.Delete)
  else -> listOf(Act.Done, Act.Pin, Act.Later, Act.Snooze)
}

@DrawableRes
fun actIcon(a: Act): Int = when (a) {
  Act.Done -> R.drawable.ic_check
  Act.Later -> R.drawable.ic_later
  Act.Aside -> R.drawable.ic_aside
  Act.Inbox, Act.NotSpam -> R.drawable.ic_inbox
  Act.Trash, Act.Delete -> R.drawable.ic_trash
  Act.Spam -> R.drawable.ic_spam
  Act.Pin, Act.Unpin -> R.drawable.ic_pin
  Act.Snooze -> R.drawable.ic_snooze
  Act.Read -> R.drawable.ic_mail
  Act.Unread -> R.drawable.ic_unread
}

/** The row stays (springs back) for these; the rest leave the list. */
private fun stays(a: Act) = a == Act.Pin || a == Act.Unpin || a == Act.Snooze || a == Act.Delete || a == Act.Read || a == Act.Unread

fun actLabel(a: Act, box: Place): String = when {
  box == Place.Screener && a == Act.Inbox -> "Let in"
  box == Place.Screener && a == Act.Spam -> "Screen out"
  else -> a.label
}

/**
 * A mail row with the swipe grammar. Under the row a fill grows with the drag: grey for the near action, and
 * past 200 dp it flips to full ink with the far action's icon and name, so two actions on one side can't be
 * confused. The icon rides the row's edge. Lanes tick as they arm (one pulse near, two far; a click on the
 * right, a low tick on the left), and pulling back under a line gives a faint "cancelled" tick.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun MailRow(
  row: SyncRow,
  box: Place,
  selMode: Boolean,
  selected: Boolean,
  onOpen: () -> Unit,
  onSelect: () -> Unit,
  onAct: (Act) -> Unit,
  swipe: Boolean = true,
  sub: String? = null,
) {
  val p = c
  val scope = rememberCoroutineScope()
  val density = LocalDensity.current
  val x = remember(row.id) { Animatable(0f) }
  var lane by remember(row.id) { mutableIntStateOf(0) }
  var side by remember(row.id) { mutableIntStateOf(1) }
  var leaving by remember(row.id) { mutableStateOf(false) }
  var peak by remember(row.id) { mutableIntStateOf(0) }
  val swipeVersion = SwipePrefs.version
  val map = remember(box, row.starred, row.unread, swipeVersion) {
    swipesFor(box).map { if (it == Act.Pin && row.starred) Act.Unpin else if (it == Act.Read && !row.unread) Act.Unread else it }
  }
  val act by rememberUpdatedState(onAct)
  val px = { dp: Float -> with(density) { dp.dp.toPx() } }

  fun actionFor(s: Int, l: Int): Act = if (s > 0) (if (l == 2) map[1] else map[0]) else (if (l == 2) map[3] else map[2])

  val dragState = rememberDraggableState { delta ->
    if (leaving) return@rememberDraggableState
    val raw = x.value + delta
    scope.launch { x.snapTo(raw) }
    val dpx = with(density) { abs(raw).toDp().value }
    val nextLane = if (dpx >= FAR) 2 else if (dpx >= SHORT) 1 else 0
    val nextSide = if (raw >= 0) 1 else -1
    if (nextLane != lane || (nextLane > 0 && nextSide != side)) {
      when {
        nextLane == 0 -> haptic(Haptic.Deactivate)
        nextLane == 1 && lane == 2 && nextSide == side -> haptic(Haptic.Back)
        else -> haptic(if (nextSide > 0) (if (nextLane == 2) Haptic.Tick2 else Haptic.Tick) else if (nextLane == 2) Haptic.Low2 else Haptic.Low)
      }
      lane = nextLane
      if (nextLane > peak) peak = nextLane
    }
    side = nextSide
  }

  val shown = x.value.let { v ->
    // Past the far line the row follows at half speed: there is nothing further to reach.
    val far = px(FAR)
    if (abs(v) > far) sign(v) * (far + (abs(v) - far) * 0.5f) else v
  }
  val height = if (row.highlight != null) 96.dp else 68.dp
  val current = actionFor(side, maxOf(lane, 1))
  val far = lane == 2

  Box(Modifier.fillMaxWidth().height(height).padding(horizontal = 8.dp, vertical = 2.dp)) {
    if (shown != 0f) {
      // The fill under the row: grey near, ink far.
      val fill by animateColorAsState(if (far) p.ink else if (lane == 1) p.lift else p.raised, tween(140), label = "fill")
      val fg by animateColorAsState(if (far) p.onPrimary else if (lane == 1) p.ink else p.inkFaint, tween(140), label = "fg")
      val pop by animateFloatAsState(if (lane > 0) 1f else 0.82f, spring(dampingRatio = 0.5f, stiffness = Spring.StiffnessMedium), label = "pop")
      BoxWithConstraints(Modifier.fillMaxSize().clip(RoundedCornerShape(14.dp)).background(fill)) {
        val revealed = with(density) { abs(shown).toDp() }
        // The icon and name ride the row's edge, then settle 18 dp in once there's room.
        val inset = maxOf(18.dp, revealed - 150.dp)
        Row(
          Modifier.align(if (side > 0) Alignment.CenterStart else Alignment.CenterEnd).padding(start = if (side > 0) inset else 0.dp, end = if (side < 0) inset else 0.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          if (side < 0) T(actLabel(current, box), Modifier.graphicsLayer { alpha = ((revealed.value - 60f) / 50f).coerceIn(0f, 1f) }, size = 15f, weight = W.Semi, color = fg, lines = 1)
          Icon(actIcon(current), 22.dp, fg, Modifier.scale(pop))
          if (side > 0) T(actLabel(current, box), Modifier.graphicsLayer { alpha = ((revealed.value - 60f) / 50f).coerceIn(0f, 1f) }, size = 15f, weight = W.Semi, color = fg, lines = 1)
        }
      }
    }
    Row(
      Modifier
        .fillMaxSize()
        .offset { IntOffset(shown.roundToInt(), 0) }
        .clip(RoundedCornerShape(14.dp))
        .background(if (selected) p.lift else p.base)
        .draggable(
          state = dragState,
          orientation = Orientation.Horizontal,
          enabled = swipe && !selMode && !leaving,
          onDragStarted = { lane = 0; peak = 0 },
          onDragStopped = { velocity ->
            val v = x.value
            val dpv = with(density) { velocity.toDp().value }
            val dpx = with(density) { abs(v).toDp().value }
            val flick = dpx >= 40f && abs(dpv) > 1000f && sign(dpv) == sign(v)
            val finalLane = if (lane > 0) lane else if (flick) 1 else 0
            lane = 0
            if (finalLane == 0) {
              if (peak > 0) com.echomail.android.data.Lessons.hit("cancel")
              x.animateTo(0f, spring(dampingRatio = 0.9f, stiffness = Spring.StiffnessMediumLow))
              return@draggable
            }
            val a = actionFor(if (v > 0) 1 else -1, finalLane)
            if (stays(a)) {
              x.animateTo(0f, spring(dampingRatio = 0.85f, stiffness = Spring.StiffnessMediumLow))
              act(a)
            } else {
              leaving = true
              x.animateTo(sign(v) * px(520f), tween(170, easing = com.echomail.android.ui.EmphasizedAccel))
              act(a)
              // Most actions take the row out of this list and this composable goes with it. When the row
              // still belongs here (Done on a pinned thread, say), bring it back instead of leaving it off-screen.
              kotlinx.coroutines.delay(450)
              x.animateTo(0f, spring(dampingRatio = 0.85f, stiffness = Spring.StiffnessMediumLow))
              leaving = false
            }
          },
        )
        .pointerInput(row.id) {
          awaitPointerEventScope {
            while (true) {
              val ev = awaitPointerEvent(PointerEventPass.Initial)
              if (ev.type == PointerEventType.Press) {
                com.echomail.android.data.ThreadPrefetcher.touch(row.id)
              }
            }
          }
        }
        .combinedClickable(
          interactionSource = remember { MutableInteractionSource() },
          indication = null,
          onClick = { if (selMode) { haptic(Haptic.Select); onSelect() } else onOpen() },
          onLongClick = { haptic(Haptic.LongPress); onSelect() },
        )
        .padding(horizontal = 12.dp, vertical = 10.dp),
      horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
      RowBody(row, box, selMode, selected, sub)
    }
  }
}

@Composable
private fun androidx.compose.foundation.layout.RowScope.RowBody(row: SyncRow, box: Place, selMode: Boolean, selected: Boolean, sub: String?) {
  val p = c
  val unread = row.unread
  Box(Modifier.width(18.dp).padding(top = 6.dp), contentAlignment = Alignment.TopCenter) {
    if (selMode) {
      val shape = CircleShape
      Box(
        Modifier.offset(y = (-4).dp).size(20.dp).clip(shape).background(if (selected) p.ink else p.base).border(1.5.dp, if (selected) p.ink else p.edge, shape),
        contentAlignment = Alignment.Center,
      ) { if (selected) Icon(R.drawable.ic_check, 14.dp, p.onPrimary) }
    } else {
      Glyph(row.kind, unread, 8.dp, dashed = row.folder == "screener")
    }
  }
  Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
      T(row.from, Modifier.weight(1f, fill = false), size = 15f, weight = if (unread) W.Semi else W.Medium, color = if (unread) p.ink else p.inkSoft, lines = 1)
      if (row.messageCount > 1) T("${row.messageCount}", size = 11.5f, mono = true, color = p.inkFaint)
      Spacer(Modifier.weight(1f))
      if (row.bounced) T("bounced", size = 11f, mono = true, color = p.ink)
      if (row.starred) Icon(R.drawable.ic_pin, 14.dp, p.inkFaint)
      if (row.attachmentCount > 0) Icon(R.drawable.ic_attach, 14.dp, p.inkFaint)
      val ts = if (box == Place.Sent && row.sentAt > 0) row.sentAt else if (box == Place.Snoozed) row.snoozedUntil ?: row.lastMessageAt else row.lastMessageAt
      val timeText = remember(sub, ts) { sub ?: shortTime(ts) }
      T(
        timeText,
        size = 11.5f, mono = true, color = if (unread) p.inkSoft else p.inkFaint, lines = 1,
      )
    }
    val subjectLine = remember(row.subject, row.snippet, unread, p) {
      buildAnnotatedString {
        withStyle(SpanStyle(color = if (unread) p.ink else p.inkSoft, fontWeight = if (unread) FontWeight.Medium else FontWeight.Normal)) { append(row.subject.ifBlank { "(no subject)" }) }
        if (row.snippet.isNotBlank()) withStyle(SpanStyle(color = p.inkFaint)) { append("  " + row.snippet) }
      }
    }
    T(
      subjectLine,
      size = 14f,
      lines = 1,
      lineHeight = 20f,
    )
    val h = row.highlight
    if (h != null) {
      Row(Modifier.padding(top = 4.dp)) {
        Row(
          Modifier.height(24.dp).clip(RoundedCornerShape(12.dp)).background(if (selected) p.raised else p.lift).border(1.dp, p.line, RoundedCornerShape(12.dp)).padding(horizontal = 10.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(7.dp),
        ) {
          Glyph(Kind.Record, true, 6.dp)
          T(h.label ?: h.title ?: "Booking", size = 11f, mono = true, color = p.inkSoft, lines = 1)
        }
      }
    }
  }
}

/** Your own lanes, per place, kept on the phone. */
object SwipePrefs {
  /** What a lane can be set to. */
  val choices = listOf(Act.Done, Act.Pin, Act.Later, Act.Aside, Act.Snooze, Act.Inbox, Act.Read, Act.Trash, Act.Spam)

  var version by androidx.compose.runtime.mutableIntStateOf(0)
    private set

  private val cache = HashMap<Place, List<Act>>()
  private val loaded = HashSet<Place>()

  fun get(box: Place): List<Act>? {
    version
    if (box in loaded) return cache[box]
    val raw = com.echomail.android.data.Prefs.string("swipes-${box.key}")
    val parsed = raw?.split(',')?.mapNotNull { n -> Act.entries.firstOrNull { it.name == n } }?.takeIf { it.size == 4 }
    loaded.add(box)
    if (parsed != null) cache[box] = parsed else cache.remove(box)
    return parsed
  }

  fun set(box: Place, lanes: List<Act>) {
    com.echomail.android.data.Prefs.putString("swipes-${box.key}", lanes.joinToString(",") { it.name })
    loaded.add(box)
    cache[box] = lanes
    version++
  }

  fun reset(box: Place) {
    com.echomail.android.data.Prefs.putString("swipes-${box.key}", null)
    loaded.add(box)
    cache.remove(box)
    version++
  }
}
