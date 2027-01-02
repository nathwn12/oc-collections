# Changelog — server plugin

This file records the beacon's server-side changes. APK and app release notes
live in `../../CHANGELOG.md`; the `version` fields in `whitelist.json` are APK
release digests, not the server version. The app-side facts in the entries below
are attributed to the app repository's own changelog
(`nathwn12/my-opencode-app`, CHANGELOG.md), with the APK digest in
`whitelist.json` as the in-repo anchor.

## [Unreleased]

### Fixed

- Paired home black page fixed: the WebView was being destroyed one frame after creation because the dispose effect was keyed on the WebView reference; it is now keyed `DisposableEffect(Unit)`, so the WebView survives for the life of the composable. A TLS certificate mismatch now shows a dedicated cert-changed overlay (re-pair or use the built-in list instead) rather than the generic load-failed screen, and a Loading overlay shows until `onPageFinished` (cleared on main-frame load error and cert mismatch). No version or wire change.

- Beacon ignores `169.254.x.x` link-local addresses in `lanAddresses` and filters them from the persisted certificate SAN list, so link-local SANs no longer enter the SAN list or pin a cert change.

- `whitelist.json` 2.5.0 digest updated (app 2.5.0 / versionCode 20500): SHA-256 `783b386c381f323856d7b977315d7f9cf71ac777a07b4bb190890c9f0398bd14`, md5 `91891ddfc4eab5a4923ccf9309038194`.

### Changed

- Doc refresh for release: the README, guide, example and `android/README.md` drop the always-paired marketing wording and the separate-track package naming. The tray is described as a silent Windows x64 GUI binary the plugin spawns at beacon start and stops on dispose, never installed (no installer, MSI, service, autostart entry, registry write or admin rights; `OC_PHONE_LINK_TRAY=0` opts out; Linux and macOS get no tray), and `cli.mjs` plus `tray/oc-phone-link-tray.exe` are stated to ship in `files[]`. The guide gains forget/disconnect, port block, firewall, cert-changed and rollback sections and the LAN threat model; `android/README.md` moves to app 2.7.0 and to the APK names on disk, and the APK is described as a locally built, locally signed sideload whose digest is checked against `whitelist.json`, with any other download unverified. No code, wire or version change.

- Pair-code protocol (state v6): the pairing PIN, /setup and /auth are removed; the loopback panel, bundled Windows tray and CLI show a single-use 6-digit pair code, POST /pair mints a device key and rotates the code, and POST /pairing, /rotate, /revoke and /reset let the owner pause/resume pairing, issue a new code, revoke one/all devices or reset the code (keeping the owner token and pause setting). State v5 migrates in place keeping device keys and the owner token, logged as `state migrated: PIN replaced with pair code; paired devices kept`. On Windows the beacon spawns the bundled native tray app (`tray/oc-phone-link-tray.exe`) when present; `OC_PHONE_LINK_TRAY=0` opts out. CLI commands are now `status`, `code` and `reset`. `GET /info?pair=1` reports `pairRequired: true`; /request stays 410.

- Second-pass hardening of the WebView paired home on 2026-12-22, still app 2.5.0 / versionCode 20500 with the same signing cert, asset overridden in place again (SHA-256 `0b70aa89e8207a5304404bc198e102295c651c3e8fc9e29b54f18dadbe1b4852`): load errors now stick until a new load starts instead of being cleared by page-finish, the WebView respects system-bar insets, it is destroyed on dispose, TLS fingerprinting reuses the shared `Fingerprint.sha256Hex` helper, and a permission bridge grants mic/camera to the pinned proxy origin only (runtime prompt first; `RECORD_AUDIO`/`CAMERA` manifest permissions added). `PairingSourceTest` guards the lifecycle markers. No protocol or plugin change.

- Paired home now loads OpenCode's own web UI on 2026-12-22, again app 2.5.0 / versionCode 20500 with the same signing cert and the `oc-phone-link-latest` asset overridden in place (SHA-256 `84da9b96b66a37684f65af479cb8bd85c82aeea11cec83b8a9b0d5c9bd6b2758`): the owner corrected the earlier skeleton direction — the pre-rebuild 2.4.0 app presented OpenCode's own native-looking UI, and a Compose mirror still reads as a custom app. Paired home is now a WebView shell loading the upstream OpenCode web UI through the beacon proxy, fingerprint-checked against the pinned cert, with the device key preset as the `ocpl_key` cookie (plus the initial `x-ocpl-key` header); native pairing screens stay for discovery, code comparison and PIN entry, and the built-in drawer list remains as an in-app fallback when the web UI fails to load. No protocol or plugin change (`PairingSourceTest` guards the WebView, TLS gate and cookie wiring).

