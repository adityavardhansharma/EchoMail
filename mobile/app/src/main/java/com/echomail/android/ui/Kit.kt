package com.echomail.android.ui

import androidx.annotation.DrawableRes
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.composed
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.ui.draw.scale
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.echomail.android.R
import com.echomail.android.data.Kind

// ---------------- icons and category shapes ----------------

@Composable
fun Icon(@DrawableRes id: Int, size: Dp = 20.dp, tint: Color = c.ink, modifier: Modifier = Modifier) {
  Image(painterResource(id), contentDescription = null, modifier = modifier.size(size), colorFilter = ColorFilter.tint(tint))
}

/** Shape is category: circle people, diamond newsletters, square records, triangle updates. Bright = unread. */
@Composable
fun Glyph(kind: Kind, on: Boolean, size: Dp = 8.dp, dashed: Boolean = false, modifier: Modifier = Modifier) {
  val ink = c.ink
  val faint = c.inkFaint
  val soft = c.inkSoft
  if (dashed) {
    Canvas(modifier.size(size + 2.dp)) {
      drawCircle(soft, radius = this.size.minDimension / 2 - 1.dp.toPx(), style = Stroke(1.5.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(2.5f.dp.toPx(), 2f.dp.toPx()))))
    }
    return
  }
  val color = if (on) ink else faint.copy(alpha = 0.7f)
  val triPath = if (kind == Kind.Update) remember { androidx.compose.ui.graphics.Path() } else null
  Canvas(modifier.size(size)) {
    val s = this.size.minDimension
    when (kind) {
      Kind.Person -> drawCircle(color, radius = s / 2)
      Kind.Record -> drawRoundRect(color, cornerRadius = CornerRadius(s * 0.2f))
      Kind.Newsletter -> rotate(45f) {
        val inset = s * 0.16f
        drawRoundRect(color, topLeft = Offset(inset, inset), size = Size(s - 2 * inset, s - 2 * inset), cornerRadius = CornerRadius(s * 0.12f))
      }
      Kind.Update -> {
        val p = triPath!!.apply {
          reset()
          moveTo(s / 2, s * 0.05f); lineTo(s * 0.97f, s * 0.92f); lineTo(s * 0.03f, s * 0.92f); close()
        }
        drawPath(p, color)
      }
    }
  }
}


// ---------------- press feedback ----------------

/** Tap with the app's press feel: a quick dip in scale instead of a ripple, plus a light tick. */
fun Modifier.press(enabled: Boolean = true, scaleTo: Float = 0.96f, haptic: Boolean = false, onClick: () -> Unit): Modifier = composedPress(enabled, scaleTo, haptic, onClick)

@Composable
private fun pressScale(source: MutableInteractionSource, scaleTo: Float): Float {
  val pressed by source.collectIsPressedAsState()
  return animateFloatAsState(if (pressed) scaleTo else 1f, spring(dampingRatio = 0.6f, stiffness = Spring.StiffnessMedium), label = "press").value
}

private fun Modifier.composedPress(enabled: Boolean, scaleTo: Float, haptic: Boolean, onClick: () -> Unit): Modifier = composed {
  val source = remember { MutableInteractionSource() }
  val s = pressScale(source, scaleTo)
  Modifier
    .scale(s)
    .clickable(interactionSource = source, indication = null, enabled = enabled, role = Role.Button) {
      if (haptic) haptic(Haptic.Select)
      onClick()
    }
}

// ---------------- surfaces ----------------

/** The canvas's "kc" surface: flat raised with one hairline. */
fun Modifier.kc(shape: Shape, palette: Palette): Modifier = clip(shape).background(palette.raised).border(1.dp, palette.line, shape)

@Composable
fun RoundButton(@DrawableRes icon: Int, size: Dp = 44.dp, onClick: () -> Unit) {
  Box(Modifier.size(size).kc(CircleShape, c).press(onClick = onClick), contentAlignment = Alignment.Center) {
    Icon(icon, 20.dp)
  }
}

