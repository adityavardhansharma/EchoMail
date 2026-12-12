package com.echomail.android.screens

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import com.echomail.android.R
import com.echomail.android.data.Lesson
import com.echomail.android.data.Lessons
import com.echomail.android.ui.Btn
import com.echomail.android.ui.Button
import com.echomail.android.ui.Chip
import com.echomail.android.ui.DockClearance
import com.echomail.android.ui.Haptic
import com.echomail.android.ui.Icon
import com.echomail.android.ui.LocalNav
import com.echomail.android.ui.Nav
import com.echomail.android.ui.ProvideDock
import com.echomail.android.ui.RoundButton
import com.echomail.android.ui.Route
import com.echomail.android.ui.Sheet
import com.echomail.android.ui.T
import com.echomail.android.ui.W
import com.echomail.android.ui.c
import com.echomail.android.ui.haptic
import com.echomail.android.ui.kc
import com.echomail.android.ui.press
import com.echomail.android.ui.softShadow

/** Lessons: every gesture and mode, each practised on the real screen with your real mail. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun LessonsScreen() {
  val p = c
  val nav = LocalNav.current
  var info by remember { mutableStateOf<Lesson?>(null) }
  ProvideDock(placesDock { nav.push(Route.Compose()) })
  val learned = Lessons.learned
  Column(Modifier.fillMaxSize().statusBarsPadding()) {
    Row(Modifier.padding(start = 16.dp, top = 6.dp)) { RoundButton(R.drawable.ic_back) { nav.pop() } }
    Column(Modifier.padding(start = 20.dp, end = 16.dp, top = 8.dp, bottom = 8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
      T("Lessons", size = 30f, weight = W.Semi, lineHeight = 36f)
      T("${learned.size} of ${Lessons.total} learned · each one is practised on the real screen", size = 11.5f, mono = true, color = p.inkFaint)
    }
    Box(Modifier.padding(start = 20.dp, end = 20.dp, top = 6.dp, bottom = 14.dp).fillMaxWidth().height(3.dp).clip(RoundedCornerShape(2.dp)).background(p.lift)) {
      Box(Modifier.fillMaxWidth(learned.size.toFloat() / Lessons.total).height(3.dp).clip(RoundedCornerShape(2.dp)).background(p.ink))
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(start = 12.dp, end = 12.dp, bottom = DockClearance), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Lessons.chapters.forEach { ch ->
        val got = ch.lessons.count { it.key in learned }
        Column(Modifier.fillMaxWidth().kc(RoundedCornerShape(22.dp), p)) {
          Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            T(ch.title, Modifier.weight(1f), size = 16f, weight = W.Semi)
            Row(horizontalArrangement = Arrangement.spacedBy(3.dp)) {
              ch.lessons.forEach { l -> Box(Modifier.size(6.dp).clip(CircleShape).background(if (l.key in learned) p.ink else p.raised).border(1.dp, p.inkSoft, CircleShape)) }
            }
            T("  $got/${ch.lessons.size}", size = 11f, mono = true, color = p.inkFaint)
          }
          ch.lessons.forEach { l ->
            val done = l.key in learned
            Row(
              Modifier.fillMaxWidth().press(scaleTo = 0.99f) { haptic(Haptic.Select); begin(l, nav) { info = it } }.padding(horizontal = 16.dp, vertical = 12.dp),
              horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
              if (done) Box(Modifier.size(20.dp).clip(CircleShape).background(p.ink), contentAlignment = Alignment.Center) { Icon(R.drawable.ic_check, 13.dp, p.onPrimary) }
              else Box(Modifier.size(20.dp).clip(CircleShape).border(1.5.dp, p.edge, CircleShape))
              Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                T(l.title, size = 14.5f, weight = W.Medium)
                T(l.desc, size = 12.5f, color = p.inkSoft, lineHeight = 18f)
              }
              T(if (l.goal == null) "read" else if (done) "again" else "try", size = 11.5f, mono = true, color = p.inkFaint)
            }
          }
        }
      }
      Button("Start over", Modifier.fillMaxWidth(), kind = Btn.Ghost, height = 44.dp) { Lessons.reset() }
    }
  }
  val l = info
  Sheet(l != null, { info = null }) {
    if (l == null) return@Sheet
    Column(Modifier.padding(start = 14.dp, end = 14.dp, top = 4.dp, bottom = 6.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
      T(Lessons.chapterOf(l).title, size = 11.5f, mono = true, color = p.inkFaint)
      T(l.title, size = 22f, weight = W.Semi, lineHeight = 28f)
      T(l.desc, size = 14.5f, color = p.inkSoft, lineHeight = 22f)
      if (l.chips.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        l.chips.forEachIndexed { i, t -> Chip(t, on = i == 0, height = 26.dp) }
      }
      Button("Got it", Modifier.fillMaxWidth(), kind = Btn.Secondary, height = 48.dp) { Lessons.learn(l.key); Lessons.markSeen(); info = null }
    }
  }
}

/** Starts a lesson on the screen it's about. Explainers open as a sheet instead. */
private fun begin(l: Lesson, nav: Nav, explain: (Lesson) -> Unit) {
  val goal = l.goal ?: return explain(l)
  Lessons.start(l)
  when {
    goal == "alias" -> nav.push(Route.Tool("aliases"))
    goal == "screener" || goal == "editdock" -> { nav.home(); Places.go(com.echomail.android.data.Box.Inbox) }
    goal.startsWith("cu") && goal != "cuopen" -> { nav.home(); nav.push(Route.CatchUp("all")) }
    else -> { nav.home(); Places.go(com.echomail.android.data.Box.Inbox) }
  }
}