- Official-skeleton UI on 2026-12-22, again app 2.5.0 / versionCode 20500 with the same signing cert and the `oc-phone-link-latest` asset overridden in place (SHA-256 `ef612c07a525034377b2d60461fdcc27c02b5b7c188b76deebaf583f327d6214`): paired home restructured to the official OpenCode Android shape — sessions drawer first, session thread with docked composer, adaptive widths (compact single pane, medium centred capped at 720dp, expanded at 840dp and up with a permanent 320dp drawer beside the thread) — and live drawing of PC activity through the beacon: the drawer re-fetches every 5s while visible and an open thread re-fetches every 2.5s while idle, so replies appear without tapping Refresh. Pairing flow, protocol and PIN persistence unchanged; design and plan under `docs/superpowers/` at the repo root; `PairingSourceTest` guards the drawer, adaptive and polling markers. No plugin change.

- Beacon pairing-hang fix on 2026-12-22 with no version moved anywhere (plugin stays 2.6.1 and app stays 2.5.0 / versionCode 20500 in this repo; the local install was hot-patched in place and the APK asset overridden again, SHA-256 `83659f8f2fd35463cf01bab086e473bee09fc1c5e696665553164b10d4073c1b`): live pairing timed out on the phone and from curl on the PC itself because Bun emits request `close` at body end, which `POST /auth` treated as abandonment and returned silently without responding. `/auth` no longer abandons on close, `readBody` drains real streams by async iteration with a hard settle timeout (listener fallback for test mocks), and the app subnet sweep now returns the first hit by completion within 10s instead of waiting in order on dead hosts. Verified end-to-end under Bun before shipping: fresh setup (phone sets the first PIN) 200 in 0.07s, wrong PIN 401 in 0.07s, correct PIN 200 with minted key in 0.08s, each with its `agent.log` line. Added manual-only reset tooling: the `oc-phone-link reset|status` CLI (live owner reset when the beacon is up, backed-up state-file reset when down, owner token kept) and a GUIDE section recording that the PIN persists across restarts at the same state version and is cleared only by an explicit owner/agent reset — never automatically. Clean-install re-pair with the same PIN works by the same `/auth` path (fresh device key minted; phone-side pairing survives in-place app updates).

- Pairing fix on 2026-12-22, again app 2.5.0 / versionCode 20500 with the same signing cert and the `oc-phone-link-latest` asset overridden in place (SHA-256 `65d67f8269f91bd08b6649bbe7c951759f303e4cc4ee2f3701b1b291375a52e5`): tapping Pair did nothing because the PIN and manual-address effects cleared their pending state as their first statement, removing the `LaunchedEffect` from composition and cancelling the request before it reached the beacon (no auth line in `agent.log`, state unchanged, button stuck on `busy`). Pending now clears only after the call returns, and the button reads Pairing while busy. Discovery now counts a PC as detected only when the beacon `GET /health` reports `upstream: "up"` — OpenCode itself open on that PC — otherwise the candidate is skipped with an Open-OpenCode-first message. No beacon wire change and no new plugin version: `/health` upstream state already ships in the beacon. `PairingSourceTest` guards both flows. Existing 2.5.0 installs update in place; pairing state on the phone is untouched.

- Emergency correction on 2026-12-22, still app 2.5.0 / versionCode 20500 with the same signing cert, so the `oc-phone-link-latest` APK asset was overridden in place with no new version and existing 2.5.0 installs update seamlessly with no re-pair. The first 2.5.0 build shipped with no launcher icon (`icon=''`) and a bare light Material theme because the in-repo rebuild never ported the `assets/icon.svg` branding. The correction adds an adaptive launcher icon traced from `assets/icon.svg`, a dark `#0B0F14` window theme, and a branded dark Compose scheme (`#0B0F14`/`#141B22` surfaces, `#EEF3F6` text at 17.2:1 and `#4DD4E8` accent at 10.9:1 on the ground) with brand-mark headers and card surfaces; the label stays `OpenCode Link`. `whitelist.json` 2.5.0 digest updated to the corrected asset (SHA-256 `7cae397a7223fc0b753d3a15e30be9a7daa36ed450561517333bccd88032b289`); no beacon wire change. `BrandingTest` guards the icon, theme and scheme.

