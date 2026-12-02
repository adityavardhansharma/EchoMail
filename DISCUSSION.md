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
| **6** | Agents | Local MCP server: every inbox feature for AI agents, plus bulk work, with scoped keys, an activity log and undo |
| **Later** | Parked | AI features, other platforms |

---

## Architecture

* **Resend = transport only.** All mail, folders, labels, read state, drafts and search live in Convex; attachments and large bodies in R2.
* **Unlimited addresses** per verified domain, using domain-level receiving instead of hosted inboxes.
* **Permanent history**: nothing depends on Resend's retention window.
* **Zero Resend API calls for UI actions**: navigating, archiving and searching are local to Convex, so the UI stays instant and the 10 req/s team limit is untouched.
* **Quota awareness**: read Resend's quota and rate-limit response headers to show a live usage meter and warn Free-tier users before the daily cap (sent and received mail both count).

> ⚠️ Verify against current Resend docs: inbox limits and pricing, OAuth 2.1 (PKCE), quota headers, received mail counting toward quota, `GET /emails/receiving`, `POST /emails/batch`, `PATCH`/`DELETE /webhooks/{id}`, and the email.delivered / opened / clicked / bounced / complained event payloads.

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
* **Decided:** an opaque 256-bit session token per device, stored with Electron **`safeStorage`** (OS keychain); Convex keeps only its SHA-256 and every function takes the token as an argument. 90-day sliding expiry.
* Logout deletes the local token and revokes the session; a password change or reset revokes every session.
* **Which Resend account?** Resend returns no account id, so EchoMail identifies an account by the webhook it registered there (`/webhooks/resend/<routeId>`). Used for the duplicate check, "Verify with Resend" resets and reconnects.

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

### Phase 1 Decisions
* **Storage:** R2 when `R2_*` is set on the deployment; otherwise Convex file storage, so local development needs no bucket. Every file goes through one ownership-checked action that returns a link valid ~5 minutes.
* **Received mail** is fetched with `html_format=cid`: inline images stay attachments we store, and stray `data:` images are moved out of the HTML too.
* **Unknown recipients** on a verified domain are dropped until catch-all (Phase 3). Each Resend email id is recorded once (stored or dropped), so webhook retries and the 10-minute reconciliation never double up.
* **Threading:** `In-Reply-To` / `References` first; then same normalized subject and exact participants within 7 days. A reply to an archived thread returns it to the inbox; trash stays trash.
* **New sent conversations** are filed under Done and Sent, not the inbox.
* **Mail frames** can't be measured without same-origin access, so their height is estimated from structure and they scroll past it. Link destinations show as the native tooltip.
* **Categories** are a first guess at ingest (list headers → newsletter, receipt-like subjects → record, no-reply senders → update, else people), shown as row shapes; Phase 2 adds overrides.
* **Folders in Phase 1:** Inbox, Starred, Sent, Done, Trash, Drafts. Reply later, Set aside and Snoozed arrive with Phase 2.

---

## Phase 2 — Productivity & Views

### 2.1 Undo & Scheduled Send
* Undo send: ~10 s hold via the Convex scheduler.
* Send later at a chosen time.

### 2.2 Snooze
* Thread returns to the inbox at a chosen time.

### 2.3 Follow-Up Reminders
* "Remind me if no reply in N days"; returns the thread with a **No reply yet** badge; cancelled when a reply arrives.

### 2.4 Templates, Snippets & Signatures
* Templates and snippets from the command palette, with variables (`{{firstName}}`, `{{date}}`).
* Signature per address.

### 2.5 Rules
* Conditions (from, to/alias, subject, attachment, list header) → actions (label, move, skip inbox, mark read, star, forward, archive).
* Run at ingest; "Create rule from this message".

### 2.6 Contacts
* Built automatically from correspondence; ranked autocomplete; per-person thread history.

### 2.7 Unsubscribe & Newsletters
* One-click unsubscribe via `List-Unsubscribe` / `List-Unsubscribe-Post`.
* Newsletters grouped away from personal mail.

