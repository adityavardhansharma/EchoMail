package com.echomail.android.tools

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.echomail.android.R
import com.echomail.android.screens.placesDock
import com.echomail.android.settings.SettingsScreen
import com.echomail.android.ui.Chip
import com.echomail.android.ui.DockClearance
import com.echomail.android.ui.Haptic
import com.echomail.android.ui.Icon
import com.echomail.android.ui.LocalNav
import com.echomail.android.ui.ProvideDock
import com.echomail.android.ui.RoundButton
import com.echomail.android.ui.Route
import com.echomail.android.ui.T
import com.echomail.android.ui.W
import com.echomail.android.ui.c
import com.echomail.android.ui.haptic
import com.echomail.android.ui.kc
import com.echomail.android.ui.press

/** Every tool behind the places panel. The places dock stays, so any place is one tap away. */
@Composable
fun ToolScreen(route: Route.Tool) {
  when (route.tool) {
    "settings" -> SettingsScreen(route.arg)
    "aliases" -> AliasesTool()
    "domains" -> DomainsTool()
    "contacts" -> ContactsTool()
    "files" -> FilesTool()
    "cleanup" -> CleanupTool()
    "broadcasts" -> BroadcastsTool(route.arg)
    "lists" -> ListsTool(route.arg)
    "team" -> TeamTool(route.arg)
    "senders" -> SenderInboxesTool()
  }
}

/**
 * The frame every tool shares (canvas: tool page): back, a 30-point title with a mono line, an optional
 * action pill on the right, optional filter chips, then the page.
 */
@Composable
fun ToolPage(
  title: String,
  sub: String?,
  action: String? = null,
  onAction: (() -> Unit)? = null,
  chips: List<Pair<String, String>> = emptyList(),
  chip: String? = null,
  onChip: (String) -> Unit = {},
  scroll: Boolean = true,
  content: @Composable ColumnScope.() -> Unit,
) {
  val p = c
  val nav = LocalNav.current
  ProvideDock(placesDock { nav.push(Route.Compose()) })
  Column(Modifier.fillMaxSize().statusBarsPadding()) {
    Row(Modifier.padding(start = 16.dp, top = 6.dp)) { RoundButton(R.drawable.ic_back) { nav.pop() } }
    Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 16.dp, top = 8.dp, bottom = 10.dp), verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        T(title, size = 30f, weight = W.Semi, lineHeight = 36f, lines = 1)
        if (sub != null) T(sub, size = 11.5f, mono = true, color = p.inkFaint, lines = 1)
      }
      if (action != null && onAction != null) {
        Row(
          Modifier.height(40.dp).kc(RoundedCornerShape(20.dp), p).press { haptic(Haptic.Select); onAction() }.padding(start = 10.dp, end = 14.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Icon(R.drawable.ic_plus, 16.dp)
          T(action, size = 13f, weight = W.Medium)
        }
      }
    }
    if (chips.isNotEmpty()) {
      Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, bottom = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        chips.forEach { (k, label) -> Chip(label, on = k == chip) { haptic(Haptic.Select); onChip(k) } }
      }
    }
    if (scroll) Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = DockClearance), content = content)
    else Column(Modifier.fillMaxSize(), content = content)
  }
}
