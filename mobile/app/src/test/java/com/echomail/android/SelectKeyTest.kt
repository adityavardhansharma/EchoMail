package com.echomail.android

import com.echomail.android.data.Box
import com.echomail.android.data.SyncRow
import com.echomail.android.data.ThreadStore.SelectKey
import com.echomail.android.data.args
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SelectKeyTest {
  private fun row(folder: String, unread: Boolean = false, hidden: Boolean = false, address: String? = null) =
    SyncRow.of(args("id" to "t", "folder" to folder, "unread" to unread, "hidden" to hidden, "addressId" to address))
  private val inbox = SelectKey(Box.Inbox, null, null)
  private val archive = SelectKey(Box.Archive, null, null)

  @Test fun aMoveTouchesBothPlacesAndNoOthers() {
    val a = row("inbox")
    val b = row("archive")
    assertTrue(inbox.touchedBy(a, b))
    assertTrue(archive.touchedBy(a, b))
    assertFalse(SelectKey(Box.Spam, null, null).touchedBy(a, b))
  }

  @Test fun readingTouchesItsListOnly() {
    assertTrue(inbox.touchedBy(row("inbox", unread = true), row("inbox")))
    assertFalse(archive.touchedBy(row("inbox", unread = true), row("inbox")))
  }

  @Test fun arrivalsDeletionsAndNoChange() {
    assertTrue(inbox.touchedBy(null, row("inbox")))
    assertTrue(inbox.touchedBy(row("inbox"), null))
    assertFalse(inbox.touchedBy(row("inbox"), row("inbox")))
    assertFalse(inbox.touchedBy(null, row("inbox", hidden = true)))
    assertFalse(SelectKey(Box.Inbox, "a2", null).touchedBy(null, row("inbox", address = "a1")))
  }
}
