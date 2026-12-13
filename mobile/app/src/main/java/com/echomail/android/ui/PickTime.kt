package com.echomail.android.ui

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.content.Context
import android.text.format.DateFormat
import java.util.Calendar

/**
 * Any date and time, with the phone's own pickers: the date first, then the time. [onPick] gets the moment
 * and a short label ("Tue 14:30"). Times in the past are refused with a word in the echo.
 */
fun pickDateTime(context: Context, onPick: (at: Long, label: String) -> Unit) {
  val now = Calendar.getInstance()
  val theme = android.R.style.Theme_DeviceDefault_Dialog_Alert
  DatePickerDialog(context, theme, { _, y, m, d ->
    TimePickerDialog(context, theme, { _, h, min ->
      val at = Calendar.getInstance().apply { set(y, m, d, h, min, 0); set(Calendar.MILLISECOND, 0) }
      if (at.timeInMillis <= System.currentTimeMillis() + 60_000) {
        haptic(Haptic.Reject)
        echo("Pick a time in the future")
        return@TimePickerDialog
      }
      onPick(at.timeInMillis, shortTime(at.timeInMillis))
    }, 8, 0, DateFormat.is24HourFormat(context)).show()
  }, now.get(Calendar.YEAR), now.get(Calendar.MONTH), now.get(Calendar.DAY_OF_MONTH)).apply {
    datePicker.minDate = now.timeInMillis - 1000
  }.show()
}
