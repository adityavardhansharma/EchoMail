package com.echomail.android.ui

import androidx.activity.compose.BackHandler
import androidx.annotation.DrawableRes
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
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import com.echomail.android.R
import kotlinx.coroutines.launch

// ---------------- the dock ----------------

/** [lit] fills the button white (ink): the action a gesture is about to do, like Done while a card is dragged right. */
data class DockItem(@DrawableRes val icon: Int, val label: String, val active: Boolean = false, val dot: Boolean = false, val lit: Boolean = false, val onClick: () -> Unit)

/** What the dock shows for a page. [key] decides when the dock's content changes (and animates). */
data class DockSpec(val key: String, val items: List<DockItem>, @DrawableRes val circle: Int? = null, val onCircle: (() -> Unit)? = null)

class ShellState {
  internal val docks = mutableStateMapOf<Long, DockSpec?>()
  /** The places panel above the dock. */
  var panel by mutableStateOf(false)
  /** Lift for the echo strip when something sits above the dock (Catch up's snooze tray). */
  var echoLift by mutableStateOf(0.dp)
}

val LocalShell = staticCompositionLocalOf { ShellState() }

/** Sets the dock for the calling page. Pages without a call get no dock. */
@Composable
fun ProvideDock(spec: DockSpec?) {
  val id = LocalEntry.current
  val shell = LocalShell.current
  SideEffect { shell.docks[id] = spec }
  DisposableEffect(id) { onDispose { shell.docks.remove(id) } }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun BoxScope.DockHost(nav: Nav, shell: ShellState) {
  val topEntry = nav.top
  val rawSpec = shell.docks[topEntry.id]
  // Avoid Frame-0 exit/re-enter flicker while a newly pushed page's ProvideDock SideEffect commits.
  var lastSpec by remember { mutableStateOf<DockSpec?>(null) }
  val spec = when {
    rawSpec != null -> rawSpec.also { lastSpec = it }
    !topEntry.settled -> lastSpec
    else -> null.also { lastSpec = null }
  }
  val ime = WindowInsets.isImeVisible
  AnimatedVisibility(
    visible = spec != null && !ime,
    modifier = Modifier.align(Alignment.BottomCenter),
    enter = slideInVertically(tween(320, easing = Emphasized)) { it * 2 } + fadeIn(tween(200)),
    exit = slideOutVertically(tween(220, easing = EmphasizedAccel)) { it * 2 } + fadeOut(tween(160)),
  ) {
    val current = spec ?: return@AnimatedVisibility
    DockBar(current)
  }
}

@Composable
private fun DockBar(spec: DockSpec) {
  val p = c
  Row(
    Modifier.navigationBarsPadding().padding(start = 16.dp, end = 16.dp, bottom = 16.dp).fillMaxWidth(),
    horizontalArrangement = Arrangement.spacedBy(10.dp),
  ) {
    Box(
      Modifier
        .weight(1f)
        .height(60.dp)
        .softShadow(18.dp, RoundedCornerShape(30.dp), p)
        .kc(RoundedCornerShape(30.dp), p)
        .padding(5.dp),
    ) {
      AnimatedContent(
        targetState = spec,
        contentKey = { it.key },
        transitionSpec = {
          (fadeIn(tween(220, 60)) + scaleIn(tween(260, easing = Emphasized), initialScale = 0.92f))
            .togetherWith(fadeOut(tween(120)) + scaleOut(tween(160), targetScale = 0.96f))
        },
        label = "dock",
      ) { s ->
        Row(Modifier.fillMaxSize(), horizontalArrangement = Arrangement.spacedBy(2.dp), verticalAlignment = Alignment.CenterVertically) {
          s.items.forEach { DockButton(it) }
        }
      }
    }
    val circle = spec.circle
    if (circle != null) {
      AnimatedContent(targetState = circle, transitionSpec = { fadeIn(tween(180)).togetherWith(fadeOut(tween(120))) }, label = "circle") { icon ->
        Box(
          Modifier
            .size(60.dp)
            .softShadow(18.dp, CircleShape, p)
            .clip(CircleShape)
            .background(Brush.verticalGradient(listOf(p.primaryTop, p.primary)))
            .press(scaleTo = 0.92f) { haptic(Haptic.Select); spec.onCircle?.invoke() },
          contentAlignment = Alignment.Center,
        ) { Icon(icon, 24.dp, p.onPrimary) }
      }
    }
  }
}

@Composable
private fun androidx.compose.foundation.layout.RowScope.DockButton(item: DockItem) {
  val p = c
  val bgAlpha by animateFloatAsState(if (item.active || item.lit) 1f else 0f, tween(160), label = "a")
  val bg by androidx.compose.animation.animateColorAsState(if (item.lit) p.ink else p.key, tween(140), label = "bg")
  val fg by androidx.compose.animation.animateColorAsState(if (item.lit) p.onPrimary else if (item.active) p.ink else p.inkSoft, tween(140), label = "fg")
  val pop by animateFloatAsState(if (item.lit) 1.06f else 1f, spring(dampingRatio = 0.5f, stiffness = Spring.StiffnessMedium), label = "pop")
  Box(
    Modifier
      .weight(1f)
      .height(48.dp)
      .graphicsLayer { scaleX = pop; scaleY = pop }
      .clip(RoundedCornerShape(24.dp))
      .background(bg.copy(alpha = bgAlpha))
      .border(1.dp, (if (item.lit) p.ink else p.edge).copy(alpha = bgAlpha), RoundedCornerShape(24.dp))
      .press(scaleTo = 0.9f) { haptic(Haptic.Select); item.onClick() },
    contentAlignment = Alignment.Center,
  ) {
    Icon(item.icon, 22.dp, fg)
    if (item.dot) Box(Modifier.align(Alignment.TopEnd).offset(x = (-14).dp, y = 10.dp).size(7.dp).clip(CircleShape).background(p.ink))
  }
}

// ---------------- the echo ----------------

/** The echo strip: rises above the dock for 4 s and never covers it, so switching place is never blocked. */
@Composable
fun BoxScope.EchoStrip(nav: Nav, shell: ShellState) {
  val p = c
  val line by Echo.current.collectAsState()
  val dockShown = shell.docks[nav.top.id] != null || !nav.top.settled
  val lift = shell.echoLift
  AnimatedContent(
    targetState = line,
    contentKey = { it?.id },
    modifier = Modifier.align(Alignment.BottomStart).navigationBarsPadding().padding(start = 16.dp, end = 86.dp, bottom = (if (dockShown) 86.dp else 16.dp) + lift),
    transitionSpec = {
      (fadeIn(tween(180)) + slideInVertically(tween(260, easing = Emphasized)) { it / 3 }).togetherWith(fadeOut(tween(140)))
    },
    label = "echo",
  ) { e ->
    if (e == null) {
      Spacer(Modifier.height(44.dp))
      return@AnimatedContent
    }
    Row(
      Modifier
        .fillMaxWidth()
        .height(44.dp)
        .softShadow(14.dp, RoundedCornerShape(22.dp), p)
        .kc(RoundedCornerShape(22.dp), p)
        .padding(start = 16.dp, end = 4.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Box(Modifier.size(5.dp).clip(CircleShape).background(p.ink))
      T(
        buildAnnotatedString {
          withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(e.text) }
          if (e.sub != null) withStyle(SpanStyle(color = p.inkFaint)) { append("  " + e.sub) }
        },
        Modifier.weight(1f),
        size = 13.5f,
        lines = 1,
      )
      val undo = e.undo
      if (undo != null) {
        Row(
          Modifier.height(36.dp).clip(RoundedCornerShape(18.dp)).background(p.base).border(1.dp, p.line, RoundedCornerShape(18.dp)).press { haptic(Haptic.Back); com.echomail.android.data.Lessons.hit("undo"); undo() }.padding(horizontal = 14.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Icon(R.drawable.ic_undo, 15.dp)
          T("Undo", size = 13f, weight = W.Semi)
        }
      }
    }
  }
}

// ---------------- sheets ----------------

/**
 * A bottom sheet in its own window (so it sits over the dock and the keyboard pushes it up). The scrim fades,
 * the sheet springs up, drags down to close, and leaves with a short slide instead of vanishing.
 */
@Composable
fun Sheet(visible: Boolean, onDismiss: () -> Unit, title: String? = null, scroll: Boolean = false, content: @Composable ColumnScope.() -> Unit) {
  var mounted by remember { mutableStateOf(false) }
  if (visible) mounted = true
  if (!mounted) return
  val p = c
  val scope = rememberCoroutineScope()
  val y = remember { Animatable(1f) }
  val scrim = remember { Animatable(0f) }
  val density = LocalDensity.current
  var heightPx by remember { mutableStateOf(1f) }
  LaunchedEffect(visible) {
    if (visible) {
      launch { scrim.animateTo(1f, tween(220)) }
      y.animateTo(0f, spring(dampingRatio = 0.86f, stiffness = Spring.StiffnessMediumLow))
    } else {
      launch { scrim.animateTo(0f, tween(180)) }
      y.animateTo(1f, tween(200, easing = EmphasizedAccel))
      mounted = false
    }
  }
  // The sheet is drawn by the shell's sheet layer, in the app's own window: the gesture bar and keyboard
  // insets are the same ones the dock uses, so every sheet clears them. (Dialog windows didn't report them.)
  val slot = remember { SheetSlot() }
  slot.content = {
    BackHandler(enabled = visible) { onDismiss() }
    Box(Modifier.fillMaxSize()) {
      Box(
        Modifier
          .fillMaxSize()
          .graphicsLayer { alpha = scrim.value }
          .background(p.overlay)
          .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { onDismiss() },
      )
      // Inside the status bar, the gesture bar and the keyboard; the scrim above still covers everything.
      Box(Modifier.fillMaxSize().statusBarsPadding().windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime))) {
      Column(
        Modifier
          .align(Alignment.BottomCenter)
          .padding(8.dp)
          .fillMaxWidth()
          .graphicsLayer {
            heightPx = size.height.coerceAtLeast(1f)
            translationY = y.value * (size.height + with(density) { 40.dp.toPx() })
          }
          .softShadow(30.dp, RoundedCornerShape(30.dp), p)
          .kc(RoundedCornerShape(30.dp), p)
          .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {}
          .pointerInput(Unit) {
            detectVerticalDragGestures(
              onDragEnd = {
                if (y.value > 0.25f) onDismiss() else scope.launch { y.animateTo(0f, spring(dampingRatio = 0.8f)) }
              },
            ) { _, dy -> scope.launch { y.snapTo((y.value + dy / heightPx).coerceAtLeast(0f)) } }
          }
          .padding(start = 8.dp, end = 8.dp, top = 8.dp, bottom = 14.dp),
      ) {
        Box(Modifier.align(Alignment.CenterHorizontally).padding(top = 4.dp, bottom = 10.dp).size(36.dp, 4.dp).clip(RoundedCornerShape(2.dp)).background(p.edge))
        if (title != null) T(title, Modifier.padding(start = 14.dp, end = 14.dp, bottom = 10.dp), size = 17f, weight = W.Semi)
        if (scroll) Column(Modifier.verticalScroll(rememberScrollState()).weight(1f, fill = false)) { content() } else content()
      }
      }
    }
  }
  DisposableEffect(slot) {
    SheetLayer.slots.add(slot)
    onDispose { SheetLayer.slots.remove(slot) }
  }
}