- Dev pin `@opencode/plugin` moves `2.6.3` -> `2.6.6`; peer `>=2.3.2 <3` unchanged. Keywords refreshed (vague `server` dropped). No beacon, wire or APK change; shipped sources had no prose comments to prune.

- Android app rebuilt in this repo under `packages/oc-phone-link/android` as app 2.5.0 (package `app.ocphonelink`), signed with a fresh key (`CN=OpenCode Link, OU=Personal, O=Personal, L=Local, ST=Local, C=US`; cert SHA-256 `25cce64238d15173d5995622c4ff05fd6f252046b1f903704fc242dcd6e06c6c`, SHA-1 `fdd8a1d71f7e06a2c2ecbc48276494a84eb96993`, MD5 `3205f10a610e5733effd341f59900abe`) because the 2.4.0 signing key is lost; `whitelist.json` cert pin updated and a 2.5.0 release digest prepended (2.4.0 entry kept). Users on 2.4.0 must uninstall and re-pair once with the PIN; PC-side PIN and device keys survive. No beacon wire change; `files[]` unchanged, so `android/` stays out of the npm tarball.

### Fixed

- Agent `/revoke` route id handling and malformed-body validation (`400 invalid`), port validation, guarded proxy and upstream listener errors, UDP bind host and `ctx.options.port`; npm `test` also runs `cli.test.mjs`; guide APK trust wording is explicit about verifying the published download against the whitelist; the package description now matches the README lead; dev pin moves to `2.7.0`.

## [2.5.2] - 2026-12-18

### Changed

- Dev dependency `@opencode/plugin` pinned at 2.6.3 (was 2.5.1); peer range `>=2.3.2 <3` unchanged. Version 2.5.1 -> 2.5.2 clears the published 2.5.1; no beacon, wire, or APK change.

## [2.5.1] - 2026-12-16

### Changed

- Dev dependency `@opencode/plugin` pinned at 2.5.1 (new dev block); peer spelling normalized `^2.3.2` to `>=2.3.2 <3` (equivalent range, matches the README). `docs/GUIDE.md` now ships in the npm tarball and a `prepublishOnly` version-cell + check gate was added. Version 2.4.2 -> 2.5.1 clears the published 2.5.0; no beacon, wire, or APK change.

Ships with the 2.4.0 app. The app and beacon must be upgraded together.

- Upgrading a state written by 2.2.0/2.3.x: a v5 PIN record with no recorded
  digit length is cleared on load, along with its claim. Every device key and
  the owner token survive byte-identically and `v` stays 5, so paired
  devices stay paired. A four-digit PIN must be set again on the PC before a
  new device can pair. The migration logs one line saying so and runs once;
  new PIN records store `len` and the panel echoes it.
- The shared code is exactly four digits: `pinPattern` is `^\d{4}$` in
  `beacon.mjs` and is used by `setPin`, `/setup` and `/auth`. The panel
  input and its client-side check were updated to match. PBKDF2-SHA256 at
  600,000 iterations and the 16-byte salt are unchanged.
- Wrong-code rate limiting: `AUTH_FAIL_MAX = 5` wrong PINs per source in
  `AUTH_WINDOW_MS = 5 * 60 * 1000`, then `AUTH_LOCKOUT_MS = 15 * 60 * 1000`
  of lockout, logged once per episode. Only a wrong PIN counts; the old
  double-counting guess path is gone.
- `GET /info?pair=1` returns LAN `urls` and `agentUrls`, `httpsPort`,
  `proxyPort`, the existing `hosts`/`fingerprint` and `pinRequired`,
  with no code, key, owner or password. Plain `/info` keeps its device-key
  gate, so no auth was weakened beyond the code format.
- Device keys idle-expire after 180 days (`KEY_TTL`) with a matching 180-day
  cookie `Max-Age`; rotation-on-use, per-device revoke and revoke-all stay as
  they were. `STATE_VERSION` stays 5, so existing keys and the owner token
  survive the upgrade.
- Discovery self-reports: a `discovery addresses` line at startup and one
  `discovery request <ip> answer on <addresses>` line per PROBE; a source
  outside those addresses is logged once per source as `discovery unexpected
  source`. Diagnostics only; UDP replies are unchanged.
- Wire changes for a 2.2.0 app: an eight-digit code now gets `pin-invalid`,
  and pre-pair discovery must use `/info?pair=1`. The added `/info` fields
  are ignored by older callers. Key format, headers, ports, `/health`,
  `/auth`, `/setup`, `/request`, `/revoke` and the proxy contract are
  unchanged.