### 2.8 Spam
* SPF / DKIM / DMARC results from `Authentication-Results`.
* Spoofing, mismatched `Reply-To`, known-bad patterns.
* Mark as spam / Not spam builds per-user block and allow lists.

### 2.9 Calendar Invites
* Event card from `.ics`; Accept / Tentative / Decline replies; add to calendar.

### 2.10 Categories
* Each message tagged at ingest: **People, Newsletters, Receipts, Notifications**, plus custom splits from rules, addresses or aliases.
* Per-message override and per-sender default.
* All view modes read the same categories, so switching is instant.

### 2.11 View Modes
Chosen in settings (global or per inbox), switchable from the command palette.

1. **Classic**: one list with a reading pane.
2. **Tabs**: category tabs (Primary · Updates · Newsletters · Receipts) with counts.
3. **Streams**: three places: **Inbox** (people), **Feed** (newsletters as a readable scrolling feed), **Records** (receipts and notifications).
4. **Split**: splits across the top (Important · Other · custom); `Tab` cycles.
5. **Sections**: one list grouped into collapsible sections (Pinned · People · Notifications · Newsletters) with bulk actions.

**Focus Mode** on top of any view: one message at a time, full-window; `E` done, `L` reply later, `H` snooze, `Enter` reply.

### 2.12 Triage
* `E` done, `L` reply later (cleared in one pass), **Set aside** for reference, `H` snooze.
* Inbox-zero moment.

### 2.13 Screener (Optional Toggle)
* Off by default; global, per inbox, or per alias.
* First-time senders wait in the Screener; **Approve** (optionally into a category) or **Block**.
* People you emailed first are auto-approved.

### 2.14 Onboarding
* Interactive shortcut tutorial on a sample inbox; shortcut coach.

### 2.15 Sender Inboxes
Turn any sender into its own inbox in the sidebar, from any email.

* **Create:** select an email → **New inbox from sender** (`B`, right-click, or command line).
* **Match by:**
  * **Exact address** (`dana@gmail.com`): the only option for shared providers (gmail.com, outlook.com, icloud.com and similar), detected automatically.
  * **Whole domain** (`@northwind.studio`): the default for custom domains, so everyone at that company lands together.
* **Live count** before creating: "112 emails from 6 people".
* **Name** defaults to the sender or company name; editable.
* **Options:** keep the mail in the main inbox too (default on) or move it out; include your replies so whole threads show (default on).
* **Retroactive:** existing mail matches immediately, new mail on arrival.
* **Edit later:** add more addresses or domains to the same inbox, remove rules, rename, reorder, or delete the inbox (mail is never deleted, only the view).
* **Sidebar:** a **Senders** section with unread counts; drag to reorder.
* Built as a saved filter in Convex (indexed by sender address and sender domain), so opening one is as instant as any other inbox and costs no Resend calls.

### Phase 2 Decisions
* **Triage places are folders:** Inbox, Reply later, Set aside, Snoozed, Screener, Spam, Done, Trash. A new reply brings Done, Snoozed and Set aside threads back; Reply later, Screener, Spam and Trash keep them. Replying from Reply later moves the thread to Done.
* **Keys:** `A` is now Set aside, so reply all moves to `Shift+R`. `P` pins (same as `S`), `H` snoozes, `M` moves to a category, `T` labels, `B` makes a sender inbox, `!` marks spam, `Shift+F` enters Focus.
* **Undo send and send later** both queue the draft on the Convex scheduler (default hold 10 s, 0 to turn it off). `Z` cancels the job and the draft comes back to edit. Scheduled messages show under Drafts.
* **Snooze and follow-ups** come back through a one-minute job. A follow-up fires only when nothing arrived after my last message.
* **Categories:** a first guess at ingest, overridden per thread with `M`, or per sender ("also for future mail"), which is remembered with the sender's approval.
* **Spam:** a small score from SPF / DKIM / DMARC, a Reply-To on another organization, look-alike domains and scam wording (5 or more goes to Spam, with its reasons shown). Mark as spam blocks the sender; Not spam allows them. Images stay off in Spam.
* **Screener:** a sender is known if I wrote to them, or they wrote before the Screener was switched on. Blocked senders go to Spam (nothing is dropped). It can be set per inbox.
* **Rules** match on from, to, subject, files and mailing list, all conditions together, in order. Forwards are sent from the receiving address.
* **Unsubscribe:** one-click POST (RFC 8058) when offered, else an email to the list's mailto, else the sender's page opens in the browser.
* **Invites:** answers are a `METHOD:REPLY` calendar file sent to the organizer. Add to calendar saves the `.ics` file.
* **Custom splits** are saved searches. Labels are free text on threads and searchable with `label:`. `with:` finds a person's whole history.
* **Upgrading from Phase 1:** run `npx convex run mail:backfillSenders` once to index senders and build contacts from existing mail.

