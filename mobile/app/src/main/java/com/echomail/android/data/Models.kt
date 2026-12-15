package com.echomail.android.data

import androidx.compose.runtime.Immutable
import kotlinx.serialization.json.JsonObject

enum class Kind(val key: String, val label: String) {
  Person("person", "People"),
  Newsletter("newsletter", "Newsletters"),
  Record("record", "Records"),
  Update("update", "Updates");

  companion object {
    fun of(s: String?) = entries.firstOrNull { it.key == s } ?: Person
  }
}

@Immutable
data class Participant(val name: String?, val address: String) {
  /** A name, else the part before the @. */
  val short: String = name?.takeIf { it.isNotBlank() } ?: address.substringBefore('@')

  companion object {
    fun of(o: JsonObject?) = Participant(o.str("name"), o.s("address"))
  }
}

@Immutable
data class Highlight(val kind: String?, val title: String?, val label: String?, val whenAt: Long?)

/** A thread row as the sync log sends it (convex/lib/threadRow.ts syncRow). [raw] goes back to disk as-is. */
@Immutable
data class SyncRow(
  val id: String,
  val subject: String,
  val realSubject: String?,
  val bounced: Boolean,
  val snippet: String,
  val participants: List<Participant>,
  val kind: Kind,
  val folder: String,
  val starred: Boolean,
  val unread: Boolean,
  val messageCount: Int,
  val attachmentCount: Int,
  val lastMessageAt: Long,
  val addressId: String?,
  val labels: List<String>,
  val noReply: Boolean,
  val snoozedUntil: Long?,
  val highlight: Highlight?,
  val hidden: Boolean,
  val sentAt: Long,
) {
  val from: String = participants.take(3).joinToString(", ") { it.short }.ifEmpty { "(unknown)" }
  val primaryAddress: String = participants.firstOrNull()?.address ?: id

  fun toJson(): JsonObject = args(
    "id" to id, "subject" to subject, "realSubject" to realSubject, "bounced" to bounced, "snippet" to snippet,
    "participants" to participants.map { args("name" to it.name, "address" to it.address) },
    "kind" to kind.key, "folder" to folder, "starred" to starred, "unread" to unread,
    "messageCount" to messageCount, "attachmentCount" to attachmentCount, "lastMessageAt" to lastMessageAt,
    "addressId" to addressId, "labels" to labels, "noReply" to noReply, "snoozedUntil" to snoozedUntil,
    "highlight" to highlight?.let { args("kind" to it.kind, "title" to it.title, "label" to it.label, "when" to it.whenAt) },
    "hidden" to hidden, "sentAt" to sentAt,
  )

  companion object {
    fun of(o: JsonObject): SyncRow = SyncRow(
      id = o.s("id"),
      subject = o.s("subject"),
      realSubject = o.str("realSubject"),
      bounced = o.bool("bounced"),
      snippet = o.s("snippet"),
      participants = o.os("participants").map(Participant::of),
      kind = Kind.of(o.str("kind")),
      folder = o.s("folder", "inbox"),
      starred = o.bool("starred"),
      unread = o.bool("unread"),
      messageCount = o.int("messageCount", 1),
      attachmentCount = o.int("attachmentCount"),
      lastMessageAt = o.long("lastMessageAt"),
      addressId = o.str("addressId"),
      labels = o.strs("labels"),
      noReply = o.bool("noReply"),
      snoozedUntil = o.num("snoozedUntil")?.toLong(),
      highlight = o.o("highlight")?.let { Highlight(it.str("kind"), it.str("title"), it.str("label"), it.num("when")?.toLong()) },
      hidden = o.bool("hidden"),
      sentAt = o.long("sentAt"),
    )
  }
}

/** Where a thread can be listed. Folders plus the three lists that aren't folders. */
enum class Box(val key: String, val label: String) {
  Inbox("inbox", "Inbox"),
  Later("later", "Reply later"),
  Aside("aside", "Set aside"),
  Snoozed("snoozed", "Snoozed"),
  Screener("screener", "Screener"),
  Pinned("pinned", "Pinned"),
  Drafts("drafts", "Drafts"),
  Sent("sent", "Sent"),
  Archive("archive", "Done"),
  Spam("spam", "Spam"),
  Trash("trash", "Trash");

  companion object {
    fun of(key: String) = entries.firstOrNull { it.key == key } ?: Inbox
  }
}
