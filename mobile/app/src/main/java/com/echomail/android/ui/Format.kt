package com.echomail.android.ui

import java.util.Calendar

private val DAYS = arrayOf("Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat")
private val MONTHS = arrayOf("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")

/** Times are mono and short: 9:41, Tue, Dec 1, Dec 1 2024. */
fun shortTime(ms: Long, now: Long = System.currentTimeMillis()): String {
  if (ms <= 0) return ""
  val d = Calendar.getInstance().apply { timeInMillis = ms }
  val n = Calendar.getInstance().apply { timeInMillis = now }
  val sameDay = d.get(Calendar.YEAR) == n.get(Calendar.YEAR) && d.get(Calendar.DAY_OF_YEAR) == n.get(Calendar.DAY_OF_YEAR)
  if (sameDay) return "${d.get(Calendar.HOUR_OF_DAY)}:${"%02d".format(d.get(Calendar.MINUTE))}"
  if (ms > now) return "${DAYS[d.get(Calendar.DAY_OF_WEEK) - 1]} ${"%02d".format(d.get(Calendar.HOUR_OF_DAY))}:${"%02d".format(d.get(Calendar.MINUTE))}"
  if (now - ms < 6 * 86_400_000L) return DAYS[d.get(Calendar.DAY_OF_WEEK) - 1]
  val md = "${MONTHS[d.get(Calendar.MONTH)]} ${d.get(Calendar.DAY_OF_MONTH)}"
  return if (d.get(Calendar.YEAR) == n.get(Calendar.YEAR)) md else "$md ${d.get(Calendar.YEAR)}"
}

/** A full date for a message header: Tue, Dec 1 · 9:41. */
fun longTime(ms: Long): String {
  val d = Calendar.getInstance().apply { timeInMillis = ms }
  return "${DAYS[d.get(Calendar.DAY_OF_WEEK) - 1]}, ${MONTHS[d.get(Calendar.MONTH)]} ${d.get(Calendar.DAY_OF_MONTH)} · ${d.get(Calendar.HOUR_OF_DAY)}:${"%02d".format(d.get(Calendar.MINUTE))}"
}

/** "3 min ago", "2 h ago", "4 d ago", or a date. */
fun ago(ms: Long, now: Long = System.currentTimeMillis()): String {
  val s = (now - ms) / 1000
  return when {
    s < 60 -> "just now"
    s < 3600 -> "${s / 60} min ago"
    s < 86_400 -> "${s / 3600} h ago"
    s < 7 * 86_400 -> "${s / 86_400} d ago"
    else -> shortTime(ms, now)
  }
}

fun bytes(n: Long): String = when {
  n < 1024 -> "$n B"
  n < 1024 * 1024 -> "${(n / 1024.0).let { if (it < 10) "%.1f".format(it) else "%.0f".format(it) }} KB"
  n < 1024L * 1024 * 1024 -> "${(n / 1048576.0).let { if (it < 10) "%.1f".format(it) else "%.0f".format(it) }} MB"
  else -> "%.1f GB".format(n / 1073741824.0)
}

fun plural(n: Int, one: String, many: String = one + "s") = "$n ${if (n == 1) one else many}"