/** One open sheet: what to draw. */
class SheetSlot {
  var content: (@Composable () -> Unit)? by mutableStateOf(null)
}

/** The sheets that are open, drawn by the shell above the dock and the echo. */
object SheetLayer {
  val slots = androidx.compose.runtime.mutableStateListOf<SheetSlot>()
}

/** Where sheets are drawn: last in the shell, so they cover the pages, the dock and the echo strip. */
@Composable
fun SheetLayerHost() {
  SheetLayer.slots.forEach { slot -> androidx.compose.runtime.key(slot) { slot.content?.invoke() } }
}

/** A row in a sheet: icon, label, a mono detail on the right. */
@Composable
fun SheetRow(label: String, @DrawableRes icon: Int? = null, detail: String? = null, selected: Boolean = false, faint: Boolean = false, onClick: () -> Unit) {
  val p = c
  Row(
    Modifier
      .fillMaxWidth()
      .height(52.dp)
      .clip(RoundedCornerShape(16.dp))
      .background(if (selected) p.lift else p.raised)
      .press(scaleTo = 0.98f, onClick = onClick)
      .padding(horizontal = 14.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(14.dp),
  ) {
    if (icon != null) Icon(icon, 20.dp, p.inkSoft)
    T(label, Modifier.weight(1f), size = 15f, color = if (faint) p.inkSoft else p.ink, lines = 1)
    if (detail != null) T(detail, size = 12f, mono = true, color = p.inkFaint, lines = 1)
  }
}

/** A sheet asking to confirm something that can't be undone. */
@Composable
fun ConfirmSheet(visible: Boolean, title: String, text: String, confirm: String, onConfirm: () -> Unit, onDismiss: () -> Unit) {
  Sheet(visible, onDismiss) {
    Column(Modifier.padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
      T(title, size = 20f, weight = W.Semi)
      T(text, size = 14f, color = c.inkSoft, lineHeight = 21f)
      Spacer(Modifier.height(6.dp))
      Button(confirm, Modifier.fillMaxWidth()) { onConfirm() }
      Button("Cancel", Modifier.fillMaxWidth(), kind = Btn.Ghost) { onDismiss() }
    }
  }
}

/** Page frame: status-bar space, the page, and room at the bottom so the dock never covers the last row. */
@Composable
fun Page(content: @Composable ColumnScope.() -> Unit) {
  Column(Modifier.fillMaxSize().statusBarsPadding()) { content() }
}

/** Space a scrolling page leaves under its content for the dock. */
val DockClearance = 130.dp

@Composable
fun BackTo(enabled: Boolean, onBack: () -> Unit) = BackHandler(enabled, onBack)

