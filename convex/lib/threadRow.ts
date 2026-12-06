import type { Doc } from "../_generated/dataModel";

/** What the list needs per row; kept small so long inboxes stay fast. */
export function row(t: Doc<"threads">) {
  return {
    id: t._id,
    subject: t.customSubject ?? t.subject,
    /** The real subject when you renamed the thread for yourself. */
    realSubject: t.customSubject ? t.subject : null,
    bounced: !!t.bounced,
    snippet: t.snippet,
    participants: t.participants,
    kind: t.kind,
    folder: t.folder,
    starred: t.starred,
    unread: t.unread,
    messageCount: t.messageCount,
    attachmentCount: t.attachmentCount,
    lastMessageAt: t.lastMessageAt,
    addressId: t.addressId ?? null,
    labels: t.labels ?? [],
    noReply: !!t.noReply,
    snoozedUntil: t.snoozedUntil ?? null,
    highlight: t.highlight ?? null,
  };
}
export type ThreadRow = ReturnType<typeof row>;

/**
 * A row as the client's thread store keeps it: the list row plus the two fields lists filter on that the row
 * leaves out (a sender inbox hides it from the inbox; Sent lists threads you've written in).
 */
export function syncRow(t: Doc<"threads">) {
  // Lists show at most three senders; a long thread's full list would ride along in every change and on disk.
  return { ...row(t), participants: t.participants.slice(0, 4), hidden: !!t.hiddenFromInbox, sentAt: t.lastSentAt ?? 0 };
}
export type SyncRow = ReturnType<typeof syncRow>;