enum class Btn { Primary, Secondary, Ghost }

@Composable
fun Button(
  text: String,
  modifier: Modifier = Modifier,
  kind: Btn = Btn.Primary,
  @DrawableRes icon: Int? = null,
  busy: Boolean = false,
  enabled: Boolean = true,
  height: Dp = 52.dp,
  onClick: () -> Unit,
) {
  val p = c
  val shape = RoundedCornerShape(height / 2)
  val fg = when (kind) { Btn.Primary -> p.onPrimary; Btn.Secondary -> p.ink; Btn.Ghost -> p.inkSoft }
  val bg = when (kind) {
    Btn.Primary -> Modifier.clip(shape).background(Brush.verticalGradient(listOf(p.primaryTop, p.primary)))
    Btn.Secondary -> Modifier.kc(shape, p)
    Btn.Ghost -> Modifier.clip(shape)
  }
  Row(
    modifier
      .height(height)
      .then(bg)
      .press(enabled = enabled && !busy, onClick = onClick)
      .padding(horizontal = 20.dp)
      .let { if (!enabled) it.then(Modifier.alphaOf(0.45f)) else it },
    horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    if (busy) Spinner(16.dp, fg) else if (icon != null) Icon(icon, 18.dp, fg)
    T(text, size = if (height < 44.dp) 13f else 15f, weight = if (kind == Btn.Ghost) W.Medium else W.Semi, color = fg, lines = 1)
  }
}

fun Modifier.alphaOf(a: Float) = this.graphicsLayer { alpha = a }

