# OpenCode Link Android app

WebView wrapper for `packages/oc-phone-link` (package `app.ocphonelink`,
versionName `2.7.0` / versionCode `2100000000`, compile/targetSdk 36, minSdk
29). The versionCode is high on purpose, so a sideloaded build replaces an
installed one instead of being rejected as a downgrade. No version checks, no
native sessions UI, no PIN/biometric/lockout, no mic or camera permissions.
Rebuilt in this repo by owner decision; it does not ship inside the npm tarball
(`files[]` in `../package.json` is an allowlist with no `android/` entry).

## How pairing works

The beacon that answers the app is the plugin in `../`; installing it is
`opencode plugin add oc-phone-link` plus a restart, and the Windows x64 tray
binary ships inside that npm package and is spawned by the beacon. There is
no separate installer for the PC side.

1. The Windows tray shows a 6-digit pair code (rule `^[0-9]{6}$`).
2. The phone discovers the PC (`/info?pair=1`) or takes `host` / `host:port`.
3. The phone enters the code once. `POST /pair {code, device, name}` returns
   the device key; the beacon stores only its SHA-256 hash and keeps device
   keys until revoked.
4. Paired home is a full-screen WebView on the beacon proxy with the device
   key as cookie `ocpl_key` and header `x-ocpl-key`. The proxy answers
   `401 {ok:false,error:"pair"}` when the key is missing or revoked, and the
   app shows the "no longer paired" overlay.

TLS: the beacon cert fingerprint is pinned after `/info?pair=1`
(trust-on-first-use, then exact SHA-256 match, `Fingerprint.matchesPinned`).
`onReceivedSslError` proceeds only on an exact pin match; otherwise it cancels
and shows the certificate-changed / re-pair overlay.

Protocol endpoints used: `GET /info?pair=1`, `POST /pair`, `GET /health`,
keyed proxy on 41340. `/setup`, `/auth` and `/request` are not used.

Pairing storage: the device key and the pinned fingerprint are AES-GCM
encrypted under an AndroidKeyStore key (`ocpl-pairing`, alias
`app.ocphonelink.device-key`); the base URLs, PC name and port pair are
stored alongside them. `clearPairing()` drops the device key and both base
URLs but keeps the pinned fingerprint, so a re-pair to the same PC skips the
fingerprint step while a cert change still fails the pin check. Unpairing the phone does not
revoke its key on the PC - revoke it in the panel, the tray or with
`oc-phone-link reset`. There is no dedicated "Forget" or "Disconnect"
button in the UI in this tree (unverified as a feature); the UI offers
"Re-pair with your PC" and "Re-discover / re-pair".

## Permissions

The manifest declares only `INTERNET`, `ACCESS_NETWORK_STATE` and
`ACCESS_WIFI_STATE`, plus the build's own
`app.ocphonelink.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`.
`android:usesCleartextTraffic="false"`, so the pinned HTTPS proxy is the
only transport. No mic, camera or biometric permission and no `FLAG_SECURE`
in this tree; `AppUiSourceTest` guards that no runtime permission is granted.

## Layout

- `app/src/main/java/app/ocphonelink/data/Wrapper.kt` — pure protocol logic:
  `PairCode`, `ManualAddress`, `InfoPayload`, `PairingInfo`, `Json`,
  `Fingerprint`, `Health`, `PortBlock`, `PairRequest`, `BeaconError`.
- `app/src/main/java/app/ocphonelink/data/BeaconClient.kt` — UDP discovery,
  pinned-TLS HTTPS client (`fetchPairingInfo`, `pair`, `fetchHealth`).
- `app/src/main/java/app/ocphonelink/data/PairingStore.kt` — Android-Keystore
  AES-GCM storage (`ocpl-pairing`, alias `app.ocphonelink.device-key`).
- `app/src/main/java/app/ocphonelink/ui/AppUi.kt` — single-activity Compose
  flow: Discover -> Code (6-digit pair code) -> Paired (WebView only).
- `app/src/main/res/` — adaptive launcher icon traced from `../assets/icon.svg`
  and the matching dark window theme (`#0B0F14`).

## Upgrade and rollback

- App: same `applicationId` and same signing cert, so a new APK sideloads
  over the installed one and the stored pairing (device key, pinned
  fingerprint) survives. A clean install starts unpaired by design.
- Beacon: `opencode plugin add oc-phone-link` updates it; a v5 PIN-era state
  migrates to v6 on first start keeping every device key and the owner token.
  Rolling the beacon back below v6 needs `state.json` restored from a backup
  taken before the downgrade, or the older build clears it. Full procedure in
  `../docs/GUIDE.md`.

## Build

Requires JDK 21 and the Android SDK (platform 36, build-tools 36.0.0).
On this host `JAVA_HOME` may point at JDK 11 — set it per invocation to
`C:\Program Files\Eclipse Adoptium\jdk-21.0.13.10002-hotspot`, and keep
`GRADLE_USER_HOME` unchanged (the dependency cache lives there). Gradle is
not on PATH; use the wrapper only, from this `android` directory:

```
$env:JAVA_HOME='C:\Program Files\Eclipse Adoptium\jdk-21.0.13.10002-hotspot'
.\gradlew.bat compileDebugKotlin
.\gradlew.bat testDebugUnitTest --rerun-tasks
.\gradlew.bat assembleRelease
```

## Release signing

The signing key and certificate are unchanged from earlier app builds, so
the 2.7.0 build installs in place over any previously installed oc-phone-link
build and keeps paired devices (same `applicationId`): no uninstall and no
re-pair. The versionCode is deliberately `2100000000` so a sideload
is never a downgrade. Key material lives OUTSIDE the repo:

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

## Sideload artifact

The APK is built and signed locally with a key held outside this repo. No CI
workflow builds or signs it: the release workflow publishes npm packages only,
and nothing in CI produces an APK for this package.

- Release build: `app/build/outputs/apk/release/app-release.apk`.
- `S:\artifacts\oc-phone-link\release\android\oc-phone-link.apk` — copy of
  that file.
- `S:\artifacts\oc-phone-link\release\android\SHA256SUMS.txt` — one line,
  `<lowercase sha256>  oc-phone-link.apk`.

Verify before installing: `apksigner verify --print-certs` must report
SHA-256 `25cce64238d15173d5995622c4ff05fd6f252046b1f903704fc242dcd6e06c6c`
(DN `CN=OpenCode Link`), and the file's SHA-256 must equal the `2.7.0`
entry in `../whitelist.json`. Install with `adb install -r` or by opening
the file on the phone and allowing the sideload. Any APK offered for download
elsewhere is unverified: compare its digest against `whitelist.json` before
trusting it.
