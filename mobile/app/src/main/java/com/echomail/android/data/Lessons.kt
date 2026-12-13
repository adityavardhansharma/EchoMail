package com.echomail.android.data

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.echomail.android.ui.Haptic
import com.echomail.android.ui.haptic

/** One lesson: what to do, and the action in the app that proves it ([goal]); null = an explainer. */
data class Lesson(val key: String, val title: String, val desc: String, val goal: String?, val chips: List<String> = emptyList())
data class Chapter(val id: String, val title: String, val lessons: List<Lesson>)

/**
 * The phone lessons (canvas: Lessons). Each is practised on the real screen: the app reports actions with
 * [hit], and the lesson banner above the dock ticks when the right one happens. What's learned is kept on the
 * phone; that the account has been through them is kept on the server (settings.phoneLessonsAt).
 */
object Lessons {
  val chapters: List<Chapter> = listOf(
    Chapter("basics", "Getting around", listOf(
      Lesson("basics0", "Open Places", "Tap the grid at the right end of the dock. Everything that isn’t in the dock lives there.", "places"),
      Lesson("basics1", "Switch inbox", "Tap the big title at the top to pick one address, a sender inbox, a label, or all of them.", "picker"),
      Lesson("basics2", "Write something", "Tap the round button. It always writes: compose here, reply in a thread.", "compose"),
      Lesson("basics3", "Search", "Tap search in the dock. Mail, people and actions all show up there.", "search"),
    )),
    Chapter("triage", "Triage by swipe", listOf(
      Lesson("triage0", "Finish one", "Drag a row to the right. At the first click let go: it’s done.", "done"),
      Lesson("triage1", "Pin one", "Drag right past the first click until you feel two. Two pulses mean the far action, and the fill turns solid.", "pin"),
      Lesson("triage2", "Reply later", "Drag a row left. One soft tick, let go.", "later"),
      Lesson("triage3", "Snooze", "Drag left past two soft ticks, let go, then pick a time.", "snooze"),
      Lesson("triage4", "Change your mind", "Drag until it clicks, then slide back before letting go. A faint tick: nothing will happen.", "cancel"),
      Lesson("triage5", "Undo", "Finish a thread, then tap Undo in the strip above the dock.", "undo"),
    )),
    Chapter("many", "Many at once", listOf(
      Lesson("many0", "Select", "Press and hold a row until it’s ticked. Tap others to add them.", "select"),
      Lesson("many1", "Act on all of them", "With rows ticked, the dock turns into actions. Tap the check.", "bulk"),
    )),
    Chapter("read", "Reading and replying", listOf(
      Lesson("read0", "Open a thread", "Tap any row.", "open"),
      Lesson("read1", "Reply", "In a thread, the round button replies. Reply all and Forward are under ⋯.", "reply"),
      Lesson("read2", "Finish from a thread", "In a thread, tap the check in the dock.", "threaddone"),
      Lesson("read3", "Go back", "Swipe in from the edge of the screen, or use Back. The page follows your finger.", null),
    )),
    Chapter("views", "Your inbox, your way", listOf(
      Lesson("views0", "Classic", "One list, newest first, with bundles for newsletters from the same sender.", null),
      Lesson("views1", "Tabs", "People, newsletters, records and updates as chips over the list. Tap a chip to switch.", null, listOf("People", "Newsletters", "Records", "Updates")),
      Lesson("views2", "Streams", "All four categories in one list, each in its own section.", null, listOf("People", "Newsletters", "Updates")),
      Lesson("views3", "Split", "Your own split searches become tabs: receipts, clients, anything.", null, listOf("All", "Receipts", "Clients")),
      Lesson("views4", "Focus", "The target at the top: one thread at a time. Finishing it opens the next.", "focus"),
    )),
    Chapter("catchup", "Catch up", listOf(
      Lesson("catchup0", "Start Catch up", "Tap the stack icon at the top of Inbox, between Focus and ⋯, then pick what to go through.", "cuopen"),
      Lesson("catchup1", "Finish a card", "Drag the card to the right. At the click, let go: it’s done and the next card comes up.", "cudone"),
      Lesson("catchup2", "Leave it for later", "Drag the card to the left. It stays unread in your Inbox; nothing moves.", "culater"),
      Lesson("catchup3", "Snooze from the card", "Drag the card up. Pick a time right on the card.", "cusnooze"),
      Lesson("catchup4", "Set it aside", "Drag the card down to keep it without marking it done.", "cuaside"),
      Lesson("catchup5", "Read the whole thread", "Tap the card. Back brings you to the same card.", "cuthread"),
      Lesson("catchup6", "Undo a card", "After any card, tap Undo above the dock. The card comes back on top.", "cuundo"),
    )),
    Chapter("yours", "Make it yours", listOf(
      Lesson("yours0", "Edit the dock", "Open Places, tap Edit dock, then swap a middle button for something you use more.", "editdock"),
      Lesson("yours1", "Change your swipes", "Places › Settings › Swipes chooses what each lane does in every place.", null),
      Lesson("yours2", "Haptics level", "Full gives lanes and textures, Simple one tick per line, Off none. Places › Settings › Haptics.", null, listOf("Full", "Simple", "Off")),
      Lesson("yours3", "Snooze to any time", "In any snooze sheet, Pick a date and time opens the phone’s own pickers.", null),
    )),
    Chapter("privacy", "Privacy", listOf(
      Lesson("privacy0", "Make an alias", "In Aliases tap New alias, pick random or your own name, give it a label, Save. It’s copied, ready for a sign-up form.", "alias"),
      Lesson("privacy1", "Screen new senders", "Open the Screener from Places. Swipe right to let someone in, left to screen them out.", "screener"),
      Lesson("privacy2", "Give someone their own inbox", "Tap a sender’s avatar in a thread, then Own inbox. Their mail gathers there, picked from the inbox title.", null),
    )),
  )