/** A small pill button, like "Shuffle" or "Done" in sheets. */
@Composable
fun Pill(text: String, @DrawableRes icon: Int? = null, height: Dp = 36.dp, onClick: () -> Unit) {
  Row(
    Modifier.height(height).kc(RoundedCornerShape(height / 2), c).press(onClick = onClick).padding(start = if (icon != null) 10.dp else 14.dp, end = 14.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    if (icon != null) Icon(icon, 16.dp)
    T(text, size = 13f, weight = W.Medium, lines = 1)
  }
}

@Composable
fun Spinner(size: Dp = 18.dp, color: Color = c.inkSoft) {
  val t = androidx.compose.animation.core.rememberInfiniteTransition(label = "spin")
  val a by t.animateFloat(0f, 360f, androidx.compose.animation.core.infiniteRepeatable(androidx.compose.animation.core.tween(900, easing = androidx.compose.animation.core.LinearEasing)), label = "a")
  Canvas(Modifier.size(size)) {
    drawArc(color, startAngle = a, sweepAngle = 270f, useCenter = false, style = Stroke(1.75.dp.toPx(), cap = androidx.compose.ui.graphics.StrokeCap.Round))
  }
}

// ---------------- fields ----------------

/** A labelled field. Labels sit above fields, never as placeholders. Passwords are real password fields. */
@Composable
fun Field(
  label: String?,
  value: String,
  onChange: (String) -> Unit,
  modifier: Modifier = Modifier,
  placeholder: String = "",
  password: Boolean = false,
  mono: Boolean = false,
  error: String? = null,
  hint: String? = null,
  keyboard: KeyboardType = KeyboardType.Text,
  ime: ImeAction = ImeAction.Next,
  onDone: (() -> Unit)? = null,
  minLines: Int = 1,
  autoCaps: Boolean = false,
  trailing: (@Composable () -> Unit)? = null,
) {
  val p = c
  var focused by remember { mutableStateOf(false) }
  var reveal by remember { mutableStateOf(false) }
  val border by animateColorAsState(if (error != null) p.ink else if (focused) p.inkFaint else p.edge, label = "b")
  val ring by animateDpAsState(if (focused) 3.dp else 0.dp, label = "r")
  Column(modifier, verticalArrangement = Arrangement.spacedBy(7.dp)) {
    if (label != null) T(label, size = 12.5f, weight = W.Medium, color = p.inkSoft)
    val shape = RoundedCornerShape(14.dp)
    Row(
      Modifier
        .fillMaxWidth()
        .border(ring, p.line, RoundedCornerShape(17.dp))
        .padding(ring)
        .clip(shape)
        .background(p.well)
        .border(if (error != null) 2.dp else 1.dp, border, shape)
        .heightIn(min = if (minLines > 1) (minLines * 24 + 24).dp else 50.dp)
        .padding(start = 14.dp, end = if (trailing != null || password) 6.dp else 14.dp),
      verticalAlignment = if (minLines > 1) Alignment.Top else Alignment.CenterVertically,
    ) {
      Box(Modifier.weight(1f).padding(vertical = 13.dp)) {
        if (value.isEmpty() && placeholder.isNotEmpty()) T(placeholder, size = 15f, mono = mono, color = p.inkFaint, lines = 1)
        BasicTextField(
          value = value,
          onValueChange = onChange,
          modifier = Modifier.fillMaxWidth().onFocusChanged { focused = it.isFocused },
          textStyle = textStyle(15f, W.Regular, mono, p.ink),
          cursorBrush = SolidColor(p.ink),
          singleLine = minLines <= 1,
          minLines = minLines,
          visualTransformation = if (password && !reveal) PasswordVisualTransformation('•') else VisualTransformation.None,
          keyboardOptions = KeyboardOptions(
            capitalization = if (autoCaps) KeyboardCapitalization.Sentences else KeyboardCapitalization.None,
            autoCorrectEnabled = !password && !mono && keyboard == KeyboardType.Text,
            keyboardType = if (password) KeyboardType.Password else keyboard,
            imeAction = ime,
          ),
          keyboardActions = KeyboardActions(onDone = { onDone?.invoke() }, onGo = { onDone?.invoke() }, onSend = { onDone?.invoke() }),
        )
      }
      if (password) {
        Box(Modifier.size(38.dp).clip(CircleShape).press { reveal = !reveal }, contentAlignment = Alignment.Center) {
          Icon(if (reveal) R.drawable.ic_eyeoff else R.drawable.ic_lock, 18.dp, p.inkFaint)
        }
      }
      trailing?.invoke()
    }
    if (error != null) T(error, size = 12.5f, color = p.ink, lineHeight = 18f)
    else if (hint != null) T(hint, size = 12.5f, color = p.inkSoft, lineHeight = 18f)
  }
}

/** A bare field for compose rows and search: no box, just text. */
@Composable
fun BareField(
  value: String,
  onChange: (String) -> Unit,
  placeholder: String,
  modifier: Modifier = Modifier,
  size: Float = 15f,
  weight: W = W.Regular,
  mono: Boolean = false,
  singleLine: Boolean = true,
  keyboard: KeyboardType = KeyboardType.Text,
  ime: ImeAction = ImeAction.Next,
  caps: Boolean = false,
  onDone: (() -> Unit)? = null,
) {
  val p = c
  Box(modifier) {
    if (value.isEmpty()) T(placeholder, size = size, weight = weight, mono = mono, color = p.inkFaint, lines = 1)
    BasicTextField(
      value = value,
      onValueChange = onChange,
      modifier = Modifier.fillMaxWidth(),
      textStyle = textStyle(size, weight, mono, p.ink, lineHeight = if (singleLine) null else 24f),
      cursorBrush = SolidColor(p.ink),
      singleLine = singleLine,
      keyboardOptions = KeyboardOptions(
        capitalization = if (caps) KeyboardCapitalization.Sentences else KeyboardCapitalization.None,
        keyboardType = keyboard,
        imeAction = ime,
        autoCorrectEnabled = keyboard == KeyboardType.Text,
      ),
      keyboardActions = KeyboardActions(onDone = { onDone?.invoke() }, onSearch = { onDone?.invoke() }, onGo = { onDone?.invoke() }),
    )
  }
}

// ---------------- toggles and choices ----------------

/** The canvas switch: 42×24, ink when on. */
@Composable
fun Switch(on: Boolean, onChange: (Boolean) -> Unit, enabled: Boolean = true) {
  val p = c
  val x by animateDpAsState(if (on) 21.dp else 3.dp, spring(dampingRatio = 0.7f, stiffness = Spring.StiffnessMediumLow), label = "x")
  val track by animateColorAsState(if (on) p.ink else p.edge, label = "t")
  val knob by animateColorAsState(if (on) p.base else p.inkSoft, label = "k")
  Box(
    Modifier
      .size(42.dp, 24.dp)
      .clip(RoundedCornerShape(12.dp))
      .background(track)
      .alphaOf(if (enabled) 1f else 0.45f)
      .clickable(enabled = enabled, indication = null, interactionSource = remember { MutableInteractionSource() }, role = Role.Switch) {
        haptic(if (on) Haptic.ToggleOff else Haptic.ToggleOn)
        onChange(!on)
      },
  ) {
    Box(Modifier.offset(x = x, y = 3.dp).size(18.dp).clip(CircleShape).background(knob))
  }
}

/** A segmented choice in a well, the selected one raised (canvas: View picker). */
@Composable
fun <T> Segments(options: List<Pair<T, String>>, selected: T, onSelect: (T) -> Unit, modifier: Modifier = Modifier) {
  val p = c
  Row(modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(p.well).padding(4.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
    options.forEach { (v, label) ->
      val on = v == selected
      Box(
        Modifier
          .weight(1f)
          .height(36.dp)
          .then(if (on) Modifier.kc(RoundedCornerShape(10.dp), p) else Modifier.clip(RoundedCornerShape(10.dp)))
          .press { if (!on) { haptic(Haptic.Select); onSelect(v) } },
        contentAlignment = Alignment.Center,
      ) {
        T(label, size = 13f, weight = if (on) W.Medium else W.Regular, color = if (on) p.ink else p.inkSoft, lines = 1)
      }
    }
  }
}

@Composable
fun Chip(text: String, on: Boolean = false, mono: Boolean = false, height: Dp = 32.dp, onClick: (() -> Unit)? = null) {
  val p = c
  val shape = RoundedCornerShape(height / 2)
  Box(
    Modifier
      .height(height)
      .clip(shape)
      .background(if (on) p.ink else p.lift)
      .let { if (onClick != null) it.press(onClick = onClick) else it }
      .padding(horizontal = 13.dp),
    contentAlignment = Alignment.Center,
  ) {
    T(text, size = if (mono) 12f else 13f, mono = mono, color = if (on) p.onPrimary else p.inkSoft, lines = 1)
  }
}

// ---------------- layout pieces ----------------

/** A mono caption above a group of rows. */
@Composable
fun Caption(text: String, modifier: Modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = 16.dp, bottom = 4.dp)) {
  T(text, modifier, size = 11.5f, mono = true, color = c.inkFaint)
}

/** The page title of a place or tool: 30/36 semibold with a mono line under it. */
@Composable
fun PageHeader(title: String, sub: String?, modifier: Modifier = Modifier, trailing: @Composable RowScope.() -> Unit = {}) {
  Row(modifier.fillMaxWidth().padding(start = 20.dp, end = 16.dp, top = 8.dp, bottom = 10.dp), verticalAlignment = Alignment.Top) {
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
      T(title, size = 30f, weight = W.Semi, lineHeight = 36f, lines = 1)
      if (sub != null) T(sub, size = 11.5f, mono = true, color = c.inkFaint, lines = 1)
    }
    trailing()
  }
}

