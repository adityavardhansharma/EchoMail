# EchoLine

One line along the bottom of every screen: where you are, which keys work here, and what just happened. It replaces toasts and pop-ups, and the command line rises out of it.

- Props: `mode` (current place, in a lifted chip), `message` (echo of the last action, in `ink`), `undo` (shows Z undo), `keys` (`[[keys], label]` pairs for this screen), `live` / `liveLabel`.
- Messages are past tense and short: "Archived", "Created Northwind Studio · 112 emails".
- Limits appear here only once usage passes the user's warning line.
