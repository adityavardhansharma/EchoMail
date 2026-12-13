package com.echomail.android.tools

/** A small CSV reader: quoted fields, doubled quotes, commas or semicolons, CRLF. */
fun parseCsv(text: String): List<List<String>> {
  val sep = if (text.lineSequence().firstOrNull()?.count { it == ';' } ?: 0 > (text.lineSequence().firstOrNull()?.count { it == ',' } ?: 0)) ';' else ','
  val rows = mutableListOf<List<String>>()
  var row = mutableListOf<String>()
  val cell = StringBuilder()
  var quoted = false
  var i = 0
  while (i < text.length) {
    val ch = text[i]
    when {
      quoted && ch == '"' && i + 1 < text.length && text[i + 1] == '"' -> { cell.append('"'); i++ }
      ch == '"' -> quoted = !quoted
      !quoted && ch == sep -> { row.add(cell.toString().trim()); cell.clear() }
      !quoted && (ch == '\n' || ch == '\r') -> {
        if (ch == '\r' && i + 1 < text.length && text[i + 1] == '\n') i++
        row.add(cell.toString().trim()); cell.clear()
        if (row.any { it.isNotEmpty() }) rows.add(row)
        row = mutableListOf()
      }
      else -> cell.append(ch)
    }
    i++
  }
  row.add(cell.toString().trim())
  if (row.any { it.isNotEmpty() }) rows.add(row)
  return rows
}

/**
 * People from a CSV export (Mailchimp, a spreadsheet, a CRM): the email column by its header or its contents,
 * a name (or first and last), tags, and every other column as a field.
 */
fun peopleFromCsv(text: String): List<Map<String, Any?>> {
  val rows = parseCsv(text.removePrefix("﻿"))
  if (rows.isEmpty()) return emptyList()
  val head = rows.first().map { it.lowercase() }
  val hasHeader = head.none { it.contains('@') }
  val body = if (hasHeader) rows.drop(1) else rows
  val emailAt = head.indexOfFirst { it.contains("email") || it == "e-mail" || it == "address" }.takeIf { hasHeader && it >= 0 }
    ?: body.firstOrNull()?.indexOfFirst { it.contains('@') }?.takeIf { it >= 0 } ?: return emptyList()
  val nameAt = if (hasHeader) head.indexOfFirst { it == "name" || it == "full name" } else -1
  val firstAt = if (hasHeader) head.indexOfFirst { it.contains("first") } else -1
  val lastAt = if (hasHeader) head.indexOfFirst { it.contains("last") } else -1
  val tagsAt = if (hasHeader) head.indexOfFirst { it == "tags" || it == "tag" } else -1
  val used = setOf(emailAt, nameAt, firstAt, lastAt, tagsAt)
  return body.mapNotNull { r ->
    val email = r.getOrNull(emailAt)?.trim()?.lowercase()?.takeIf { it.contains('@') } ?: return@mapNotNull null
    val name = r.getOrNull(nameAt)?.takeIf { it.isNotBlank() }
      ?: listOfNotNull(r.getOrNull(firstAt), r.getOrNull(lastAt)).filter { it.isNotBlank() }.joinToString(" ").ifBlank { null }
    val fields = if (hasHeader) rows.first().indices.filter { it !in used }.mapNotNull { i -> r.getOrNull(i)?.takeIf { v -> v.isNotBlank() }?.let { rows.first()[i].trim() to it } }.toMap() else emptyMap()
    val tags = r.getOrNull(tagsAt)?.split(',', ';', '|')?.map { it.trim() }?.filter { it.isNotEmpty() }
    mapOf("email" to email, "name" to name, "fields" to fields.ifEmpty { null }, "tags" to tags?.ifEmpty { null })
  }.distinctBy { it["email"] }
}
