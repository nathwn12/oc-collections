# OpenCode Link Android app

In-repo Android app for `packages/oc-phone-link` (package `app.ocphonelink`,
versionName 2.5.0 / versionCode 20500, compile/targetSdk 36, minSdk 29).
Rebuilt in this repo by owner decision; it does not ship inside the npm
tarball (`files[]` in `../package.json` is an allowlist with no `android/`
entry).

## Build

Requires JDK 21 and the Android SDK (platform 36, build-tools 36.0.0).
On this host `JAVA_HOME` may point at JDK 11 — set it to the JDK 21 path
per invocation, and keep `GRADLE_USER_HOME` as-is (the dependency cache
lives there). Gradle is not on PATH; use the wrapper only:

```
gradlew.bat testDebugUnitTest
gradlew.bat assembleDebug
```

## Release signing

Fresh signing key (the old OpenCode Link keystore was lost, so installs of
app 2.4.0 must be uninstalled and the phone re-paired once; PC-side PIN and
device keys survive). Key material lives OUTSIDE the repo:

- keystore: `%USERPROFILE%\.android\oc-phone-link\release.keystore`
  (alias `oc-phone-link`, DN `CN=OpenCode Link, OU=Personal, O=Personal,
  L=Local, ST=Local, C=US`)
- passwords: `%USERPROFILE%\.android\oc-phone-link\keystore-passwords.txt`
  (`storePassword=` / `keyPassword=` lines), or env vars
  `OCPL_KEYSTORE_PASSWORD` / `OCPL_KEY_PASSWORD`. Overrides:
  `OCPL_KEYSTORE_PATH`, `OCPL_KEYSTORE_DIR`, `OCPL_KEYSTORE_PASSWORDS_FILE`.

If the keystore/passwords are absent, `assembleRelease`/`bundleRelease`
fail loudly — a release build never falls back to debug or unsigned
signing. Unit tests do not need signing material.

## Layout

- `app/src/main/java/app/ocphonelink/data/Models.kt` — pure protocol logic (payload parsing, fingerprint,
  PIN rule, port block, cookie rotation, error mapping); JVM-tested.
- `app/src/main/java/app/ocphonelink/data/BeaconClient.kt` — UDP discovery + pinned-TLS HTTPS client
  (`/info?pair=1`, `/setup`, `/auth`, `/health`, keyed proxy on 41340).
- `app/src/main/java/app/ocphonelink/data/PairingStore.kt` — Android-Keystore-encrypted pairing storage.
- `app/src/main/java/app/ocphonelink/ui/AppUi.kt` — single-activity Compose flow: Discover → Verify
  (short-code compare) → PIN entry (lockout countdown) → Paired. Paired home is a sessions drawer
  with live polling (list 5s, thread 2.5s while idle) and adaptive widths (centred capped at medium,
  permanent drawer plus thread at expanded).
- `app/src/main/res/drawable/ic_launcher_background.xml` /
  `ic_launcher_foreground.xml` + `app/src/main/res/mipmap-anydpi-v26/` — adaptive launcher
  icon traced from `../assets/icon.svg`; `app/src/main/res/values/themes.xml` is the
  matching dark window theme (`#0B0F14`). `BrandingTest` guards the icon,
  label, theme and Compose brand scheme so a bare rebuild cannot regress.
  The app is a thin client: OpenCode runs on the PC and the phone renders
  the beacon-proxied session API locally (see `app/src/main/java/app/ocphonelink/data/Sessions.kt`).
