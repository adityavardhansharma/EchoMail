package com.echomail.android.ui

import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import com.echomail.android.data.Box as Place
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** Every page the app can show. */
sealed interface Route {
  data class Main(val box: Place = Place.Inbox) : Route
  data class Thread(val id: String, val focus: Place? = null) : Route
  data class Compose(val mode: String = "new", val messageId: String? = null, val to: String? = null, val draftId: String? = null, val threadId: String? = null) : Route
  data class CatchUp(val set: String) : Route
  data class Tool(val tool: String, val arg: String? = null) : Route
  data object Lessons : Route
}

/** Material's emphasized easing: quick out of the gate, long gentle settle. */
val Emphasized = CubicBezierEasing(0.2f, 0f, 0f, 1f)
val EmphasizedAccel = CubicBezierEasing(0.3f, 0f, 0.8f, 0.15f)

class NavEntry(val route: Route, val id: Long, shown: Float) {
  /** 1 = on screen, 0 = off to the right. */
  val shown = Animatable(shown)
  /** True once the slide-in transition has settled (used to defer heavy WebView mounts off transition frames). */
  var settled by mutableStateOf(shown >= 1f)
  /** True only while the user is actively dragging a predictive-back gesture. */
  @Volatile var backGesture: Boolean = false
}

/**
 * The page stack. Pages slide in from the right over the one below, which eases back a little and dims;
 * Back reverses it, and on Android 14+ the page follows the back gesture before it commits.
 * Every page in the stack stays composed, so going back is instant and keeps its scroll and state.
 */
class Nav(start: Route) {
  private var seq = 0L
  val entries = mutableStateListOf(NavEntry(start, seq++, 1f))
  var leaving by mutableStateOf<NavEntry?>(null)
    private set
  internal lateinit var scope: CoroutineScope

  val top: NavEntry get() = entries.last()

  fun push(r: Route) {
    if (r is Route.Thread) com.echomail.android.data.OpenTiming.opened(r.id)
    if (leaving != null) leaving = null
    val e = NavEntry(r, seq++, 0f)
    entries.add(e)
    scope.launch {
      try {
        e.shown.animateTo(1f, tween(280, easing = Emphasized))
      } finally {
        e.settled = true
      }
    }
  }

  fun pop(): Boolean {
    if (entries.size <= 1) return false
    val e = entries.removeAt(entries.lastIndex)
    leaving = e
    scope.launch {
      e.shown.animateTo(0f, tween(220, easing = EmphasizedAccel))
      if (leaving === e) leaving = null
    }
    return true
  }

  /** Swaps the top page without a transition, like Focus mode moving to the next thread. */
  fun replace(r: Route) {
    if (r is Route.Thread) com.echomail.android.data.OpenTiming.opened(r.id)
    val e = NavEntry(r, seq++, 1f)
    entries[entries.lastIndex] = e
  }

  /** Back to the first page. */
  fun home() {
    while (entries.size > 2) entries.removeAt(entries.lastIndex - 1)
    pop()
  }

  fun resetTo(r: Route) {
    entries.clear()
    entries.add(NavEntry(r, seq++, 1f))
    leaving = null
  }
}

val LocalNav = staticCompositionLocalOf<Nav> { error("no nav") }
val LocalEntry = staticCompositionLocalOf<Long> { -1L }
/** True once the current page's slide-in animation has settled. */
val LocalNavSettled = compositionLocalOf { true }

/**
 * Whether the calling page is the one in front. Pages under it stay composed, so their own back handlers
 * must only listen while they're on top.
 */
@Composable
fun isTopPage(): Boolean = LocalNav.current.top.id == LocalEntry.current

@Composable
fun NavHost(nav: Nav, backEnabled: Boolean, page: @Composable (Route) -> Unit) {
  val scope = rememberCoroutineScope()
  nav.scope = scope
  val holder = rememberSaveableStateHolder()
  val p = c

  PredictiveBackHandler(enabled = backEnabled && nav.entries.size > 1) { events ->
    val top = nav.top
    try {
      events.collect { e ->
        top.backGesture = true
        top.shown.snapTo(1f - e.progress * 0.4f)
      }
      top.backGesture = false
      nav.pop()
    } catch (e: CancellationException) {
      top.backGesture = false
      scope.launch { top.shown.animateTo(1f, tween(220, easing = Emphasized)) }
      throw e
    }
  }

  BoxWithConstraints(Modifier.fillMaxSize().background(p.base)) {
    val w = with(LocalDensity.current) { maxWidth.toPx() }
    val leave = nav.leaving
    val entries = nav.entries
    val front: NavEntry = leave ?: entries.last()
    val under: NavEntry? = if (leave != null) entries.last() else entries.getOrNull(entries.lastIndex - 1)

    val all = if (leave != null) entries + leave else entries.toList()
    for (e in all) {
      key(e.id) {
        val isFront = e === front
        val isUnder = e === under
        Box(
          Modifier
            .fillMaxSize()
            .graphicsLayer {
              // Read Animatable.value strictly in the draw phase so transitions run at 120 fps with zero recomposition.
              val fs = front.shown.value
              val visible = isFront || (isUnder && fs < 1f)
              if (!visible) {
                alpha = 0f
                return@graphicsLayer
              }
              if (isFront && (entries.size > 1 || leave != null)) {
                val s = e.shown.value
                translationX = (1f - s) * w
                val gesture = e.backGesture && leave == null
                if (gesture) {
                  val k = (1f - s) / 0.4f
                  scaleX = 1f - 0.06f * k
                  scaleY = 1f - 0.06f * k
                  shape = RoundedCornerShape((28 * k).dp)
                  clip = true
                }
              } else if (isUnder) {
                translationX = -fs * w * 0.25f
              }
            }
            .background(p.base)
            .drawWithContent {
              drawContent()
              if (isUnder) {
                val fs = front.shown.value
                if (fs > 0f && fs < 1f) {
                  drawRect(Color.Black.copy(alpha = fs * 0.22f))
                }
              }
            },
        ) {
          CompositionLocalProvider(LocalEntry provides e.id, LocalNavSettled provides e.settled) {
            holder.SaveableStateProvider(e.id) { page(e.route) }
          }
        }
      }
    }
  }
}
