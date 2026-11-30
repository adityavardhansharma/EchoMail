EchoMail is a keyboard-first desktop mail client (Electron, laptop and desktop only). The look is refined monochrome: layered greys, rounded sheets on a darker window, soft keycap buttons with their keys printed on them, one quiet cursor bar, shapes instead of category colours, and one line along the bottom of every screen that echoes what just happened. Dark is the main theme; light mirrors every step.

## Using this system

- Build the app in React with shadcn/ui (Radix + Tailwind). Map shadcn's CSS variables onto these tokens; never use shadcn's default palette or radii.
- Every control is our own component: no native OS selects, menus, checkboxes, title bar or window buttons.
- Components live in `components/bundle.js` as `window.EchoMail` (React 18). `EchoMail.screens` holds reference screens built from them.
- The full set of 27 app screens in this identity lives on the EchoMail Screens design canvas; it is the source of truth for layouts.
- Minimum window 1024 × 640. Design at 1280 × 800. No phone or tablet layouts.

## The six marks

Every screen carries all six. If a screen could belong to another app, one is missing.

1. **Layered greys.** Chrome sits on `window`; content sits on rounded `sheet`s (`radius-lg`, `line` border); floating and inset things sit on `raised`; selection lifts onto `lift`. No hue anywhere.
2. **Soft keycaps.** Buttons, keys and the active sidebar item use a `key` → `raised` gradient, an `edge` border and `shadow-key` (faint top `highlight`, soft `shade`). The one primary action per area uses `primary-top` → `primary` with `on-primary` text. The key is always printed on the face (`Kbd`).
3. **One quiet cursor.** The keyboard cursor is a 3px rounded `ink` bar at a row's left edge. The open thread's row lifts onto `lift`. No focus rings on rows, no inverted rows.
4. **Shape is category.** `Shape`: circle = people, diamond = newsletters, square = records (receipts, bookings, statements), triangle = updates. Bright `ink` = unread, dim `ink-faint` = read.
5. **Dashed means waiting.** Pending DNS records, held images, Screener senders, a warning line: a dashed `edge` outline, never a colour.
6. **The echo line.** `EchoLine` sits under every screen: a lifted mode chip, the echo of the last action in `ink` (with Z to undo), and the keys that work here. It replaces toasts and pop-ups; the command line rises out of it. Usage limits appear here only past the user's warning line.

## Voice

- Plain, short, calm. Past tense for what happened ("Archived", "Created Northwind Studio · 112 emails"); imperative for what to do ("Change the priority to 10, then check again").
- Sentence case everywhere, including section labels. No uppercase labels, no exclamation marks, no emoji.
- Name things the way people see them: inboxes, senders, aliases, splits, Screener, Feed, Records. Never mention internal parts (webhooks, Convex, R2).
- Buttons are verbs. Destructive buttons say exactly what is destroyed ("Delete forever"); there is no red, so the words carry it.

## Color

- Text: `ink` (primary, unread), `ink-soft` (snippets, read rows, inactive nav), `ink-faint` (times, counts, labels, placeholders). Each passes 4.5:1 on `window`, `sheet` and `raised` in both themes.
- Surfaces from back to front: `window` → `sheet` → `raised` → `key` / `lift`. `well` is recessed (inputs, segment tracks).
- Lines: `line` for hairlines between rows and around sheets; `edge` for control borders and dashed waiting outlines.
- Focus: inputs and chosen option cards get an `ink-faint` border plus a 3px `ring`; keyboard focus on controls is a 2px gap then 2px `focus`.
- Switches: `edge` track with `ink-soft` knob when off; `ink` track with `knob` when on.

## Type

- Geist for the interface, tight tracking on titles. Geist Mono for times, counts, addresses, DNS values, keys and metrics (tabular figures).
- `hero` for screen headlines (Screener count, Aliases, reports), `display` for thread subjects, `title` for panes and dialogs, `body` for messages, `ui` for rows and controls, `small` for snippets, `label` for section labels (sentence case), `mono`, `keycap`, `metric`.

## Shape and spacing

- Radii: `radius-key` 5px (keys), `radius-md` 8px (buttons, inputs, nav), `radius-row` 9px (mail rows), `radius-lg` 12px (sheets, cards, option cards, the window), `radius-xl` 16px (dialogs, the command line), `radius-full` (tags, switches).
- Weight comes from `shadow-key`, `shadow-card` and `shadow-float`, never from heavy borders. Do not stack a strong border and a large shadow.
- 4px grid. Rows pad `space-3`, cards `space-4`, screen headlines `space-6`, reading gutter `space-10`.

## Motion

- `dur-fast` for hover and press, `dur-base` for menus, segments, switches and the cursor bar moving, `dur-slow` for dialogs and rows leaving.
- `ease-out` entering, `ease-in-out` moving in place, `ease-spring` only for the switch knob and checkbox tick.
- Everything respects `prefers-reduced-motion`.

## Keyboard

- Every action has a key and every place shows it: on buttons, menu items, the command line and the echo line.
- Number keys pick between visible options (tabs, splits, send-later times, match-by options).

## Sender inboxes

- Any email can become an inbox under Senders: `NewInboxSheet` (B) matches a whole domain (default for custom domains) or one exact address (the only option for shared providers like gmail.com).
- The sheet shows the live match count; chosen option cards use `.em-opt`.

## Iconography

- Stroke icons on a 24px grid at 1.75px, round caps and joins, matching `lucide-react` names (`EchoMail.icons`). 15–16px in rows and nav, 14px in small controls.
- Icons inherit `currentColor`. No filled icons except the star. No emoji.

## Brand moment

- Concentric echo rings in `edge` appear only at inbox zero and sign in.
- There is no logo yet: a ringed dot plus the name in Geist 600 is the wordmark.
