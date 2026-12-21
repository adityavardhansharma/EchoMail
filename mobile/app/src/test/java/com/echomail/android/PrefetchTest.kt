package com.echomail.android

import com.echomail.android.data.SyncRow
import com.echomail.android.data.ThreadPrefetcher
import com.echomail.android.data.args
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PrefetchTest {
  private fun row(at: Long, count: Int) = SyncRow.of(args("id" to "t1", "lastMessageAt" to at, "messageCount" to count))
  private val meta = args("lastMessageAt" to 1000, "messageCount" to 2)

  @Test fun aNewReplyMakesTheCopyStale() {
    assertTrue(ThreadPrefetcher.behind(meta, row(2000, 3)))
    assertTrue(ThreadPrefetcher.behind(meta, row(1000, 3))) // a merge can add older messages
  }

  @Test fun sameOrUnknownIsNotStale() {
    assertFalse(ThreadPrefetcher.behind(meta, row(1000, 2)))
    assertFalse(ThreadPrefetcher.behind(meta, null))
  }
}