  val total: Int get() = chapters.sumOf { it.lessons.size }

  var learned by mutableStateOf(Prefs.string("lessonsLearned")?.split(',')?.filter { it.isNotEmpty() }?.toSet() ?: emptySet())
    private set

  /** The lesson being practised, and whether it's been done. */
  var active by mutableStateOf<Lesson?>(null)
    private set
  var activeDone by mutableStateOf(false)
    private set

  fun chapterOf(l: Lesson) = chapters.first { ch -> ch.lessons.any { it.key == l.key } }

  fun start(l: Lesson) {
    active = l
    activeDone = false
  }

  fun stop() {
    active = null
  }

  fun learn(key: String) {
    if (key in learned) return
    learned = learned + key
    Prefs.putString("lessonsLearned", learned.joinToString(","))
  }

  /** The app reports what just happened; if it's what the lesson asked for, it ticks. */
  fun hit(goal: String) {
    val l = active ?: return
    if (activeDone || l.goal != goal) return
    activeDone = true
    learn(l.key)
    haptic(Haptic.Confirm)
    markSeen()
  }

  /** The lesson after [l], or null at the end. */
  fun next(l: Lesson): Lesson? {
    val all = chapters.flatMap { it.lessons }
    return all.getOrNull(all.indexOfFirst { it.key == l.key } + 1)
  }

  /** Tells the server this account has been through (or skipped) the phone lessons. Kept locally too. */
  fun markSeen() {
    if (Prefs.flag("phoneLessonsSeen")) return
    Prefs.putFlag("phoneLessonsSeen", true)
    Api.run(quiet = true) { Api.m("settings:update", "phoneLessons" to true) }
  }

  /** Ask for the lessons again (Settings). */
  fun reset() {
    learned = emptySet()
    Prefs.putString("lessonsLearned", null)
    Prefs.putFlag("phoneLessonsSeen", false)
    Api.run(quiet = true) { Api.m("settings:update", "phoneLessons" to false) }
  }
}
