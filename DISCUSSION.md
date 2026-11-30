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

## Phase 0 — Foundations

### 0.1 Design System
* EchoMail design system: tokens (color, type, spacing, radius, shadow, motion), shadcn-based components, and every app screen, in light and dark.

### 0.2 Create Account
1. **Connect Resend**: system browser opens Resend OAuth 2.1 (PKCE) requesting `full_access`, redirecting back via loopback (`http://127.0.0.1:<port>/callback`) or `echomail://oauth/callback`. API-key paste as fallback.
2. Code exchanged **server-side** in a Convex action; Resend tokens never reach the device.
3. Reject a Resend account already linked to another user (offer sign-in).
4. Choose **username + password**.
5. Provision:
   * Password hashed (`scrypt` / `Argon2id`).
   * Resend tokens / API key encrypted with **AES-256-GCM**.
   * Webhook (`email.received`, `domain.updated`) registered at `/webhooks/resend/{webhookId}`; Svix secret stored encrypted.
   * **Recovery codes** shown once.

### 0.3 Login
* Username + password on any device; Resend credentials refresh server-side in the background.

### 0.4 Sessions
* Convex auth token held directly by the app, stored with Electron **`safeStorage`** (OS keychain).
* Convex Auth or custom short-lived JWT + refresh token (decide before building).
* Logout deletes the local token and revokes the session.

### 0.5 Hardening
* Rate limiting and lockout on login and password reset.
* Every encrypted value carries a **`keyVersion`** so `ENCRYPTION_KEY` can rotate without a migration.

### 0.6 Password Recovery
* **Verify with Resend** (OAuth): matching Resend account may set a new password.
* **Recovery codes**: reset without Resend.
* **Risk:** someone who takes over the user's Resend account could reset the EchoMail password and read the full archive. Optional **2FA** (Phase 4) is required even after a Resend-based reset, closing this gap.

### 0.7 Revoked Access
* A `401` from Resend shows **Reconnect Resend**; no mail is lost.

---

## Phase 1 — Core Mail (MVP)

### 1.1 Domains
1. List domains (`GET /domains`).
2. Add domain + region (`POST /domains`, sending + receiving enabled); suggest a subdomain if the root already receives mail.
3. Show MX / SPF / DKIM records with copy buttons.
4. **Verify** (`POST /domains/{id}/verify`); per-record status (`not_started`, `pending`, `verified`, `failed`), live via `domain.updated`.
5. Addresses unlock once the domain is verified.
* No DNS hosting, no registrar integration; Resend holds DNS state.

### 1.2 Addresses & Inboxes
* **All Inboxes** plus one inbox per address (`me@`, `support@`, `billing@`), each with live unread counts.
* Instant switching (indexed Convex query filter).
* Replies default `From` to the address that received the message.

### 1.3 Receiving
1. `email.received` webhook → Convex `httpAction` at `/webhooks/resend/{webhookId}`.
2. Look up the secret by `webhookId`, verify the Svix signature, return `200` immediately.
3. Background action fetches the full email (`GET /emails/receiving/{email_id}`) and copies attachments to R2 right away (Resend download links expire in 1 hour).
4. **Idempotent**: `email_id` is unique; duplicates are skipped.
5. Reactive queries update every open window; a notification fires.
6. Periodic reconciliation catches missed webhooks.

### 1.4 Large Messages
* Inline base64 images move to R2 with rewritten `src`.
* HTML bodies over ~500 KB stored in R2 (`bodyR2Key` + `textSnippet` in Convex), keeping documents under Convex's 1 MB limit.

### 1.5 Threads
* Store `message_id`, `in_reply_to`, `references[]`; thread by headers.
* Subject + participants fallback only within ~7 days and exact participants (or disabled).
* New inbound reply moves an archived thread back to the inbox.

### 1.6 Safe Rendering
* Sanitize HTML (DOMPurify): no scripts, handlers, forms, embeds, `javascript:` URLs.
* Render in a **sandboxed iframe** (no scripts, no same-origin) with its own CSP.
* **Remote images blocked by default**; load per message or always for a sender; loaded through an **image proxy**.
* **Trackers-blocked badge** on messages.
* Links open in the system browser; real destination shown on hover; mismatches flagged.

### 1.7 Compose & Send
* Compose, reply, reply all, forward; `From` picker.
* Drafts autosave.
* EchoMail generates the **Message-ID** (`<uuid@user-domain>`) and sends it with `In-Reply-To` / `References`.
* Sent mail stored and searchable like received mail.

### 1.8 Attachments
* Private R2 storage.
* Opening or downloading checks ownership, then returns a **signed link valid ~5 minutes**.
* Drag-and-drop in compose and out of messages; Save-As dialog.

### 1.9 Search
* Per-message **`searchText`** (subject, sender, recipients, body excerpt), also for bodies stored in R2.
* Scoped by user, address and folder.
* Operators: `from:`, `to:`, `subject:`, `has:attachment`, `in:`, `is:unread`, `before:`, `after:`, `alias:`.

### 1.10 Keyboard Flow
* **Command palette** (`⌘K` / `Ctrl+K`) for every action.
* Shortcuts: `j`/`k`, `o`/`Enter`, `e` done, `#` trash, `s` star, `r` reply, `a` reply all, `f` forward, `c` compose, `/` search, `g i` inbox, `?` cheatsheet.
* Optimistic updates everywhere.
* Shortcut hint toast when an action is done with the mouse.
* **Classic view** (list + reading pane); inbox-zero screen.

### 1.11 Trash
* Auto-delete after 30 days, including R2 objects.

---

