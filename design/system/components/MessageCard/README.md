# MessageCard

One message in a thread. Earlier messages collapse to a single line; the latest is expanded.

- Data: `from`, `email`, `to`, `time`, `body` (array of paragraphs or a node), `attachments`, `starred`.
- Privacy strips: `trackers` shows "N trackers blocked · remote images hidden" with Load images; `via` shows the alias the mail arrived through (`raised`).
- In the app the body renders in a sandboxed iframe with sanitized HTML; this card is its frame.
- `children` slot for inline cards (calendar invite).