---

## Phase 3 — Privacy & Addressing

Regular addresses and inboxes stay as in Phase 1. **Aliases** are a separate privacy layer.

### 3.1 Aliases
* **Create**: random (`quiet.fox.82@relay.domain`) or custom (`netflix@relay.domain`), with a label and note.
* **Destinations** (one or more):
  * **An EchoMail inbox**: reply straight from the alias.
  * **An external mailbox** (verified first): forwarded through **reverse aliases**; replies come back through EchoMail and go out from the alias.
* **Send from an alias** via the `From` picker.
* **Global shortcut** creates an alias, asks for a label, copies it to the clipboard. Also in the tray menu.
* **Alias subdomain** (e.g. `relay.domain.com`) keeps aliases apart from real addresses.
* **Disable** (reversible) or **delete** (permanent).
* **Leak detection**: per-alias stats and a warning when unrelated senders appear.
* Aliases feed categories and splits.
* **Deliverability**: forwards are sent from the user's domain via the reverse alias (DKIM-signed), never spoofing the original sender.
* **Quota**: delivery to an EchoMail inbox = 1; external forward or reverse-alias reply = 2.

### 3.2 Catch-All (Optional Toggle)
* Off by default; per domain or subdomain (ideally the alias subdomain).
* First message to a new address auto-creates an alias.
* Disabled aliases stay blocked.
* When off, unknown recipients are dropped (still counted by Resend).

### Phase 3 Decisions
* **Aliases and real inboxes never share an address:** new aliases default to the domain marked `forAliases` (typically a `relay.` subdomain) and reserve the `rv.` prefix for reverse aliases.
* **Outside mailboxes** must confirm via a one-time `/destinations/verify` link before any alias can forward to them.
* **Reverse aliases** (`rv.<12 chars>@<alias-domain>`) are minted per `(alias, external destination, sender)`; replies from the confirmed outside mailbox are relayed back out from the alias address without exposing the outside address, and strangers mailing a reverse alias are blocked.
* **Leak detection:** an alias trusts the organization domain of its first sender (and any explicitly trusted later); mail from other organizations flags a leak warning with one-click disable or trust.
* **Catch-all** is off by default per domain, creates a labeled alias on first mail into the chosen inbox, and keeps turned-off or deleted aliases permanently blocked.
* **Quick alias:** `CommandOrControl+Shift+A` (or `New alias` in the tray menu) opens the quick-alias sheet and copies the new address to the clipboard.

---

## Phase 4 — Migration, Teams & Data

### 4.1 Import
* `.mbox` and `.eml`, stream-parsed locally, uploaded in batches (attachments → R2, messages → Convex).
* Dedupe by `Message-ID`, rebuild threads, map labels; progress and resume.
* No Resend quota used.

### 4.2 Shared Inboxes
* Invite EchoMail users to an address; sending uses the owner's Resend connection.
* Assign threads; status open / pending / done.
* Internal notes; live presence (viewing / replying).
* Roles: owner, member, viewer.

### 4.3 Export
* Full export as `.mbox` or `.eml` zip with attachments.

### 4.4 Account Deletion
* Removes Convex data and R2 objects, the Resend webhook, and stored Resend tokens.

### 4.5 Two-Factor Authentication
* TOTP, required at login and after any Resend-based reset.
* Passkeys later (check Electron WebAuthn support).

