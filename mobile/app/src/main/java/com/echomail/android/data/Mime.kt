package com.echomail.android.data

import android.util.Base64
import java.nio.charset.Charset
import java.text.SimpleDateFormat
import java.util.Locale

/**
 * Reads raw email for importing, following convex/lib/mime.ts: headers (unfolded, RFC 2047 words), addresses,
 * Message-ID threading, Gmail/Thunderbird labels and read state, and the text and HTML parts of a MIME tree
 * (base64 and quoted-printable, any charset). Messages are ISO-8859-1 strings: one char per byte.
 * Attachments aren't carried from the phone; the desktop app imports them.
 */
object Mime {
  data class Parsed(
    val messageId: String?, val inReplyTo: String?, val references: List<String>,
    val from: Map<String, String>?, val to: List<Map<String, String>>, val cc: List<Map<String, String>>,
    val bcc: List<Map<String, String>>, val replyTo: List<Map<String, String>>,
    val subject: String, val date: Long, val text: String, val html: String?,
    val labels: List<String>, val system: List<String>, val unread: Boolean?, val starred: Boolean, val listId: String?,
  ) {
    /** The shape imports.addBatch takes (convex/imports.ts importedMessage). */
    fun toArg(): Map<String, Any?> = mapOf(
      "messageId" to messageId, "inReplyTo" to inReplyTo, "references" to references.takeLast(50),
      "from" to from, "to" to to.take(100), "cc" to cc.take(100), "bcc" to bcc.take(100), "replyTo" to replyTo.take(10),
      "subject" to subject.take(998), "date" to date, "text" to text.take(200_000), "html" to html?.take(1_500_000),
      "attachments" to emptyList<Any>(), "labels" to labels, "system" to system, "unread" to unread, "starred" to starred,
      "listId" to listId?.take(300),
    )
  }

  private val LATIN1 = Charsets.ISO_8859_1

  private fun split(bin: String): Pair<List<Pair<String, String>>, String> {
    val sep = Regex("\\r?\\n\\r?\\n").find(bin)
    val head = if (sep != null) bin.substring(0, sep.range.first) else bin
    val body = if (sep != null) bin.substring(sep.range.last + 1) else ""
    val headers = mutableListOf<Pair<String, String>>()
    head.split(Regex("\\r?\\n")).forEach { line ->
      if ((line.startsWith(" ") || line.startsWith("\t")) && headers.isNotEmpty()) {
        val (k, v) = headers.removeAt(headers.lastIndex)
        headers.add(k to (v + " " + line.trim()))
      } else {
        val i = line.indexOf(':')
        if (i > 0) headers.add(line.substring(0, i).trim().lowercase() to line.substring(i + 1).trim())
      }
    }
    return headers to body
  }

  private fun first(h: List<Pair<String, String>>, k: String) = h.firstOrNull { it.first == k }?.second
  private fun all(h: List<Pair<String, String>>, k: String) = h.filter { it.first == k }.map { it.second }

  private fun charset(name: String?): Charset = runCatching { Charset.forName(name?.trim('"')?.ifBlank { null } ?: "utf-8") }.getOrDefault(Charsets.UTF_8)

  /** RFC 2047 encoded words (=?utf-8?B?...?=), then raw 8-bit bytes read as UTF-8. */
  fun words(value: String): String {
    val re = Regex("=\\?([^?]+)\\?([bBqQ])\\?([^?]*)\\?=")
    val joined = value.replace(Regex("(\\?=)\\s+(=\\?)"), "$1$2")
    val out = re.replace(joined) { m ->
      val cs = charset(m.groupValues[1])
      val bytes = if (m.groupValues[2].equals("B", true)) runCatching { Base64.decode(m.groupValues[3], Base64.DEFAULT) }.getOrDefault(ByteArray(0))
      else qp(m.groupValues[3].replace('_', ' '))
      String(bytes, cs)
    }
    return if (out.any { it.code in 0x80..0xff }) runCatching { String(out.toByteArray(LATIN1), Charsets.UTF_8) }.getOrDefault(out) else out
  }

  private fun qp(s: String): ByteArray {
    val out = java.io.ByteArrayOutputStream()
    var i = 0
    while (i < s.length) {
      val ch = s[i]
      if (ch == '=' && i + 2 < s.length && s[i + 1].isLetterOrDigit() && s[i + 2].isLetterOrDigit()) {
        s.substring(i + 1, i + 3).toIntOrNull(16)?.let { out.write(it) } ?: out.write(ch.code)
        i += 3
      } else if (ch == '=' && (s.startsWith("=\r\n", i) || s.startsWith("=\n", i))) {
        i += if (s.startsWith("=\r\n", i)) 3 else 2
      } else {
        out.write(ch.code and 0xff)
        i++
      }
    }
    return out.toByteArray()
  }

  private fun params(v: String?): Pair<String, Map<String, String>> {
    if (v == null) return "" to emptyMap()
    val parts = v.split(';')
    val map = parts.drop(1).mapNotNull { p -> p.split('=', limit = 2).takeIf { it.size == 2 }?.let { it[0].trim().lowercase() to it[1].trim().trim('"') } }.toMap()
    return parts[0].trim().lowercase() to map
  }

  private fun decodeBody(body: String, encoding: String?, cs: String?): String {
    val bytes = when (encoding?.lowercase()?.trim()) {
      "base64" -> runCatching { Base64.decode(body.replace(Regex("\\s"), ""), Base64.DEFAULT) }.getOrDefault(ByteArray(0))
      "quoted-printable" -> qp(body)
      else -> body.toByteArray(LATIN1)
    }
    return String(bytes, charset(cs))
  }

