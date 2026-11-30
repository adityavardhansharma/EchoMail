# Icon

Stroke icons on a 24px grid at 1.75px, drawn with `currentColor`.

- Props: `name` (one of `EchoMail.icons`), `size` (default 16), `filled` (stars), `strokeWidth`, `label` (only when the icon carries meaning on its own).
- In the app, use `lucide-react` with the same names and stroke width; this set mirrors it.
- Sizes: 14 in small buttons and badges, 16 everywhere else, 18 in headers, 22 in empty states.
- Color comes from the parent: `ink-soft` at rest, `ink` on hover, `ink` when active.