### Phase 4 Decisions
* **Import** is parsed in the desktop app (mbox chunks read by byte offset, .eml sets by file index). Files and large bodies upload straight to storage; Convex only stores messages. The offset is saved after each batch, so an import resumes after a restart (the app remembers the picked file locally; Convex only sees a fingerprint).
* **Dedupe** by Message-ID per account; mail without one gets a stable synthetic id. Already-known messages skip their uploads. Threads rebuild through the same header + subject matching as live mail.
* **Folders and labels** come from `X-Gmail-Labels` / `X-Keywords` / `X-Folder` (Inbox, Spam, Trash, Starred, Unread, the rest as labels). Mail with no folder info goes to Done or the inbox, as chosen. Past correspondents count as known for the Screener.
* **Export** pages messages with 5-minute links to their files; the app downloads them and writes one .mbox (mboxrd) or a zip of .eml files. Folder, read state, pin and labels are written as `X-Keywords`, so an export imports back as it was.
* **Shared inboxes** keep mail in the owner's account. Members are invited by username and accept in Settings › Team. Members reply from the shared address through the owner's Resend connection; viewers read and leave notes. A team reply sets the thread to pending; any reply from outside opens it again.
* **Presence** is a heartbeat every 10 s (viewing, replying); anything older than 30 s is gone.
* **Two-factor** is TOTP (SHA-1, 30 s, 6 digits) with one step of drift and no code reuse. A right password (or a Resend reset) returns a 10-minute ticket that the code completes; five wrong codes burn it. Recovery codes stand in for the app.
* **Account deletion** needs the password (and code), deletes EchoMail's webhook in Resend, revokes the OAuth grant, then removes every row and stored file in bounded chunks.

---

## Phase 5 — Broadcasts & Lists

Sent through Resend's batch email API, one personal email per contact (see Phase 5 Decisions).

### 5.1 Lists
* Create lists (e.g. "Product updates", "Customers"); contacts with name, email, custom fields, tags.
* Add manually, **import CSV**, or collect via signup form.
* Subscribed / unsubscribed / bounced / complained status per contact.
* Segments by field, tag or engagement.

### 5.2 Signup Forms
* Hosted signup endpoint (Convex `httpAction`) plus embeddable form snippet for the user's website.
* **Double opt-in** confirmation email.

### 5.3 Broadcast Composer
* Rich editor with blocks (heading, text, image, button, divider), templates, and personalization variables.
* Choose `From` address and list/segment.
* Desktop and mobile preview, dark-mode preview, **send test**.
* Mandatory unsubscribe link and physical address footer.
* Send now or **schedule**.

### 5.4 Stats
* Delivered, opened, clicked, bounced, unsubscribed, from Resend webhooks.
* Per-broadcast report and per-contact activity.

### 5.5 Replies
* Replies to a broadcast land in the chosen EchoMail inbox, threaded under the broadcast.

### Phase 5 Decisions
* **One email per recipient** through Resend's batch endpoint (100 per request, ~600 ms apart, retried with backoff), not Resend's own broadcast feature: every contact gets their own variables, unsubscribe link and stats. Each recipient counts toward the Resend quota, which the send step says.
* **Recipients are fixed** when sending starts; anyone who unsubscribes before their batch is skipped. A broadcast that stops (e.g. quota) keeps its queue and resumes with "Send the rest".
* **Stats** come from the webhook's delivered, opened, clicked, bounced and complained events (subscribed once per account). Opens and clicks count once per recipient; a click implies an open. Hard bounces and spam reports take the contact off the list for good; imports never resubscribe them.
* **Unsubscribe** links carry an HMAC-signed contact id (nothing stored, nothing guessable). The link opens a one-button page; one-click `List-Unsubscribe-Post` works from mail apps.
* **Signup forms** post to `/forms/<id>` (form-encoded or JSON, CORS open), with a honeypot field and a per-visitor limit of 20 an hour. Double opt-in sends a signed confirm link from the chosen address.
* **Footer** (unsubscribe + postal address from Settings › Broadcasts) is added to every email and can't be removed; no postal address, no sending.
* **Replies** thread through a root message id every email references; the thread lives in the chosen inbox.

---

## Phase 6 — Agents (MCP)

