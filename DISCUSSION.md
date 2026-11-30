# EchoMail — Product & Architecture

**EchoMail** is a fast, beautiful, keyboard-first **desktop email client** (Electron) built on **Resend** (send/receive transport), **Convex** (database & realtime), and **Cloudflare R2** (attachments & large bodies).

| Phase | Theme | Ships |
|---|---|---|
| **0** | Foundations | Electron shell, design system, accounts, Resend connection, security baseline |
| **1** | Core Mail (MVP) | Domains, addresses, receive, read, compose, send, attachments, search, keyboard flow, Classic view |
| **2** | Productivity & Views | Undo/scheduled send, snooze, follow-ups, templates, rules, contacts, spam, unsubscribe, calendar invites, view modes, triage, Screener, onboarding, sender inboxes |
| **3** | Privacy & Addressing | Aliases, catch-all |
| **4** | Migration, Teams & Data | Import, shared inboxes, export, account deletion, 2FA |
| **5** | Broadcasts & Lists | Contact lists, signup forms, broadcast composer, scheduling, stats |
| **Later** | Parked | AI features, other platforms |

---

## Architecture

* **Resend = transport only.** All mail, folders, labels, read state, drafts and search live in Convex; attachments and large bodies in R2.
* **Unlimited addresses** per verified domain, using domain-level receiving instead of hosted inboxes.
* **Permanent history**: nothing depends on Resend's retention window.
* **Zero Resend API calls for UI actions**: navigating, archiving and searching are local to Convex, so the UI stays instant and the 10 req/s team limit is untouched.
* **Quota awareness**: read Resend's quota and rate-limit response headers to show a live usage meter and warn Free-tier users before the daily cap (sent and received mail both count).

> ⚠️ Verify against current Resend docs: inbox limits and pricing, OAuth 2.1 (PKCE), quota headers, received mail counting toward quota, `GET /emails/receiving`, and the contacts/segments + broadcasts APIs.

---

## Platform: Electron Desktop App

### Custom UI, Desktop Only
* **Every piece of UI is our own**: custom frameless window with our own title bar and window controls, custom menus, toggles, selects, dialogs and context menus. No native OS widgets inside the app.
* Built with **React + shadcn/ui** (Radix primitives + Tailwind), restyled by the **EchoMail design system**.
* **Laptop and desktop only.** Minimum window 1024 × 640; layouts tuned for 1280–1920 wide.
* **Look:** monochrome greys (no hue), dark first with a light theme. Rounded, refined, calm. Motion is short (120–240 ms) and only explains a change. Respects reduced motion.

### Identity (what makes it recognizable)
* **Layered greys.** A near-black window holds rounded content sheets; raised things sit one step lighter. Light theme mirrors every step.
* **Soft keycaps.** Buttons have a faint top highlight and soft shadow, and the key is printed on every button, menu item and row action.
* **One quiet cursor.** A short rounded bar marks the keyboard cursor; the open thread lifts onto a lighter grey.
* **Shape is category.** Circle = people, diamond = newsletters, square = receipts and records, triangle = updates. Bright = unread, dim = read.
* **Dashed means waiting.** Pending DNS, held images, senders in the Screener.
* **The echo line.** One line at the bottom of every screen: current mode, the keys that work here, and the echo of what just happened (with Z to undo). It replaces toasts and pop-ups. The command line rises from it.
* **Type.** Geist with tight tracking for titles; Geist Mono for times, counts, addresses and keys.
* **Echo rings** appear only at inbox zero and sign in.
* **Limits stay out of sight.** Quota and usage live in Settings › Usage and limits; the echo line warns only past a line the user picks (default 80%).

### Performance Budget
* Every action responds in **< 50 ms** (optimistic updates).
* **Cold start < ~1.5 s** to a usable inbox.
* Low memory; virtualized lists for large mailboxes.

### Security Baseline
* `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`; strict CSP.
* Narrow **preload** IPC API (files, notifications, keychain, open-external).
* No in-app navigation or new windows; links open in the system browser (`http:`, `https:`, `mailto:` only).
* Code signing and notarization for releases.

### Desktop Features
* New-mail notifications (per inbox), tray unread badge.
* Default `mailto:` handler; global quick-compose shortcut.
* Drag-and-drop attachments in and out; Save-As for attachments.
* Auto-update.
* Later: offline cache of recent mail.

---

## Product Principles

1. **Speed is the product.**
2. **Keyboard-first, and it teaches itself**: shortcut hints when the mouse is used, `?` cheatsheet, command palette.
3. **Choose your inbox style**: several view modes over the same data, with per-message overrides.
4. **Triage flow**: done, reply later, set aside, snooze, then a calm inbox-zero moment.
5. **Visible privacy**: trackers blocked by default and shown, aliases built in.
6. **Search that always works.**
7. **Calm, dense, readable design.**
8. **Focused and honest**: no bloat, no dark patterns, export anytime.
9. **Power features are optional toggles**; defaults stay simple.

---

