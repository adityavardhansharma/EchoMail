package com.echomail.android

import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import com.echomail.android.auth.AuthFlow
import com.echomail.android.data.Session
import com.echomail.android.screens.CatchUpScreen
import com.echomail.android.screens.ComposeScreen
import com.echomail.android.screens.LessonBanner
import com.echomail.android.screens.LessonsScreen
import com.echomail.android.screens.MainScreen
import com.echomail.android.screens.PlacesPanel
import com.echomail.android.screens.ThreadScreen
import com.echomail.android.tools.ToolScreen
import com.echomail.android.ui.DockHost
import com.echomail.android.ui.EchoStrip
import com.echomail.android.ui.LocalNav
import com.echomail.android.ui.LocalShell
import com.echomail.android.ui.Nav
import com.echomail.android.ui.NavHost
import com.echomail.android.ui.Route
import com.echomail.android.ui.ShellState
import com.echomail.android.ui.c

/** The session gate: signed out shows the sign-in flow; signed in shows the app. */
@Composable
fun App() {
  val token by Session.token.collectAsState()
  Crossfade(targetState = token != null, animationSpec = tween(260), label = "gate") { signedIn ->
    if (signedIn) Shell() else AuthFlow()
  }
}

/**
 * The signed-in app: one page stack, with the places panel, the echo strip and the dock above it. The dock
 * belongs to the shell, not to a page, so it stays put while pages slide underneath.
 */
@Composable
fun Shell() {
  val nav = remember { Nav(Route.Main()) }
  val shell = remember { ShellState() }
  CompositionLocalProvider(LocalNav provides nav, LocalShell provides shell) {
    Box(Modifier.fillMaxSize().background(c.base)) {
      NavHost(nav, backEnabled = !shell.panel) { route ->
        when (route) {
          is Route.Main -> MainScreen(route)
          is Route.Thread -> ThreadScreen(route)
          is Route.Compose -> ComposeScreen(route)
          is Route.CatchUp -> CatchUpScreen(route)
          is Route.Tool -> ToolScreen(route)
          Route.Lessons -> LessonsScreen()
        }
      }
      PlacesPanel(shell, nav)
      val dockShown = shell.docks[nav.top.id] != null
      LessonBanner(nav)
      EchoStrip(dockShown, shell.echoLift)
      DockHost(nav, shell)
      com.echomail.android.ui.SheetLayerHost()
      // A tapped notification: open its thread over the list.
      val open = com.echomail.android.data.PendingOpen.threadId
      androidx.compose.runtime.LaunchedEffect(open) {
        if (open != null) {
          com.echomail.android.data.PendingOpen.threadId = null
          if (nav.entries.size > 1) nav.home()
          nav.push(Route.Thread(open))
        }
      }
    }
  }
}