- `beacon.test.mjs` adds twelve cases: four-digit accept/reject (3, 5, 8),
  rate limit and lockout expiry, the 180-day idle boundary, rotation and
  revoke-fails-closed, both `/info` shapes and the once-per-source discovery
  log.

Proof: `node --test beacon.test.mjs` EXIT 0 — 42 tests, 42 pass, 0 fail
(baseline 37/37 before this migration; all 37 still pass). `bun run check` was already EXIT 1 at baseline on the
unrelated `packages/janua` MCP conformance timeout; the `oc-phone-link`
workspace portion passes 37/37.

On-device verification (2026-11-29): the owner installed the 2.4.0 app APK
attached to the `oc-phone-link@2.4.1` release (asset sha256
`2550d7bea6b10966f52d9fa2b271a98cf2735c7f018e88b9a2c1c5120d3009ed`) on a
phone and confirmed it paired and worked against the 2.4.1 server. This is the
first on-device evidence for this pairing; every earlier report had on-device
behaviour unverified.

## [2.4.2] - 2026-11-30

### Changed

- Documentation only: the README now leads with the official `opencode plugin add` command, keeps the config-array route as an alternative, and states the Windows and macOS/Linux config paths once each. No runtime behaviour changed.

## 2.3.3

- Tagged as `oc-phone-link@2.3.3` (commit `680ff40`) and published as npm
  latest. The only package change restored `repository`, `homepage` and
  `bugs` in `package.json` so provenance publishing passes; no beacon, APK
  or wire change shipped.
- Scope: **server-only** packaging metadata. A 2.2.0 APK user does not need to
  update; the PIN and key flow are unchanged.

## 2.3.2

- Tagged as `oc-phone-link@2.3.2` (commit `9f2938c`, the lint sweep).
  `json()` spreads `extra` directly and two test helpers drop redundant
  `|| {}` defaults; no runtime behaviour, endpoint or APK changed. The npm
  registry has no 2.3.2 tarball, so this entry records the tagged server tree.
- Scope: **server-only**, cosmetic. No APK update.

## 2.3.1

- Tagged as `oc-phone-link@2.3.1` (commit `87bd029`). `beacon.test.mjs`
  gained socket-close guards so the suite stops hanging after socket failures;
  no beacon source changed. The npm registry has no 2.3.1 tarball.
- Scope: **server-only** test hygiene. No APK update.

## 2.3.0

- Tagged as `oc-phone-link@2.3.0` (merge `5d4c748`) and published to npm.
  The server tree entered this monorepo in `bc0a0c4` with the front-door
  README added in `44cb104`: eight-digit PIN, 90-day idle keys rotating at
  45 days, UDP 41337 discovery, the HTTPS panel on 41338 and proxy on 41340,
  and the loopback-only 41341 tunnel listener preview. The import itself made
  no wire change.
- The release ships Android APK 2.2.0 (digest in `whitelist.json`, release
  notes in `nathwn12/my-opencode-app`). The APK sets the first PIN from the
  phone in one `/setup` request, with a private-network guard and claim
  attribution; the tunnel client and APK tunnel mode were deferred from 2.2.0
  to 2.3.0.
- Scope: **app-affecting**. A 2.2.0 APK already has the app side; an older APK
  must update to pair with this beacon's eight-digit flow.

## 2.2.0

- App release 2.2.0 (APK digest in `whitelist.json`). The first PIN may be set
  from the phone once via `POST /setup {pin, device, name}`, which also mints
  that phone's key: private peers only, 409 `pin-exists` afterwards, 404 on
  the tunnel listener. The claim is attributed in the panel and `agent.log`.
  Eight-digit/600k PIN rules, owner token, 90-day idle / 45-day rotation keys
  and the panel are unchanged.
- Server 2.2.0 was staged in `bc0a0c4` and is the source of the 2.3.0 npm
  release; its beacon carries the 41341 listener preview. App notes:
  `nathwn12/my-opencode-app` CHANGELOG 2.2.0.
- Scope: **app-affecting** for first-PIN-from-phone. A 2.2.0 APK user already
  has it; only the 2.4.0 pairing rewrite needs a new APK.

## 2.1.0

- App release 2.1.0 (APK digest in `whitelist.json`, notes in
  `nathwn12/my-opencode-app` CHANGELOG 2.1.0). No loopback auth bypass; no
  password or token sent to the phone (upstream Basic auth is injected
  in-process); auth-bound Android vault, re-lock and FLAG_SECURE; eight-digit
  600k PIN with capped async derivation; per-device keys with 90-day idle /
  45-day rotation; streaming and WebSocket proxy; cert SAN for active LAN IPs;
  upstream port from the plugin context; minSdk 29.
