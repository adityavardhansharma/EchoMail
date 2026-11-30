# MailRow

One conversation in a list. Two layouts: stacked (default, beside a reading pane) and `layout="line"` (one 36–42px line for full-width views).

- Data: `from`, `subject`, `snippet`, `time`, `unread`, `count`, `attachments`, `starred`, `badges` (`{tone, label, icon}`).
- `selected`: the row lifts onto `lift`. `focused`: the keyboard cursor, a short rounded `ink` bar at the left edge. Hover: `lift` plus floating quick actions (Done, Reply later, Snooze, More).
- Unread: small `ink` dot, bold sender and subject. Read rows drop to `ink-soft`.
- Rows rise in with a 24ms stagger; done rows collapse out over `dur-slow`.
