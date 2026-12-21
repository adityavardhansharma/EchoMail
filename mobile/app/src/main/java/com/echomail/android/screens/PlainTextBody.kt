package com.echomail.android.screens

import android.graphics.Typeface
import android.net.Uri
import android.text.style.QuoteSpan
import android.text.style.StyleSpan
import android.text.style.URLSpan
import android.text.style.UnderlineSpan
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.core.text.HtmlCompat
import com.echomail.android.ui.Palette
import com.echomail.android.ui.W
import com.echomail.android.ui.c
import com.echomail.android.ui.textStyle

private val PLAIN_LINK_RE = Regex("(https?://[^\\s<>\"'\\)]+|mailto:[^\\s<>\"'\\)]+)", RegexOption.IGNORE_CASE)
private val COMPLEX_HTML_RE = Regex(
  "<(?:table|img|style|svg|iframe|form|canvas|video|audio|hr)\\b|\\bbgcolor\\s*=" +
    // Outlook and Gmail write out the defaults on every paragraph ("border:none", "background:white"): not a design.
    "|background(?:-color)?\\s*:(?!\\s*(?:white|#fff(?:fff)?|transparent|none|inherit|initial|rgb\\(255, ?255, ?255\\))\\s*(?:!important\\s*)?[;\"'])" +
    "|border\\s*:(?!\\s*(?:none|0|medium none)(?:\\s+[\\w.]+)*\\s*[;\"'])",
  RegexOption.IGNORE_CASE,
)
private val STYLE_RE = Regex("<style\\b[^>]*>([\\s\\S]*?)</style\\s*>", RegexOption.IGNORE_CASE)
/** What a mail program puts in every message it writes, as opposed to a sender's own design. */
private val BOILERPLATE_RE = Regex("\\bMso|\\bmso-|gmail_|\\bP\\s*\\{\\s*margin-top:\\s*0", RegexOption.IGNORE_CASE)
private val HEAD_RE = Regex("<title\\b[\\s\\S]*?</title\\s*>|<head\\b[^>]*>|</head\\s*>|<meta\\b[^>]*>|<link\\b[^>]*>", RegexOption.IGNORE_CASE)

/**
 * Takes out what a mail program (Outlook, Gmail, Apple Mail) adds to a person's message that changes nothing about
 * how it reads. A style sheet with anything of the sender's own in it stays, and so does the web page it needs.
 */
fun withoutBoilerplate(html: String): String {
  val body = STYLE_RE.replace(html) {
    val css = it.groupValues[1]
    // Newsletters carry Outlook fixes next to their own design, so a background or a frame means it's a design.
    if (css.isBlank() || (BOILERPLATE_RE.containsMatchIn(css) && !COMPLEX_HTML_RE.containsMatchIn(css))) "" else it.value
  }
  return HEAD_RE.replace(body, "")
}

/**
 * True when an HTML email is simple rich text (paragraphs, bold/italic, links, lists, quotes) with no
 * tables, images, or CSS styling — safe to render natively in Compose in <2 ms without touching WebView.
 */
fun isSimpleHtml(html: String): Boolean = html.length <= 24_000 && !COMPLEX_HTML_RE.containsMatchIn(html)

/** The slow half of a simple body (the HTML parse), done off the main thread and kept in [RenderCache]. */
fun parseSimpleHtml(html: String): android.text.Spanned = HtmlCompat.fromHtml(html, HtmlCompat.FROM_HTML_MODE_COMPACT)

/** Native Compose fast-path renderer for simple HTML emails (person-to-person replies, short notices). */
@Composable
fun SimpleHtmlBody(
  parsed: android.text.Spanned,
  modifier: Modifier = Modifier,
  onMailto: (String) -> Unit = {},
) {
  val p = c
  val ctx = LocalContext.current
  val mailto = androidx.compose.runtime.rememberUpdatedState(onMailto)
  // Only copying spans is left to do here, so the text is there on the first frame with no skeleton before it.
  val styled = remember(parsed, p) {
    buildSimpleHtml(
      spanned = parsed,
      palette = p,
      onUrl = { url -> openLink(ctx, Uri.parse(url)) },
      onMailto = { mailto.value(it) },
    )
  }
  SelectionContainer(modifier = modifier.fillMaxWidth()) {
    BasicText(
      text = styled,
      style = textStyle(size = 15f, weight = W.Regular, color = p.ink, lineHeight = 24f),
    )
  }
}