- Scope: **app-affecting** (APK and beacon together). A 2.2.0 APK already
  carries all of it; an older APK must update.

## 2.0.11

- A targeted `revoke(id)` fails closed. Keys with no device association,
  including pre-2.0.10 bare hash strings, are dropped with the revoked device;
  a tagged key for another device is kept. Trade-off: revoking one device also
  invalidates pre-2.0.10 keys on other devices, which re-enter the PIN once and
  get a tagged key in return.
- Rotation never mints an unassociated key. An associated key rotates into a
  replacement that keeps its device tag; a legacy untagged key stays valid but
  is not re-minted.
- `beacon.test.mjs` adds the legacy-key revoke and rotation regression checks.
  The earlier single-device revoke test now asserts the fail-closed result.

Proof: `node --test test/*.mjs plugin/oc-phone-link/beacon.test.mjs` EXIT 0 —
41 tests, 41 pass, 0 fail. Local test candidate only; nothing was pushed.

## 2.0.10

- Per-device revoke now drops that device's keys as well as its device row.
  Keys record the issuing device id at mint, including on rotation, and
  `revoke(id)` deletes only those keys. Revoke All still drops every key.
- The key cookie gets a fresh 90-day `Expires` from the server clock on each
  use, so a key used at day 80 still has a live cookie at day 91. `Max-Age`
  stays at 90 days. The phone sends its device id with the PIN so minted keys
  carry the association.

## 2.0.9

The canonical app repo now carries the server lens work as well as the app work.
`beacon.mjs` keeps the app repo's narration purge and gains the harness copy's
server changes in full:

- Device keys are persistent credentials. Cookies carry `Max-Age` (90 days)
  with `Secure`, `HttpOnly` and `SameSite=Strict`, and are renewed on use. A
  stored key keeps working across a fresh browser session. Revoked keys still
  return `401 pin`.
- Keys record `issued` and `lastUsed`. A key expires after 90 days idle and
  rotates at 45 days of age on next use. Rotation mints a new key into the
  browser cookie and keeps the old key valid, so an app holding the old key is
  not broken. Legacy hash-string keys in `state.json` are upgraded on load.
- Proxy requests to a killed or hung upstream now return a JSON `502` within
  one second instead of hanging. `GET /health` still answers `200` and reports
  `upstream: "up" | "down"`.
- The server version has one source: `package.json`. Both `/health` and the
  loopback panel print it.
- The focused lens tests (`beacon.test.mjs`) and the probe benchmark
  (`probe-bench.mjs`) live beside the beacon, so the plugin and its proof move
  together.

No APK change ships with this version from the server side; the phone app keeps
using the same key and header it already has. See `../../CHANGELOG.md` for the
2.0.9 app changes.

## 2.0.8

Server-side reliability and credential persistence. No APK change shipped with
this version; the phone app kept using the same key and header it already had.

- Device keys are now persistent credentials. Cookies carry `Max-Age` (90 days)
  with `Secure`, `HttpOnly` and `SameSite=Strict`, and are renewed on use. A
  stored key keeps working across a fresh browser session. Revoked keys still
  return `401 pin`.
- Keys record `issued` and `lastUsed`. A key expires after 90 days idle and
  rotates at 45 days of age on next use. Rotation mints a new key into the
  browser cookie and keeps the old key valid, so an app holding the old key is
  not broken. Legacy hash-string keys in `state.json` are upgraded on load.
- Proxy requests to a killed or hung upstream now return a JSON `502` within
  one second instead of hanging. `GET /health` still answers `200` and reports
  `upstream: "up" | "down"`.
- The `PROBE -> payload` and first proxied response paths were measured on
  loopback before and after the change. They were already far below the 200 ms
  target, so no hot-path work was removed. Measurement stays in `probe-bench.mjs`.
- The server version now has one source: `package.json`. Both `/health` and the
  loopback panel print it. The `version` fields in `whitelist.json` are APK
  release digests, not the server version, and are unchanged.

The APK signing-certificate and digest check remains log-only. A phone that
pairs from the same Wi-Fi is auto-paired; its digest is recorded in `agent.log`
as `digest-match` or `digest-unlisted`. Turning that check into a hard gate
needs the owner's explicit approval.

## 2.0.7

Previous release. APK whitelist digests recorded in `whitelist.json`.
