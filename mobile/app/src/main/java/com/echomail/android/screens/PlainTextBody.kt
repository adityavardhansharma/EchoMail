package com.echomail.android.screens

import android.net.Uri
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
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import com.echomail.android.ui.Palette
import com.echomail.android.ui.W
import com.echomail.android.ui.c
import com.echomail.android.ui.textStyle

private val PLAIN_LINK_RE = Regex("(https?://[^\\s<>\"'\\)]+|mailto:[^\\s<>\"'\\)]+)", RegexOption.IGNORE_CASE)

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