/** A small top bar: a round back button, an optional title, and room on the right. */
@Composable
fun TopBar(@DrawableRes icon: Int = R.drawable.ic_back, title: String? = null, sub: String? = null, onBack: () -> Unit, trailing: @Composable RowScope.() -> Unit = {}) {
  Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
    RoundButton(icon, onClick = onBack)
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
      if (title != null) T(title, size = 17f, weight = W.Semi, lines = 1)
      if (sub != null) T(sub, size = 11.5f, mono = true, color = c.inkFaint, lines = 1)
    }
    trailing()
  }
}

enum class Lead { Icon, Mono, Glyph, None }

/**
 * A tool row (canvas "trow"): a round lead, a title with a mono line under it, and on the right a switch,
 * a mono pill or a chevron.
 */
@Composable
fun ToolRow(
  title: String,
  sub: String? = null,
  @DrawableRes icon: Int? = null,
  mono: String? = null,
  glyph: Kind? = null,
  right: String? = null,
  rightStrong: Boolean = false,
  chevron: Boolean = false,
  switch: Boolean? = null,
  onSwitch: ((Boolean) -> Unit)? = null,
  bar: Float? = null,
  faded: Boolean = false,
  strike: Boolean = false,
  onLongClick: (() -> Unit)? = null,
  // Last, so a trailing lambda is the tap. (It was onLongClick: every ToolRow { ... } only answered a long press.)
  onClick: (() -> Unit)? = null,
) {
  val p = c
  Row(
    Modifier
      .fillMaxWidth()
      .heightIn(min = 64.dp)
      .let { m -> if (onClick != null || onLongClick != null) m.combinedPress(onClick, onLongClick) else m }
      .padding(horizontal = 20.dp, vertical = 10.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(14.dp),
  ) {
    when {
      icon != null -> Box(Modifier.size(40.dp).kc(CircleShape, p), contentAlignment = Alignment.Center) { Icon(icon, 18.dp, p.ink) }
      mono != null -> Box(Modifier.size(40.dp).kc(CircleShape, p), contentAlignment = Alignment.Center) { T(mono, size = 14f, weight = W.Semi, color = p.inkSoft) }
      glyph != null -> Box(Modifier.width(40.dp), contentAlignment = Alignment.Center) { Glyph(glyph, true, 9.dp) }
    }
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
      T(
        if (strike) title else title, size = 15f, weight = W.Medium, lines = 1,
        color = if (faded) p.inkFaint else p.ink,
      )
      if (sub != null) T(sub, size = 11.5f, mono = true, color = p.inkFaint, lines = 1)
      if (bar != null) {
        Box(Modifier.padding(top = 4.dp).fillMaxWidth().height(3.dp).clip(RoundedCornerShape(2.dp)).background(p.lift)) {
          Box(Modifier.fillMaxWidth(bar.coerceIn(0f, 1f)).height(3.dp).clip(RoundedCornerShape(2.dp)).background(p.inkSoft))
        }
      }
    }
    if (switch != null && onSwitch != null) Switch(switch, onSwitch)
    if (right != null) {
      Box(
        Modifier.height(24.dp).clip(RoundedCornerShape(12.dp)).then(if (rightStrong) Modifier.background(p.ink) else Modifier.border(1.dp, p.line, RoundedCornerShape(12.dp))).padding(horizontal = 9.dp),
        contentAlignment = Alignment.Center,
      ) { T(right, size = 11.5f, mono = true, color = if (rightStrong) p.onPrimary else p.inkSoft, lines = 1) }
    }
    if (chevron) Icon(R.drawable.ic_right, 16.dp, p.inkFaint)
  }
}