  /** Walks the MIME tree for the first text/plain and text/html that aren't attachments. */
  private fun walk(bin: String, out: Array<String?>) {
    val (h, body) = split(bin)
    val (type, p) = params(first(h, "content-type") ?: "text/plain")
    val disposition = first(h, "content-disposition")?.lowercase() ?: ""
    if (type.startsWith("multipart/")) {
      val boundary = p["boundary"] ?: return
      body.split("--$boundary").drop(1).forEach { part ->
        if (part.startsWith("--")) return
        walk(part.trimStart('\r', '\n'), out)
      }
      return
    }
    if (disposition.startsWith("attachment")) return
    if (type == "text/plain" && out[0] == null) out[0] = decodeBody(body, first(h, "content-transfer-encoding"), p["charset"])
    else if (type == "text/html" && out[1] == null) out[1] = decodeBody(body, first(h, "content-transfer-encoding"), p["charset"])
  }

  private fun addresses(raw: String?): List<Map<String, String>> {
    if (raw == null) return emptyList()
    return words(raw).split(Regex(",(?=(?:[^\"]*\"[^\"]*\")*[^\"]*$)")).mapNotNull { part ->
      val t = part.trim()
      val m = Regex("^(.*)<([^>]+)>$").find(t)
      val address = (m?.groupValues?.get(2) ?: t).trim().lowercase()
      if (!address.contains('@')) return@mapNotNull null
      val name = m?.groupValues?.get(1)?.trim()?.trim('"')?.ifBlank { null }
      if (name != null) mapOf("address" to address, "name" to name) else mapOf("address" to address)
    }
  }

  private fun ids(raw: String?): List<String> = Regex("<([^>]+)>").findAll(raw ?: "").map { it.groupValues[1] }.toList()

  private val DATE_FORMATS = listOf("EEE, d MMM yyyy HH:mm:ss Z", "d MMM yyyy HH:mm:ss Z", "EEE, d MMM yyyy HH:mm Z", "EEE, d MMM yyyy HH:mm:ss z")

  private fun date(raw: String?): Long {
    val v = raw?.replace(Regex("\\s*\\(.*\\)\\s*$"), "")?.trim() ?: return System.currentTimeMillis()
    for (f in DATE_FORMATS) runCatching { return SimpleDateFormat(f, Locale.US).parse(v)!!.time }
    return System.currentTimeMillis()
  }

  private val SYSTEM = setOf("inbox", "sent", "important", "opened", "unread", "starred", "archived", "chat", "drafts", "draft", "spam", "trash", "sent mail", "all mail")

  fun parse(bin: String): Parsed {
    val (h, _) = split(bin)
    val out = arrayOfNulls<String>(2)
    runCatching { walk(bin, out) }
    val raw = (all(h, "x-gmail-labels") + all(h, "x-keywords") + all(h, "x-folder")).joinToString(",") { words(it) }
    val system = mutableSetOf<String>()
    val labels = mutableListOf<String>()
    raw.split(Regex(",(?=(?:[^\"]*\"[^\"]*\")*[^\"]*$)")).map { it.trim().trim('"') }.filter { it.isNotEmpty() }.forEach { it ->
      val low = it.lowercase()
      if (low in SYSTEM || low.startsWith("category ")) system += low else if (labels.none { l -> l.equals(it, true) }) labels += it.take(40)
    }
    val status = (first(h, "status") ?: "") + (first(h, "x-status") ?: "")
    val unread = when {
      "unread" in system -> true
      "opened" in system || status.contains('R') -> false
      system.isNotEmpty() -> false
      else -> null
    }
    return Parsed(
      messageId = ids(first(h, "message-id")).firstOrNull(),
      inReplyTo = ids(first(h, "in-reply-to")).firstOrNull(),
      references = ids(all(h, "references").joinToString(" ")),
      from = addresses(first(h, "from")).firstOrNull(),
      to = addresses(first(h, "to")), cc = addresses(first(h, "cc")), bcc = addresses(first(h, "bcc")), replyTo = addresses(first(h, "reply-to")),
      subject = words(first(h, "subject") ?: "").replace(Regex("\\s+"), " "),
      date = date(first(h, "date")),
      text = (out[0] ?: "").replace("\r\n", "\n"),
      html = out[1],
      labels = labels.take(20), system = system.toList(), unread = unread,
      starred = "starred" in system || (first(h, "x-status") ?: "").contains('F'),
      listId = first(h, "list-id"),
    )
  }

  /** Splits an mbox chunk at `From ` lines; [consumed] is where to resume. Unquotes `>From ` (mboxrd). */
  fun splitMbox(chunk: String, atEof: Boolean): Pair<List<String>, Int> {
    val starts = Regex("(^|\\n)From ").findAll(chunk).map { it.range.first + it.groupValues[1].length }.toList()
    if (starts.isEmpty()) return emptyList<String>() to (if (atEof) chunk.length else 0)
    val ends = if (atEof) starts.drop(1) + chunk.length else starts.drop(1)
    val msgs = ends.indices.map { i ->
      val nl = chunk.indexOf('\n', starts[i])
      chunk.substring(nl + 1, ends[i]).replace(Regex("\\r?\\n$"), "").replace(Regex("(?m)^>(>*From )"), "$1")
    }
    return msgs to (if (atEof) chunk.length else starts[ends.size])
  }
}
