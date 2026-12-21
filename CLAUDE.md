# EchoMail

Electron desktop mail client (electron-vite + React renderer) on a Convex backend (`convex/`), Resend for mail, Cloudflare (R2 + Workers) for storage/edge delivery. Packaged with electron-builder; released by `.github/workflows/release.yml`.

## Stack constraints

- **Never stop using Electron or Cloudflare.** Keep Electron (Chromium rendering/typography/sandboxing) for the desktop app and Cloudflare (R2/Workers) for blob storage and edge delivery; optimize within this stack rather than proposing replacements like Tauri/WebView or dropping Cloudflare.

## Shipping to `main`: keep the backend in step

The app and the Convex backend ship separately. **Released apps talk to the production deployment (`silent-echidna-641`), which is not updated by merging or by the release workflow.** If the client calls a function or argument production doesn't have, it fails (this is how 0.3.0 sign-in broke: the app sent `deviceId` to a 0.2.0-era backend).

Every time a feature lands on `main`:

1. **Deploy Convex to production** when anything under `convex/` changed since the last deploy:
   ```bash
   pnpm exec convex deploy -y
   ```
   It prints `[Production] ... silent-echidna-641` and ends with `Deployed Convex functions`. Schema validation runs first; if it fails, nothing changed — fix the data/schema before going on.
2. **Check new backend env vars**: diff `process.env.*` used in `convex/` against the last deployed version and set any required ones on production (Convex dashboard or `pnpm exec convex env set --prod`).
3. **Verify** a function that only exists in the new code responds on production (e.g. `curl -X POST https://silent-echidna-641.convex.cloud/api/query -H 'Content-Type: application/json' -d '{"path":"<module>:<fn>","args":{...},"format":"json"}'` returns `"status":"success"`, not `Server Error`).
4. **Then** cut a release: bump `version` in `package.json` (`chore(release): x.y.z`), push, and run the workflow (`gh workflow run release.yml -f version=x.y.z -f draft=false -f prerelease=true`). Releases so far are pre-releases.
5. If GitHub Actions vars changed (`RENDERER_VITE_CONVEX_URL`, `MAIN_VITE_RESEND_OAUTH_CLIENT_ID`, `MAIN_VITE_STORAGE_HOSTS`), update them before the release run.

Backend changes must stay backward compatible with the previous released app until users update (add optional args, don't remove or rename public functions in the same release).

One-off data jobs after a deploy that adds them (each is idempotent and safe to re-run):
- `pnpm exec convex run --prod senderInboxes:backfillCounts`: stores unread counts on sender inboxes made before counts were stored (until then they're counted the old, scanning way).

## Performance

- Thread lists come from the client's thread store (`src/renderer/src/lib/syncStore.tsx`), kept current by delta sync (`convex/sync.ts`: a per-user change log written by a threads trigger). Don't add a per-list subscription; filter the store. A new list field must go in `syncRow` (`convex/lib/threadRow.ts`) and bump `STORE_VERSION`.
- Received mail is written by the inbound queue's drain (`convex/inbound.ts`), in batches. Don't write to per-user documents from ingest actions directly.
- Opening speed: closing the main window hides it (`src/main/lifecycle.ts`), so a reopen is instant; only Quit / Ctrl+Q exits. `pnpm bench:launch <installed command>` times a real launch (an AppImage adds ~3 s per cold start; pacman/deb installs don't).
- The package ships no `node_modules`: main/preload/renderer bundle every dependency (`externalizeDeps: false`), so all packages are devDependencies. `pnpm build` also writes `out/THIRD_PARTY_LICENSES.txt` (scripts/licenses.mjs), shipped in resources. Tray icons are generated from `build/icon.svg` by `scripts/tray-icons.mjs`.
- `pnpm bench` measures (needs the local backend with `ECHOMAIL_BENCH=1`; the app benchmark opens windows), `pnpm bench:check` compares results with `scripts/bench/budgets.json`. CI checks the HTML pipeline budget.

## Android app (`mobile/`)

- Kotlin + Jetpack Compose, built with Gradle (no wrapper: Gradle 8.11.1 in CI). Not part of the pnpm workspace or the desktop typecheck; `gradle :app:testDebugUnitTest` in `mobile/` checks it (CI runs it too).
- Same Convex functions as desktop, by name (`Api.q/m/a` and `live(...)` add the session token); talks to production. The backend-compatibility rule above covers the phone too: released APKs keep calling what they were built against, so add optional args only.
- Lists come from the phone's own thread store (`data/ThreadStore.kt`), fed by `sync:snapshot` and `sync:changes` like desktop. Don't add a per-list subscription.
- Opening mail fast depends on: bodies and built pages ready before the tap (`data/ThreadPrefetcher.kt`, `RenderCache`), WebViews made ahead (`screens/WebViewPool.kt`; every client must extend `MailClient`, or Android killing the page renderer kills the app), and pages mounted during the slide, not after. `MailPageOpenTest` measures it.
- Thread rows are saved in SQLite (`EchoDb.saveRows`), changed rows only. Change a row through `ThreadStore.put`, or its lists go stale.
- Remote images go through the Worker's `GET /i` when `files:edgeAccess` gives a pass (production needs `EDGE_IMAGE_PROXY=1`, set after the Worker is deployed). Deploy `workers/blobs` by hand with `npx wrangler deploy`; nothing else does.
- The dock belongs to the shell (`ui/Shell.kt`); a page sets its contents with `ProvideDock`. Pages slide in `ui/Nav.kt`; every page in the stack stays composed.
- `settings.phoneLessonsAt` records that an account has seen the phone lessons (separate from desktop `onboarded`).
- New-mail notifications are a WorkManager check every 15 minutes (`data/Notifier.kt`), not push. Phone-only preferences (swipes, haptics, appearance, notifications) live in SharedPreferences, not Convex.
- `.github/workflows/android.yml` builds a signed APK (secrets from `mobile/scripts/signing-key.sh`; the key lives in `~/.echomail/`). Version name = the desktop version in `package.json`, versionCode = run number; pushes to `main` attach `EchoMail-<version>-android.apk` to the `v<version>` release. Bumping the desktop version bumps the phone too.

## Gotchas

- `.env.local` points at the **dev** deployment (`shocking-cobra-976`). A local `pnpm build` + `electron-builder` package talks to dev, not production. Session tokens are stored per deployment (`session-<host>.bin` in userData), so a local build can't sign the installed app out, but don't use a local package to judge production behaviour; set `RENDERER_VITE_CONVEX_URL` to production for that.
- Electron fuses live in `electron-builder.yml`. `grantFileProtocolExtraPrivileges` must stay `true` while the renderer is loaded with `loadFile()` from `app.asar` — turning it off gives a black window (`ERR_FILE_NOT_FOUND`).
- macOS signing: the workflow builds unsigned unless the `CSC_LINK` secret is set (empty secrets are dropped; an empty `CSC_LINK` breaks electron-builder).
- Run `pnpm typecheck` and `pnpm exec vitest run src convex` before pushing. Integration tests (`tests/`) run against the local anonymous Convex backend, not `.env.local`'s cloud deployment.
