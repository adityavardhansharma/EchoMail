# Button

The one clickable action. Every button is a soft keycap with its shortcut printed on it.

- `variant`: `primary` (one per area: Send, Compose, Approve; light gradient keycap), `secondary` (default: `key` → `raised` gradient, `edge` border, `shadow-key`), `ghost` (toolbars), `soft` (`lift` fill), `danger` (looks like secondary; the label carries the warning, e.g. "Delete forever").
- `size`: `sm` 28px, `md` 30px (`control-h`), `lg` 40px (sign in, empty states).
- `icon` / `iconRight`: an icon name. `kbd`: a key ("C") or chord (["Ctrl", "↵"]). Always show the key on primary actions.
- `loading` swaps the icon for a spinner and disables the button.
- Labels are verbs: "Send", "Approve", "Create inbox". Never "OK".
