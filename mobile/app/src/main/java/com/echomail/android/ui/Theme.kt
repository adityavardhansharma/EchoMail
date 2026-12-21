package com.echomail.android.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.Density
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import com.echomail.android.R

/** EchoMail's monochrome greys (the desktop tokens, and the canvas's), dark and light. */
@Immutable
data class Palette(
  val dark: Boolean,
  val page: Color,
  val base: Color,
  val raised: Color,
  val key: Color,
  val well: Color,
  val lift: Color,
  val line: Color,
  val edge: Color,
  val ink: Color,
  val inkSoft: Color,
  val inkFaint: Color,
  val primaryTop: Color,
  val primary: Color,
  val onPrimary: Color,
  val hl: Color,
  val shade: Color,
  val overlay: Color,
)

val DarkPalette = Palette(
  dark = true,
  page = Color(0xFF131315),
  base = Color(0xFF0B0B0C),
  raised = Color(0xFF19191C),
  key = Color(0xFF1F1F23),
  well = Color(0xFF0E0E10),
  lift = Color(0xFF26262B),
  line = Color(0xFF232327),
  edge = Color(0xFF33333A),
  ink = Color(0xFFEDEDEF),
  inkSoft = Color(0xFFA0A0A8),
  inkFaint = Color(0xFF7D7D86),
  primaryTop = Color(0xFFFFFFFF),
  primary = Color(0xFFD9D9DD),
  onPrimary = Color(0xFF0B0B0C),
  hl = Color(0x0DFFFFFF),
  shade = Color(0x73000000),
  overlay = Color(0x8C000000),
)

val LightPalette = Palette(
  dark = false,
  page = Color(0xFFF1F1F3),
  base = Color(0xFFFFFFFF),
  raised = Color(0xFFF7F7F8),
  key = Color(0xFFFFFFFF),
  well = Color(0xFFF4F4F6),
  lift = Color(0xFFECECEF),
  line = Color(0xFFE7E7EA),
  edge = Color(0xFFD3D3D8),
  ink = Color(0xFF111113),
  inkSoft = Color(0xFF55555C),
  inkFaint = Color(0xFF6E6E76),
  primaryTop = Color(0xFF2A2A2E),
  primary = Color(0xFF111113),
  onPrimary = Color(0xFFFFFFFF),
  hl = Color(0xB3FFFFFF),
  shade = Color(0x1F111113),
  overlay = Color(0x47111113),
)

val LocalPalette = staticCompositionLocalOf { DarkPalette }

/** The palette on screen, for work done ahead of a composition (building mail pages in the prefetcher). */
@Volatile
var currentPalette: Palette = DarkPalette
  private set

/** The current palette. */
val c: Palette @Composable get() = LocalPalette.current

val Geist = FontFamily(
  Font(R.font.geist_regular, FontWeight.Normal),
  Font(R.font.geist_medium, FontWeight.Medium),
  Font(R.font.geist_semibold, FontWeight.SemiBold),
)

val GeistMono = FontFamily(
  Font(R.font.geist_mono_regular, FontWeight.Normal),
  Font(R.font.geist_mono_medium, FontWeight.Medium),
)

@Composable
fun EchoTheme(content: @Composable () -> Unit) {
  val dark = when (Appearance.mode) { "light" -> false; "dark" -> true; else -> isSystemInDarkTheme() }
  val palette = if (dark) DarkPalette else LightPalette
  androidx.compose.runtime.SideEffect { currentPalette = palette }
  CompositionLocalProvider(LocalPalette provides palette) { ClampFontScale(content) }
}

/** System, light or dark, kept on the phone. */
object Appearance {
  var mode by androidx.compose.runtime.mutableStateOf(com.echomail.android.data.Prefs.string("appearance") ?: "system")
    private set

  fun set(m: String) {
    mode = m
    com.echomail.android.data.Prefs.putString("appearance", m)
  }
}

/**
 * Text follows the phone's font size, up to 115%. Past that the canvas layout (three-column lattices, a
 * 68 dp row, the dock) breaks: labels truncate and rows clip. Dialog windows get their own density, so sheets
 * call this too.
 */
@Composable
fun ClampFontScale(content: @Composable () -> Unit) {
  val d = LocalDensity.current
  if (d.fontScale <= MAX_FONT_SCALE) return content()
  CompositionLocalProvider(LocalDensity provides Density(d.density, MAX_FONT_SCALE), content = content)
}

private const val MAX_FONT_SCALE = 1.15f

enum class W(val weight: FontWeight) { Regular(FontWeight.Normal), Medium(FontWeight.Medium), Semi(FontWeight.SemiBold) }

/**
 * Text in the app's type: Geist, or Geist Mono for times, counts and addresses. Big titles get the canvas's
 * tighter tracking (-0.03em at 30, -0.02em at 22–26, -0.01em at 15–16).
 */
@Composable
fun T(
  text: String,
  modifier: Modifier = Modifier,
  size: Float = 15f,
  weight: W = W.Regular,
  mono: Boolean = false,
  color: Color = c.ink,
  lines: Int = Int.MAX_VALUE,
  align: TextAlign? = null,
  lineHeight: Float? = null,
  tracking: TextUnit? = null,
) {
  BasicText(
    text = text,
    modifier = modifier,
    style = textStyle(size, weight, mono, color, align, lineHeight, tracking),
    maxLines = lines,
    overflow = TextOverflow.Ellipsis,
  )
}

@Composable
fun T(
  text: AnnotatedString,
  modifier: Modifier = Modifier,
  size: Float = 15f,
  weight: W = W.Regular,
  mono: Boolean = false,
  color: Color = c.ink,
  lines: Int = Int.MAX_VALUE,
  align: TextAlign? = null,
  lineHeight: Float? = null,
) {
  BasicText(text = text, modifier = modifier, style = textStyle(size, weight, mono, color, align, lineHeight, null), maxLines = lines, overflow = TextOverflow.Ellipsis)
}

fun textStyle(size: Float, weight: W = W.Regular, mono: Boolean = false, color: Color, align: TextAlign? = null, lineHeight: Float? = null, tracking: TextUnit? = null) = TextStyle(
  fontFamily = if (mono) GeistMono else Geist,
  fontWeight = if (mono && weight == W.Semi) FontWeight.Medium else weight.weight,
  fontSize = size.sp,
  color = color,
  textAlign = align ?: TextAlign.Unspecified,
  lineHeight = lineHeight?.sp ?: TextUnit.Unspecified,
  letterSpacing = tracking ?: when {
    mono -> TextUnit.Unspecified
    size >= 28 -> (-0.03).em
    size >= 20 -> (-0.02).em
    size >= 15 -> (-0.01).em
    else -> TextUnit.Unspecified
  },
)