private fun buildSimpleHtml(
  spanned: android.text.Spanned,
  palette: Palette,
  onUrl: (String) -> Unit,
  onMailto: (String) -> Unit,
): AnnotatedString {

  val raw = spanned.toString().trimEnd()
  val len = raw.length
  if (len == 0) return AnnotatedString("")
  val linkStyle = TextLinkStyles(
    style = SpanStyle(color = palette.ink, textDecoration = TextDecoration.Underline),
  )
  return buildAnnotatedString {
    append(raw)
    for (span in spanned.getSpans(0, len, Any::class.java)) {
      val s = spanned.getSpanStart(span).coerceIn(0, len)
      val e = spanned.getSpanEnd(span).coerceIn(s, len)
      if (s >= e) continue
      when (span) {
        is StyleSpan -> when (span.style) {
          Typeface.BOLD -> addStyle(SpanStyle(fontWeight = FontWeight.SemiBold), s, e)
          Typeface.ITALIC -> addStyle(SpanStyle(fontStyle = FontStyle.Italic), s, e)
          Typeface.BOLD_ITALIC -> addStyle(SpanStyle(fontWeight = FontWeight.SemiBold, fontStyle = FontStyle.Italic), s, e)
        }
        is UnderlineSpan -> addStyle(SpanStyle(textDecoration = TextDecoration.Underline), s, e)
        is QuoteSpan -> addStyle(SpanStyle(color = palette.inkSoft), s, e)
        is URLSpan -> {
          val target = span.url ?: continue
          addLink(
            LinkAnnotation.Clickable(
              tag = target,
              styles = linkStyle,
              linkInteractionListener = {
                if (target.startsWith("mailto:", ignoreCase = true)) {
                  onMailto(target.substring(7).substringBefore('?'))
                } else {
                  onUrl(target)
                }
              },
            ),
            s,
            e,
          )
        }
      }
    }
  }
}

/**
 * Native Compose renderer for plain-text emails: zero WebView overhead, <1ms first frame, selectable text,
 * dimmed `>` quoted lines, and clickable HTTP/mailto links routed through EchoMail's link handlers.
 */
@Composable
fun PlainTextBody(
  text: String,
  modifier: Modifier = Modifier,
  onMailto: (String) -> Unit = {},
) {
  val p = c
  val ctx = LocalContext.current
  val styled = remember(text, p) {
    buildPlainText(
      text = text,
      palette = p,
      onUrl = { url -> openLink(ctx, Uri.parse(url)) },
      onMailto = onMailto,
    )
  }
  SelectionContainer(modifier = modifier.fillMaxWidth()) {
    BasicText(
      text = styled,
      style = textStyle(size = 15f, weight = W.Regular, color = p.ink, lineHeight = 24f),
    )
  }
}

internal fun buildPlainText(
  text: String,
  palette: Palette,
  onUrl: (String) -> Unit,
  onMailto: (String) -> Unit,
): AnnotatedString = buildAnnotatedString {
  val linkStyle = TextLinkStyles(
    style = SpanStyle(
      color = palette.ink,
      textDecoration = TextDecoration.Underline,
    ),
  )
  val lines = text.split('\n')
  lines.forEachIndexed { idx, line ->
    val quoted = line.trimStart().startsWith(">")
    val lineColor = if (quoted) palette.inkSoft else palette.ink
    var cursor = 0
    for (m in PLAIN_LINK_RE.findAll(line)) {
      if (m.range.first > cursor) {
        withStyle(SpanStyle(color = lineColor)) {
          append(line.substring(cursor, m.range.first))
        }
      }
      val raw = m.value.trimEnd('.', ',', ';', '!', '?')
      val trailing = m.value.substring(raw.length)
      val link = LinkAnnotation.Clickable(
        tag = raw,
        styles = linkStyle,
        linkInteractionListener = {
          if (raw.startsWith("mailto:", ignoreCase = true)) {
            onMailto(raw.substring(7).substringBefore('?'))
          } else {
            onUrl(raw)
          }
        },
      )
      withLink(link) { append(raw) }
      if (trailing.isNotEmpty()) {
        withStyle(SpanStyle(color = lineColor)) { append(trailing) }
      }
      cursor = m.range.last + 1
    }
    if (cursor < line.length) {
      withStyle(SpanStyle(color = lineColor)) {
        append(line.substring(cursor))
      }
    }
    if (idx < lines.lastIndex) append('\n')
  }
}
