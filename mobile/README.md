# EchoMail for Android

The phone app, in Kotlin with Jetpack Compose. It talks to the same Convex functions as the desktop app, by name,
and follows the design canvas (Overview, Gesture grammar, Haptic language, Catch up, Lessons).

## Layout

- `app/src/main/java/com/echomail/android/`
  - `data/` the Convex client (`Convex.kt`: HTTP calls plus live queries over Convex's sync WebSocket), the session,
    the thread store (`ThreadStore.kt`: the copy on the phone, a first page, then the `sync:changes` log, like
    desktop), triage actions with Undo, and the lessons.
  - `ui/` theme tokens and Geist type, the kit (buttons, fields, switches, tool rows), the page stack (`Nav.kt`:
    slide transitions and predictive back), and the shell (`Shell.kt`: one dock that stays across pages, the echo
    strip, sheets), and the haptic language (`Haptics.kt`).
  - `screens/` the list and places, swipe rows, thread, compose, Catch up, lessons.
  - `auth/` sign in, two-factor, sign-up with Resend (OAuth + PKCE through a Custom Tab and a 127.0.0.1 redirect,
    or an API key), password reset, recovery codes.
  - `settings/` and `tools/` the ten settings sections and every tool (aliases, domains, contacts, files, cleanup,
    broadcasts, lists, team).
  - `data/Notifier.kt` new-mail notifications: a WorkManager check every 15 minutes (`mail:latestInbound`), since
    there is no push service; `data/Mime.kt` reads .mbox/.eml for imports (a port of `convex/lib/mime.ts`).
- Phone-only settings (Settings › This phone): notifications, swipe lanes per place, haptics level, appearance.
  They're kept on the phone (SharedPreferences), not in Convex.
- `icons/` the canvas icon set; `scripts/icons.py` turns it into `res/drawable/ic_*.xml`.

## Build locally

Needs JDK 17+, Gradle 8.11 and the Android SDK (platform 35, build-tools 35).

```bash
gradle :app:assembleDebug
```

`ECHOMAIL_CONVEX_URL` overrides the deployment (production by default, like released desktop builds), and
`ECHOMAIL_RESEND_CLIENT_ID` turns on "Connect with Resend" (otherwise sign-up takes an API key).

## Tests and speed

```bash
gradle :app:testDebugUnitTest            # no device needed; CI runs this
gradle :app:connectedDebugAndroidTest    # a phone or emulator (some tests need Android 14+)
```

`MailPageOpenTest` times a newsletter from the push that opens it to the page being shown, and logs it under
`MailPageOpen`. Compare runs on the same device with each other, not across devices. On a real phone, Settings ›
This phone › Speed shows tap-to-visible times for the last emails opened.

`app/src/main/baseline-prof.txt` lists what is compiled ahead of time. A sideloaded APK gets no profile from a store,
so a new screen that must be quick has to be covered there.

## Signed release APKs

`.github/workflows/android.yml` builds a signed arm64 APK on every push to `mobile/` and attaches it to the GitHub
release on `main`, named with the desktop version (`v0.4.4` → `EchoMail-0.4.4-android.apk`). All builds are signed
with one key and `versionCode` is the run number, so each APK installs over the previous one as a normal update.

Create the key and the repository secrets once:

```bash
mobile/scripts/signing-key.sh              # you type the password
mobile/scripts/signing-key.sh --generate   # random password, saved to ~/.echomail/keystore-password.txt
```

It creates `~/.echomail/echomail-release.jks` (once) and stores four secrets: `ANDROID_KEYSTORE_BASE64`,
`ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. Back up the `.jks` file and its
password: without them no phone can install an update. Release builds refuse to build without the key.
