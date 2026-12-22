# oc-phone-link app: official-skeleton UI design

Date: 2026-12-22
Status: awaiting owner approval
Scope: Android app only (`packages/oc-phone-link/android`). No beacon wire change. No version moves planned (APK stays 2.5.0 / versionCode 20500 by in-place override; plugin stays 2.6.1).

## Intent and why

The rebuilt oc-phone-link app works, but its screens read as a plain custom flow: discovery text, a verify card, a PIN card, then a bare sessions list. The owner wants the official OpenCode Android path, design and style as the skeleton, with live session activity drawn and streamed through the existing oc-phone-link beacon. Same app, same protocol, official shape.

## Goals

- Home feels like official OpenCode Android: a drawer-first sessions list, then a session thread with a docked composer.
- Pairing feels like the official connection screen: wordmark header, guided steps, clear error and progress states, manual fallback always present.
- What is happening on the PC draws live on the phone: session list refreshes itself while home is visible; an open thread re-fetches messages on a short poll while visible, so replies appear without a manual Refresh tap.
- Same-network connect stays ultra-fast and fail-visible: existing discovery order (last proven, UDP probe, listen, subnet sweep by completion within 10s, manual address), health gate (PC counts as detected only when beacon `/health` reports OpenCode up), PIN entered once and persisted.
- Device matrix behaves deliberately instead of stretching: compact phones single-pane, medium widths centred and capped, expanded widths drawer plus thread side by side.

## Non-goals

- Not replacing our app with the official app, and not forking its modules in phase one.
- No QR scanner, voice call, dictation, notifications relay, or OpenTunnel in phase one.
- No beacon protocol change: `/info?pair=1`, `/health`, `/setup`, `/auth`, and the keyed proxy session APIs stay as they are.
- No PIN reset from the app. Reset remains PC-only (panel button or `oc-phone-link reset`), as already documented.

## Anti-goals

- Never break pairing persistence: in-place APK overrides must keep the phone's saved device key working.
- Never add network destinations beyond the PC beacon. No telemetry, no cloud relay.
- Never let a tablet or foldable unfold stretch a phone column edge to edge.

## Constraints

- Existing stack only for phase one: Kotlin, Jetpack Compose, Material 3 from the current BOM. No new dependencies.
- Single-activity app retained. Restructure `AppUi.kt` internally into drawer home, session thread and pairing sections; do not split modules yet.
- Release signing, package id (`app.ocphonelink`), labels and cert pinning unchanged.
- Every screen must keep working with the current beacon exactly as shipped (2.6.1 plus the local auth-hang hot-patch).

## Approaches considered

A. Mirror the official skeleton on our protocol (picked).
   Drawer-first home, session thread with docked composer, official-style connection pairing screens, adaptive layout. All data still flows through `BeaconClient.proxyCall` to the beacon. Medium size, fastest to the official look and path.

B. Port the official feature modules and adapt them to the beacon.
   Closest fidelity, but we would own a large adapted codebase and drift from upstream with every official sync. Deferred; A borrows its structure without the fork.

C. Replace our app with the official app.
   Ruled out by the owner: they meant the official path/design/style, not a replacement app. It would also lose LAN-only pinned-TLS PIN pairing.

## The design

### Navigation path (official shape, our screens)

- Unpaired: connection flow — wordmark header, step screens for discovery, code comparison, then PIN entry. Manual address entry stays visible as the fallback row, like official "Enter a Server Manually".
- Paired landing: the drawer (sessions) is home. Tapping a session opens its thread. Back returns to the drawer. The PC name and connection state sit in the drawer header; Unpair lives in the drawer footer as a quiet destructive action.
- Compact width: drawer is modal (hamburger), thread fills the screen, composer docked at the bottom with the keyboard.
- Expanded width: drawer permanent at left (about 320dp), thread fills the rest. Selecting a session swaps only the thread pane.

### Visual style (official language, our brand)

