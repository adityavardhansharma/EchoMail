package com.echomail.android

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.echomail.android.data.EchoDb
import com.echomail.android.data.EchoDb.SavedRow
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class SavedRowsTest {
  @Before fun open() {
    EchoDb.init(InstrumentationRegistry.getInstrumentation().targetContext)
    EchoDb.clearAll()
  }

  @After fun close() = EchoDb.clearAll()

  private fun save(head: Long, vararg rows: Pair<String, Long>, gone: List<String> = emptyList(), all: Boolean = false, keep: Int = 100, wanted: Boolean = true) =
    EchoDb.saveRows(head, rows.map { SavedRow(it.first, it.second, "\"${it.first}@${it.second}\"") }, gone, all, keep) { wanted }

  @Test fun changesAreMergedNewestFirst() {
    save(5, "a" to 1, "b" to 2)
    save(6, "a" to 3, gone = listOf("b", "never"))
    save(7, "c" to 2)
    assertEquals(7L to listOf("\"a@3\"", "\"c@2\""), EchoDb.loadRows())
  }

  @Test fun aNewFirstPageReplacesEverythingAndOldRowsAreLetGo() {
    save(5, "a" to 1, "b" to 2)
    save(9, "x" to 1, "y" to 2, "z" to 3, all = true, keep = 2)
    assertEquals(9L to listOf("\"z@3\"", "\"y@2\""), EchoDb.loadRows())
  }

  @Test fun nothingIsWrittenAfterSigningOut() {
    assertFalse(save(5, "a" to 1, wanted = false))
    assertEquals(0L to emptyList<String>(), EchoDb.loadRows())
  }
}