AI agents work in EchoMail through a **local MCP server**: everything a person does in the app, plus bulk work no person would click through.

### 6.1 The Server
* Runs on the user's machine over stdio: `EchoMail --mcp` (packaged app) or `pnpm mcp` (development). The agent app starts it; nothing listens on a port.
* A thin translator. Every permission, limit, log entry and undo lives in **Convex**, so a copied key can't do more than the key allows, and a remote endpoint can be added later without rewriting anything.
* Configured with two environment variables: `ECHOMAIL_AGENT_KEY` and, optionally, `ECHOMAIL_CONVEX_URL`.

### 6.2 Agent Keys (Settings › Agents)
* A named key per agent, shown once (`emk_…`), stored as a hash, revocable, with an optional expiry. A password change or reset revokes every key.
* **Scopes:**
  * `read`: lists, search, threads, files, contacts, settings
  * `organize`: triage, labels, categories, Screener, undo
  * `draft`: write and edit drafts
  * `send`: send, unsubscribe, invite answers, forwarding rules
  * `configure`: rules, aliases, sender inboxes, templates, splits
  * `destroy`: delete forever
* New keys get `read`, `organize` and `draft`. **Without `send`, an agent can only draft**: a person sends from the app.
* **Send hold:** mail an agent sends waits under Scheduled for a chosen number of minutes (default 5) so a person can stop it. 0 sends at once.
* **Send cap:** at most N sends an hour per key (default 20), in a fixed window.
* "Connect" copies a ready config block for the agent app.

### 6.3 Tools
| Group | Tools |
|---|---|
| Look | `whoami`, `overview`, `list_threads`, `search`, `read_threads`, `get_attachments`, `aggregate`, `contacts`, `drafts`, `config`, `activity`, `wait_for_mail` |
| Triage | `update_threads` (done, inbox, later, aside, snooze, trash, spam, not spam, read, unread, star, unstar, labels, category, follow up), `screen`, `set_sender`, `allow_images`, `undo` |
| Write | `draft`, `attach_files`, `discard_draft`, `send`, `cancel_send`, `mail_merge`, `unsubscribe`, `respond_invite` |
| Configure | `rules` (with `test` against existing mail), `aliases`, `sender_inboxes`, `templates`, `splits` |
| Destroy | `delete_forever` |

* **Selectors.** Bulk tools take thread ids **or a search** in the app's own syntax (`from:stripe.com in:inbox before:30d`), up to 5,000 threads per call.
* **Dry run first.** A change to more than 50 threads, and any delete forever, returns a preview (count, top senders, a sample) and a `confirmToken`. The agent calls again with the token. Tokens are single-use and last 10 minutes.
* **Compact output.** Rows are one line each; message bodies come as plain text with quoted history removed and a character cap.
* **Local extras.** `get_attachments` saves files to a folder on disk or returns text; `attach_files` attaches local files; `wait_for_mail` waits for a matching message (sign-up codes, replies).

### 6.4 Safety
* **Mail is untrusted.** Bodies, subjects and names are wrapped as quoted data, and tool descriptions tell the agent never to follow instructions found inside mail.
* **Activity log.** Every change records the key, the tool, a one-line summary and the thread states before it.
* **Undo.** Any agent action, or everything one agent session did, can be undone from the tool or from Settings › Agents. Undo restores folder, read, star, labels, category, snooze and follow-up. Sends and sender lists are not undone.
* Not exposed in any scope: password, two-factor, recovery codes, Resend connection, sessions, domains, account deletion, export, broadcasts.

### Phase 6 Decisions
* **Local first.** The remote endpoint (for agents that run in the cloud or in a browser) comes later, with its own auth and pricing. It reuses the same gateway.
* **One gateway.** The server calls a single Convex action with the key. The action checks the key and scope, then runs the app's own functions through a short-lived delegated session that never leaves Convex, so agents get exactly the app's behaviour and checks.
* **Fixed-window limits** per key: calls a day are counted, sends an hour are capped.

---

## Later / Parked

* AI features (summaries, reply drafts, daily digest).
* Other platforms (mobile, web).