/** The practice banner above the dock: what to do now, then Next when it's done. */
@Composable
fun BoxScope.LessonBanner(nav: Nav) {
  val p = c
  val l = Lessons.active
  AnimatedVisibility(
    l != null,
    modifier = Modifier.align(Alignment.BottomCenter),
    enter = slideInVertically(spring(dampingRatio = 0.85f, stiffness = Spring.StiffnessMediumLow)) { it } + fadeIn(),
    exit = slideOutVertically(tween(180)) { it } + fadeOut(tween(140)),
  ) {
    val lesson = l ?: return@AnimatedVisibility
    val done = Lessons.activeDone
    Row(
      Modifier
        .navigationBarsPadding()
        .padding(start = 12.dp, end = 12.dp, bottom = 148.dp)
        .fillMaxWidth()
        .softShadow(18.dp, RoundedCornerShape(20.dp), p)
        .clip(RoundedCornerShape(20.dp))
        .background(p.base)
        .border(if (done) 1.5.dp else 1.dp, if (done) p.ink else p.line, RoundedCornerShape(20.dp))
        .padding(start = 16.dp, end = 12.dp, top = 12.dp, bottom = 12.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
        T("Practice · ${Lessons.chapterOf(lesson).title}", size = 11f, mono = true, color = p.inkFaint)
        T(if (done) "${lesson.title}: got it" else lesson.title, size = 14.5f, weight = W.Semi)
        if (!done) T(lesson.desc, size = 12.5f, color = p.inkSoft, lineHeight = 18f)
      }
      if (done) {
        val next = Lessons.next(lesson)
        Button(if (next != null) "Next" else "Done", kind = Btn.Secondary, icon = R.drawable.ic_check, height = 40.dp) {
          if (next == null) { Lessons.stop(); return@Button }
          if (next.goal == null) { Lessons.stop(); nav.push(Route.Lessons) } else begin(next, nav) {}
        }
      } else {
        T("Stop", Modifier.press { Lessons.stop() }.padding(8.dp), size = 13f, color = p.inkFaint)
      }
    }
  }
}

/**
 * First time on a phone (even for someone who's used the desktop app for years): an offer of two minutes of
 * lessons, once per account. Skip counts too.
 */
@Composable
fun FirstRunLessons(phoneLessonsAt: Long?, settingsLoaded: Boolean) {
  val p = c
  val nav = LocalNav.current
  var dismissed by remember { mutableStateOf(false) }
  val show = settingsLoaded && phoneLessonsAt == null && !com.echomail.android.data.Prefs.flag("phoneLessonsSeen") && !dismissed
  Sheet(show, { dismissed = true; Lessons.markSeen() }) {
    Column(Modifier.padding(start = 14.dp, end = 14.dp, top = 4.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
      T("New on the phone", size = 11.5f, mono = true, color = p.inkFaint)
      T("Two minutes of lessons?", size = 22f, weight = W.Semi, lineHeight = 28f)
      T("The phone works by swipe, not keys: right finishes, left saves for later, and the buzz tells you which. Each lesson is practised on your real inbox.", size = 14.5f, color = p.inkSoft, lineHeight = 22f)
      Spacer(Modifier.height(4.dp))
      Button("Start the lessons", Modifier.fillMaxWidth()) {
        dismissed = true
        Lessons.markSeen()
        begin(Lessons.chapters.first().lessons.first(), nav) {}
      }
      Button("See all lessons", Modifier.fillMaxWidth(), kind = Btn.Secondary, height = 48.dp) { dismissed = true; Lessons.markSeen(); nav.push(Route.Lessons) }
      Button("Skip", Modifier.fillMaxWidth(), kind = Btn.Ghost, height = 44.dp) { dismissed = true; Lessons.markSeen() }
    }
  }
}
