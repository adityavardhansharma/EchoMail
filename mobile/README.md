# EchoMail for Android

The phone app, built with [Nitro UI](https://nitro-ui.com) (React and TypeScript on native Android views).
It talks to the same Convex functions as the desktop app and follows the design canvas
(Overview, Gesture grammar, Haptic language, Catch up).

## Layout

- `src/` app code. `index.tsx` loads `runtime/shims.ts` first (a browser-style WebSocket over
  `nitro-networking`, plus `TextEncoder`/`randomUUID`), so the stock Convex client runs on Hermes.
- `src/store.ts` the thread store: copy on the phone, first page, then the `sync:changes` log, like desktop.
- `src/actions.ts` triage with instant updates and Undo in the echo strip.
- `src/rows.tsx` swipe rows (90 dp short lane, 200 dp far lane, haptics per lane).
- `Modules/Haptics` a Kotlin Nitro module for the haptic language.
- `android/` the native project (committed; Nitro UI has no generated native projects).

## Run locally

Needs Bun, JDK 17, Android SDK 36, NDK 29.0.14206865 and CMake 3.22.1 (`nitro-ui-cli/docs/installation.md`).

```bash
bun install
bun run typecheck
bun run start            # dev server; press a to open on a connected phone
```

`src/config.ts` points at production, like released desktop builds.

## Signed release APKs

`.github/workflows/android.yml` builds a signed arm64 APK (every current Android phone) on every push to `mobile/` and attaches it to a
GitHub release on `main`, named with the desktop version (`v0.4.4` → `EchoMail-0.4.4-android.apk`). All builds
are signed with one key, and `versionCode` is the run number, so each
APK installs over the previous one as a normal update.

Create the key and the repository secrets once:

```bash
mobile/scripts/signing-key.sh              # you type the password
mobile/scripts/signing-key.sh --generate   # random password, saved to ~/.echomail/keystore-password.txt
```

It creates `~/.echomail/echomail-release.jks` (once) and stores four secrets: `ANDROID_KEYSTORE_BASE64`,
`ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. Back up the `.jks` file and its
password: without them no phone can install an update.

Release builds refuse to fall back to the debug key.