/** A row in a settings list: title and note on the left, a control on the right. */
@Composable
fun SettingRow(title: String, note: String? = null, onClick: (() -> Unit)? = null, control: @Composable () -> Unit = {}) {
  Row(
    Modifier
      .fillMaxWidth()
      .let { if (onClick != null) it.press(scaleTo = 0.99f, onClick = onClick) else it }
      .padding(horizontal = 20.dp, vertical = 14.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(16.dp),
  ) {
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
      T(title, size = 15f, weight = W.Medium)
      if (note != null) T(note, size = 12.5f, color = c.inkSoft, lineHeight = 18f)
    }
    control()
  }
}

/** A rounded group on raised: the canvas's settings and lessons card. */
@Composable
fun Card(modifier: Modifier = Modifier, padding: PaddingValues = PaddingValues(0.dp), content: @Composable () -> Unit) {
  Column(modifier.fillMaxWidth().kc(RoundedCornerShape(22.dp), c).padding(padding)) { content() }
}

@Composable
fun Hairline(modifier: Modifier = Modifier) {
  Box(modifier.fillMaxWidth().height(1.dp).background(c.line))
}

/** The empty state: three rings and a dot, a title and one line. */
@Composable
fun Empty(title: String, text: String, modifier: Modifier = Modifier, action: (@Composable () -> Unit)? = null) {
  val p = c
  Column(modifier.fillMaxWidth().padding(start = 40.dp, end = 40.dp, top = 100.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
    Rings(120.dp)
    T(title, size = 24f, weight = W.Semi, align = androidx.compose.ui.text.style.TextAlign.Center)
    T(text, size = 14f, color = p.inkSoft, lineHeight = 21f, align = androidx.compose.ui.text.style.TextAlign.Center)
    if (action != null) {
      Spacer(Modifier.height(6.dp))
      action()
    }
  }
}

@Composable
fun Rings(size: Dp) {
  val p = c
  Canvas(Modifier.size(size)) {
    val s = this.size.minDimension
    val k = s / 120f
    val st = Stroke(1.5.dp.toPx())
    drawCircle(p.line, 56 * k, style = st)
    drawCircle(p.edge, 38 * k, style = st)
    drawCircle(p.edge, 20 * k, style = st)
    drawCircle(p.ink, 5 * k)
  }
}

/** A dashed note box (canvas: tool note). */
@Composable
fun Note(text: String, action: String? = null, onAction: (() -> Unit)? = null) {
  val p = c
  val dash = PathEffect.dashPathEffect(floatArrayOf(10f, 8f))
  Row(
    Modifier
      .padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 10.dp)
      .fillMaxWidth()
      .drawDashed(p.edge, dash)
      .padding(horizontal = 16.dp, vertical = 14.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    T(text, Modifier.weight(1f), size = 13f, color = p.inkSoft, lineHeight = 19f)
    if (action != null && onAction != null) Pill(action, height = 34.dp, onClick = onAction)
  }
}

private fun Modifier.drawDashed(color: Color, effect: PathEffect) = drawBehind {
  drawRoundRect(color, cornerRadius = CornerRadius(16.dp.toPx()), style = Stroke(1.dp.toPx(), pathEffect = effect))
}

@OptIn(ExperimentalFoundationApi::class)
fun Modifier.combinedPress(onClick: (() -> Unit)?, onLongClick: (() -> Unit)?): Modifier = composed {
  val source = remember { MutableInteractionSource() }
  val pressed by source.collectIsPressedAsState()
  val bg by animateColorAsState(if (pressed) c.lift.copy(alpha = 0.6f) else Color.Transparent, label = "bg")
  Modifier
    .background(bg)
    .combinedClickable(
      interactionSource = source,
      indication = null,
      onLongClick = onLongClick?.let { l -> { haptic(Haptic.LongPress); l() } },
      onClick = { onClick?.invoke() },
    )
}

@Composable
fun BoxScope.Centered(content: @Composable () -> Unit) {
  Box(Modifier.align(Alignment.Center)) { content() }
}

/** Initials in a circle, for people. */
@Composable
fun Avatar(name: String, size: Dp = 36.dp) {
  val initial = name.trim().firstOrNull { it.isLetterOrDigit() }?.uppercaseChar()?.toString() ?: "·"
  Box(Modifier.size(size).clip(CircleShape).background(c.lift), contentAlignment = Alignment.Center) {
    T(initial, size = 14f, weight = W.Semi)
  }
}

fun Modifier.softShadow(radius: Dp, shape: Shape, palette: Palette) = this.shadow(radius, shape, clip = false, ambientColor = palette.shade, spotColor = palette.shade)