- Dark canvas first: our brand ground `#0B0F14` stays the window and splash colour (official default canvas is near-black `#161616`; ours reads as the same family and matches the launcher icon).
- Surfaces step up from the canvas (`#141B22`, `#1C242E` today), text `#EEF3F6`, muted `#9FB3C8`, accent cyan `#4DD4E8` used only on dark (contrast already verified: 17.2:1, 8.9:1, 10.9:1).
- Official-style type roles: wordmark/headline at screen tops, title rows for sessions, small muted meta (time, PC name), label caps only for message authors.
- Message bubbles become transcript rows grouped by role with author label, official composer becomes a docked rounded input bar with a round send button, disabled until sendable.
- Cards keep the softened corners already shipped; buttons keep cyan-on-dark with dark text.

### Live drawing of PC activity (no wire change)

- Home polls the session list every 5s while visible and the drawer exists; pull/Refresh button remains for manual nudge.
- Open thread polls messages every 2.5s while visible; sending a prompt triggers an immediate refetch, then polling picks up the reply without taps.
- Polling stops when the composable leaves composition (back, unpair, background dispose). Errors reuse the existing plain-language mapping (`SessionError.nextAction`) and the pairing-gone path returns to discovery.
- Server-info compatibility banner behaviour stays as-is.

### Device matrix

| Width | Layout |
| --- | --- |
| Compact (< 600dp) | Single pane. Modal drawer. Composer docked. Pairing content full-bleed with 20dp padding. |
| Medium (600–839dp) | Single pane, content centred and capped at 720dp. Pairing groups centred, not pinned to edges. |
| Expanded (≥ 840dp) | Two panes: 320dp drawer plus thread. Pairing capped at 720dp centred. |

Width is measured with `BoxWithConstraints` (no new adaptive dependency). Orientation alone never widens text columns past the caps.

### Pairing screens, restyled only

Discovery, verify and PIN keep today's logic and order, including the health gate and the busy `Pairing…` state. Only presentation changes: wordmark header stays, step lines become a status card, verify short code becomes the hero element, PIN entry keeps its countdown and inline errors. No step is removed, so saved-PIN and clean-install flows behave exactly as proven today.

## Testing

- JVM unit tests stay green (protocol, models, sessions parsing unchanged).
- Source-guard tests extended for the new structure: drawer home present, thread poll loop present, adaptive width breakpoints present, no manual-Refresh-only thread.
- A failing-then-passing check for live thread updates: source guard that the thread polls while visible (the manual-refresh-only behaviour fails it).
- `assembleRelease` succeeds; `aapt2` badging shows same package, version, label and icon; `apksigner` shows the same cert as the pinned whitelist cert.
- Live phone check (the real gate): paired phone, send a prompt from the thread, watch the reply appear without tapping Refresh; rotate and resize (split-screen) to confirm compact/medium layouts; expanded two-pane checked on any available large window, else marked unverified.

## Rollout

- Ship as another in-place APK override: same 2.5.0 / versionCode 20500, same cert, asset clobbered on `oc-phone-link-latest`, `whitelist.json` digest updated, Desktop copy refreshed.
- No plugin release. The beacon already serves everything the new UI needs.
- Rollback is the previous APK asset digest plus this repo's git history; pairing state on phones survives either direction because package and cert do not change.

## Left to the builder

- Exact spacing, corner radii and motion durations inside the official-style language.
- Poll intervals within the stated bounds (home 5s, thread 2.5s) and backoff on repeated errors.
- Whether the expanded drawer is permanent or overlay-with-scrim on medium widths, decided by the 840dp breakpoint above.

## Addendum (owner correction, same day)

The owner clarified that the pre-rebuild 2.4.0 app presented OpenCode's own native-looking UI, and that a Compose mirror still reads as a custom app. Paired home therefore pivots from the drawer/list screens to approach B-lite: a WebView shell that loads OpenCode's own web UI through the beacon proxy (fingerprint-checked TLS, device key sent as the `ocpl_key` cookie plus initial `x-ocpl-key` header), exactly the thin-client shape of the prior app. Native pairing screens stay for discovery, code comparison and PIN entry, and the built-in drawer list remains reachable as an in-app fallback when the web UI fails to load. No protocol change: the beacon already proxies page, API and upgrade traffic to the upstream OpenCode server.
