<p align="center">
  <img src="../assets/icon.svg" width="120" height="120" alt="oc-phone-link icon" />
</p>
<h1 align="center">oc-phone-link guide</h1>

<p align="center"><a href="https://www.npmjs.com/package/oc-phone-link"><img src="https://img.shields.io/npm/v/oc-phone-link" alt="npm version"></a></p>

## How it works

The beacon is a keyed reverse proxy in front of the OpenCode server on this PC. The sections below cover pairing with a 6-digit one-time pair code, the tray app the plugin spawns, forgetting a phone, upgrading, rollback, configuration and security.

## Install

There is no version pin here on purpose: npm's published version changes on every release, so the install line stays true after the next publish. That one command plus an OpenCode restart is the whole install: no separate installer, MSI, service registration, autostart entry or registry write, and nothing else to download or run. Two version numbers are in play and they are not the same: the beacon is this npm plugin, whose version is the package version shown in the badge above; the Android app has its own version, built and signed locally (see First use). The plugin starts the beacon during setup and stops it when the session disposes. Both the `oc-phone-link` CLI and the tray binary ship inside this npm package (`files[]` lists `cli.mjs` and `tray/oc-phone-link-tray.exe`), so `opencode plugin add oc-phone-link` delivers them. On Windows x64 the beacon spawns the bundled native tray app (tray/oc-phone-link-tray.exe beside beacon.mjs) when it starts and stops it on dispose. That binary is built `GOOS=windows GOARCH=amd64` with `-H=windowsgui`, so it is a silent GUI: it opens no console window. It is never installed - there is no separate installer to download or run, no service, autostart entry, registry write or admin rights, nothing to configure - and it starts hidden and stops with OpenCode. On Linux and macOS the beacon does not spawn any tray at all and everything works without one: `trayPlan` returns nothing unless the platform is win32, and a missing tray exe or `OC_PHONE_LINK_TRAY=0` has the same effect, so the panel and the CLI remain the whole control surface. There is no separate service and no QR code: the beacon is a keyed reverse proxy in front of the OpenCode server your PC already runs.

Current requirement: OpenCode V2 with @opencode/plugin >=2.3.2 <3 (see README Requirements). One PC prerequisite is easy to miss: openssl must be on PATH, because the beacon uses it once, on first start, to mint its pinned TLS certificate; without it the plugin refuses to start and says so in agent.log.

## Upgrading from a PIN-based state (state v5 to v6)

A state file written at v5 stored a hashed PIN. On first start the beacon migrates it to v6: the PIN, its claim and any reset marker are dropped, every paired device key and the owner token are kept, a random 6-digit pair code is added, pausePairing starts as false, and the migrated state is saved under v: 6. agent.log records exactly one line:

    state migrated: PIN replaced with pair code; paired devices kept

Paired phones stay paired and keep using their existing device keys; nothing needs to be re-entered on them. The migration runs once and a second load is silent. Older or unknown state versions (anything that is not v5 or v6) are cleared fail-closed to a fresh blank state and logged as cleared; a v6 state with an invalid pairCode is also replaced with a fresh blank state and saved. A file missing pausePairing, or holding a non-boolean value there, normalises to false.

Because a PIN-era build declares v5, a beacon whose state is v6 must not be rolled back to that build without restoring the state backup first: it reads v6 as unknown, clears it and logs `state cleared: invalid or older version; new pair code created`, which drops every device key and the owner token. See Rollback below.

## First use — one code, then automatic

1. Connect the PC and Android phone to the same Wi-Fi (or use the tunnel transport with an app that supports it).
2. Sideload the current Android app (app 2.7.0, package app.ocphonelink, minSdk 29, targetSdk 36). It is a locally built and locally signed sideload artifact, not a store app: the release APK is signed with cert SHA-256 `25cce64238d15173d5995622c4ff05fd6f252046b1f903704fc242dcd6e06c6c` (DN `CN=OpenCode Link`) - the same signing cert as earlier app builds, so it installs in place over any previously installed oc-phone-link build and keeps its pairing, with no uninstall and no re-pair. Before installing, compare the APK's SHA-256 with the matching `releases` entry in `whitelist.json` (2.7.0 is `69d834a647644df8fd1209fffd57ca4e5b6b6bf6219ffef5a226fe29e2afa883`); install with adb install -r, or open the file on the phone and allow the sideload. Older app builds from before the pair-code protocol cannot pair with this beacon. The Releases page publishes the built APK; always hash the downloaded file and compare it with the matching `whitelist.json` entry before installing. A file whose SHA-256 differs from the whitelist is unverified - do not install it.
3. Open the panel link printed when OpenCode starts: http://127.0.0.1:41339/?owner=<token> on the PC (with OC_PHONE_LINK_PORT_BASE set, the panel port is base + 2). That loopback page is the beacon's own control panel: it shows the current 6-digit one-time pair code prominently, the short fingerprint, the manual pairing address and the DNS/device list. On Windows x64 the tray the plugin spawns shows the same pair code. Do not use the HTTPS pairing port (41338) for the panel: that port is for the phone's pairing requests, not the panel.
4. Open the phone app. You can let discovery find the PC, or enter the beacon address once and call GET /info?pair=1 on the HTTPS port (41338) instead. Discovery only counts the PC as found when the beacon reports OpenCode itself up (GET /health upstream state); a beacon answering while OpenCode is closed on that PC is skipped with an open-OpenCode-first message. That endpoint returns the beacon's LAN urls and agentUrls, httpsPort, proxyPort, hosts, fingerprint and pairRequired (always true), and returns no pair code, key, owner token or password. A plain GET /info still needs a device key or the owner cookie. This is the pairing-without-discovery path.
5. The app shows a short TLS fingerprint. Compare it with the short code in the Pairing section of the PC panel before trying anything. Enter the 6-digit pair code once after the fingerprints match. The app posts { code, device, name } to POST /pair. A correct code mints a 48-hex device key (24 random bytes), appends a key record tagged with the device, name and source IP, and rotates the pair code to a fresh random 6-digit code different from the old one; the old code stops working immediately. Existing device keys are never dropped by pairing, and at most 16 keys are kept (the oldest is dropped at the cap). Five wrong codes from one source IP in five minutes arm a 15-minute lockout for that source; ten wrong codes overall in 15 minutes lock everyone out for 15 minutes. Malformed codes count as wrong codes; a correct one clears the failure record. Locked or throttled callers get 429 with a Retry-After header.
6. Every later launch reuses that device key and asks for nothing. The key idle-expires after 180 days and rotates after 45 days of age on use; each use refreshes the idle clock, so weekly use never re-pairs. At most 16 keys are held. Device keys persist across pairing, code rotations and restarts until revoked or reset.

Discovery order on the phone is: last proven address first, then a UDP broadcast probe on 41337, then a parallel HTTPS scan of the local /24 on 41338. Entering the address and using /info?pair=1 skips all three probes.

## Panel, pause, rotate, revoke and reset

The loopback panel on 127.0.0.1:41339 (owner cookie from the printed link) shows the 6-digit pair code, a paused indicator when pairing is paused, a Pause/Resume control (POST /pairing with enabled set to the opposite of the current paused state), a New pair code button (POST /rotate), the paired device list (name, device, issued, last used, last IP, and a Revoke button posting { id }), Revoke all (POST /revoke {}) and Reset pair code (POST /reset). It never shows a device key, full key hash, owner token or upstream password.

- Pause pairing: POST /pairing { enabled: false } sets pausePairing true and makes POST /pair return 403 { ok: false, error: "pairing-paused" } before any code comparison. Paused attempts do not count as failed guesses. POST /pairing { enabled: true } resumes; invalid bodies return 400 { ok: false, error: "invalid" }.
- New pair code: POST /rotate draws a new random 6-digit code different from the old one, saves it atomically, clears failed-attempt counters and returns { ok: true, pairCode }. The old code stops working.
- Devices: POST /revoke accepts { id } (revoke the single key whose hash starts with the 16-hex id, case-insensitive), { key } (revoke the one key with that full hash), or neither / an empty id (revoke every key). It returns { ok: true, revoked, keys }. A save failure rolls the change back and returns 500 { ok: false, error: "save-failed", revoked: false, keys }.
- Reset pair code: POST /reset revokes every device key, rotates the pair code to a new different 6-digit code, clears failed-attempt counters, and keeps both the owner token and the pausePairing setting unchanged. It returns { ok: true, pairCode }.

Only loopback tools see the pair code. GET /status on the loopback panel returns { ok, version, pairCode, pairingEnabled, url, urls, httpsPort, proxyPort, devices: [{ id, name, device, issued, lastUsed, lastIp }], upstream }; id is the first 16 hex characters of the device key hash, url is the primary https proxy URL (https://<first LAN IP>:41340, or https://127.0.0.1:41340 when no LAN address exists), urls lists all proxy URLs, pairingEnabled is !pausePairing, and upstream is a live boolean reflecting the same probe as /health. Full hashes, raw keys and the owner token never appear there.

From the command line on the PC:

- oc-phone-link status — prints the data directory, the current pair code, the paused state when paused, and the paired device count. It never prints the owner token, key hashes or raw keys.
- oc-phone-link code — prints just the pair code.
- oc-phone-link reset — backs up state.json to state.json.bak-<timestamp> first, then, when an owner token exists, posts POST /reset to the live loopback beacon with the owner cookie and reports the rotated pair code it returns. If no beacon answers, it edits state.json directly: keeps v: 6, clears keys, draws a new 6-digit pair code different from the old one, keeps the owner token and pausePairing, removes any legacy PIN fields and reports the rotated code.

On the HTTPS agent port (41338), /setup and /auth (GET or POST) are 404; /request stays 410. /pair is the only pairing endpoint. A plain GET / (and plain /info) needs a device key or the owner cookie, otherwise it returns 401 { ok: false, error: "pair" }. The phone sends its requests to the beacon on port 41340, which checks the device key and forwards to OpenCode on its own port (28894 by default). The owner cookie never unlocks the proxy.

When OC_PHONE_LINK_TRANSPORT=tunnel is set the beacon also starts a plain-HTTP listener bound to 127.0.0.1:41341 for a tunnel client you provision. That listener serves the proxy plus /health, /pair and /info (plain /info still needs a device key or owner cookie, while /info?pair=1 stays available for pairing) and answers 404 for /setup, /reset and /revoke. It does not exist in the default local-network mode.

By default nothing is uploaded anywhere: discovery, pairing and proxying all stay on your local network. Under OC_PHONE_LINK_TRANSPORT=tunnel, traffic through the 41341 listener is carried out of your network by the tunnel you provision, so that default claim no longer holds for those requests. The package itself ships no cloud relay, account or telemetry.

## Troubleshooting

- **The phone cannot find the beacon.** The app tries the last proven address, then UDP broadcast on 41337, then a parallel HTTPS /24 sweep on 41338; a blocked UDP port still leaves the sweep. OC_PHONE_LINK_NO_UDP=1 disables the beacon's UDP listener for pair-by-address setups; enter the beacon address and use GET /info?pair=1 instead. The panel's Pairing section prints that manual pairing address (https://<this-PC-LAN-IP>:41338/info?pair=1) so you do not have to invent it; also confirm both devices are on the same Wi-Fi (not a guest/AP-isolated network) and accept any Windows firewall prompt for OpenCode. The log writes a discovery addresses line at startup and a discovery request ... answer on line for each probe, naming the addresses the beacon answers on; a probe from any other source is logged once per source as discovery unexpected source. Check agent.log before assuming the Wi-Fi is at fault.
- **The TLS fingerprints differ.** Do not enter the pair code. Confirm the phone is showing this PC's beacon and compare its short fingerprint with the short code in the Pairing section of the PC panel before trying again.
- **The Android app cannot pair.** Sideload app 2.7.0 (see First use); older app builds from before the pair-code protocol cannot pair with this beacon. The PC-side pair code, device keys and owner token survive reinstalling the app, so pairing the new install once mints a fresh device key and nothing else changes.
- **The port block is busy.** The beacon uses five fixed ports: UDP 41337 discovery, HTTPS 41338 pairing, 41339 owner panel, 41340 phone proxy, 41341 tunnel. When any is taken, set OC_PHONE_LINK_PORT_BASE to the new first port and the whole block shifts with it (panel = base + 2). An unset, zero or non-numeric value silently means the default block.
- **A firewall prompt appeared.** Accept it for OpenCode: the listeners bind all interfaces (OC_PHONE_LINK_BIND_HOST=`0.0.0.0`) so the phone on the Wi-Fi can reach them. Decline it and the phone is refused even though the beacon is healthy. A guest or AP-isolated network blocks the same traffic regardless of the firewall.
- **The phone says the certificate changed.** The beacon cert no longer matches the fingerprint pinned on the phone. Do not enter the pair code. If the beacon legitimately re-minted its cert (fresh data directory, or the old one was deleted), clear the pairing on the phone and re-pair once with a new code: the app's Re-pair with your PC / Re-discover / re-pair button returns to discovery. A re-mint you did not cause is a reason to stop and check the PC.
- **Pairing answers 403 pairing-paused.** Pairing is paused. Use Resume in the panel (or tray), or POST /pairing { "enabled": true } on the loopback panel, then try the current pair code. Paused attempts were not counted as wrong codes.
- **The code was rejected.** The pair code rotates after every successful pairing, so the phone may be sending an old code. Read the current 6-digit code from the panel (or tray) and enter it once. The panel's New pair code button issues a fresh code; Reset pair code also clears every device key.
- **The control panel does not open, or you land on a JSON page.** The panel is not on 41338 — that port answers JSON, not a page. Open the exact http://127.0.0.1:41339/?owner=<token> link printed when OpenCode started (with OC_PHONE_LINK_PORT_BASE set, the panel port is base + 2). A bare http://127.0.0.1:41339/ visit explains this instead of showing JSON; if you cleared cookies, reopen the printed link. Confirm the plugin loaded after the OpenCode restart. If a port is taken, set OC_PHONE_LINK_PORT_BASE to shift the fixed port block.
- **The plugin seems absent and no panel exists.** Check agent.log for tls unavailable, refusing to serve: that means openssl is not on PATH (it is needed once to mint the certificate). Install it or add its folder to PATH, then restart OpenCode.
- **Wrong codes keep being refused.** Five wrong codes from one source in five minutes lock that source out for 15 minutes (and ten wrong codes overall in 15 minutes lock everyone out for 15 minutes); wait for the lockout to pass, then enter the current code once. Malformed codes count as wrong codes. The panel shows errors in plain language with a retry countdown.

## Forget / disconnect a phone

The app UI in this tree has no control labelled "Forget" or "Disconnect"; a dedicated forget button is unverified because none exists in `AppUi.kt`, whose only re-pair controls are "Re-pair with your PC" and "Re-discover / re-pair". Two paths produce the same effect:

- Revoke the phone on the PC: panel Revoke drops that one device, Revoke all or Reset pair code drops every key (`oc-phone-link reset` does the same from the command line). That phone's key stops working immediately and its next proxy call gets 401 pair, which the app shows as "no longer paired".
- Clear the pairing on the phone: call `PairingStore.clearPairing()`, or uninstall and reinstall the app. That wipes the stored device key, proxy base URL and agent base URL, so the phone must pair again. It does not revoke the key on the PC, so revoke it there too if the phone was lost or handed on. Note that `clearPairing()` keeps the pinned fingerprint, so a re-pair to the same PC skips the fingerprint warning; a cert change still fails the pin check.

## Security

- **Pair code**: six digits (a random 6-digit code from 000000 to 999999, kept as a string), stored in the state file and shown only on the loopback panel, the bundled tray and the PC-side CLI. It is single-use: a successful POST /pair mints the device key and rotates the code to a fresh different one. No pair code, device key, owner token or upstream password ever appears in agent.log, the discovery payload or /info?pair=1.
- **TLS**: a self-signed certificate is generated on first start and pinned by the phone on first use. The panel's Pairing section prints the short code for comparison plus the full fingerprint.
- **Keys**: per-device, tagged with the device that minted them. A key idle-expires after 180 days (`KEY_TTL`) and rotates after 45 days of age on use; presenting it refreshes the idle clock, so wall-clock age alone never expires a key in use. The cookie carries a matching 180-day `Max-Age`. A targeted revoke fails closed and drops only that device's keys; revoke all drops every key.
- **Lockout**: at most five wrong codes from one source IP in five minutes; the fifth arms a 15-minute lockout that is logged once. A global backstop counts ten wrong codes overall in 15 minutes and locks everyone out for 15 minutes. Malformed codes count as wrong codes, and a successful pairing clears both counters. Paused pairing checks run before any comparison and count toward nothing. Constants in `beacon.mjs`: `AUTH_FAIL_MAX = 5`, `AUTH_WINDOW_MS = 5 * 60 * 1000`, `AUTH_LOCKOUT_MS = 15 * 60 * 1000`, `AUTH_GLOBAL_FAIL_MAX = 10`, `AUTH_GLOBAL_WINDOW_MS = 15 * 60 * 1000`, `AUTH_GLOBAL_LOCKOUT_MS = 15 * 60 * 1000`.
- **Pre-pair info**: `GET /info?pair=1` exposes only endpoint discovery (LAN URLs, HTTPS port, `pairRequired`); no code, key, owner token or password. Plain `/info` stays gated.
- **Limits**: ten requests per minute per address, request bodies capped at 4 KB, upstream calls time out after five seconds.
  Each listener accepts at most 512 connections (the all-interfaces bind is by design for LAN phones), upstream port and password lookup runs as an async single-flight resolution with 30s negative caching so unauthenticated pairing hits cannot freeze the beacon, and the Android app source lives in this repo at `packages/oc-phone-link/android` with its own app versioning independent of this npm beacon.
- **Local only**: no telemetry, no cloud relay, no analytics.
- **Threat model**: the trust boundary is the LAN. Pairing proves possession of a code shown only on the loopback panel, the Windows tray and the local CLI, and the phone pins the cert on first use, so a wrong-code or grabbed-code attempt costs the attacker a lockout. Traffic is protected by the pinned self-signed TLS cert, not a public CA. Anyone already on your Wi-Fi with the current 6-digit code can pair, and anyone who can read the PC's state file holds the device keys' hashes only - not the keys. The owner cookie is loopback-only and never unlocks the proxy. Tunnel mode moves the boundary: traffic through 41341 leaves your network through the tunnel you provision.
- **Tray scope**: the tray is not an extra security boundary. It reads `owner` and `pairCode` from `state.json` under the same data directory the beacon uses and sends the owner cookie to 127.0.0.1:41339, so it holds exactly the access a local owner already has - never a device key or a raw upstream password. It refuses to act on a state file that is not v6 or has no valid owner.

## Pair code persistence and reset (manual only)

The pair code is saved in the beacon state file (state v6) next to the hashed device keys. The code survives beacon restarts, OpenCode restarts and plugin updates at the same state version, and each successful pairing rotates it; nothing changes it automatically otherwise. On the phone, the device key saved at pairing likewise survives app updates installed in place (same package, same signing cert). A clean install of the app (uninstall, then install the same APK again) starts unpaired by design - enter the current pair code once and it pairs again, minting a fresh device key and rotating the code.

Reset is manual only, on this PC. The ways to rotate the code or clear devices:

- On the panel: New pair code (POST /rotate) rotates the code and keeps devices; Revoke drops one device; Revoke all drops every key; Reset pair code (POST /reset) drops every key and rotates the code.
- On Windows x64, the tray the plugin spawns offers Pause/Resume pairing, New pair code and Reset pair code; `OC_PHONE_LINK_TRAY=0` opts out.
- On the command line: `oc-phone-link code` prints the current code, `oc-phone-link status` shows the data folder, code, paused state and device count, and `oc-phone-link reset` backs up state.json to state.json.bak-<timestamp>, then either posts `/reset` to the live beacon with the owner cookie or edits state.json directly when no beacon answers, keeping the owner token and the pausePairing setting.

There is no automatic or remote reset.

## Rollback

Owner-only and manual. Going back to a previous beacon build:

1. Stop OpenCode so the beacon disposes and the tray stops.
2. Restore the config plugins entry to the version you are going back to, or reinstall that build (`opencode plugin add oc-phone-link@<version>`).
3. Before the downgraded beacon starts, restore the state file: copy its `state.json.bak-<timestamp>` (written by `oc-phone-link reset` before it edits state) or an owner-kept copy over `state.json` in the data directory.
4. Start OpenCode again.

What survives: whatever the restored file holds. Restoring a v6 copy keeps every device key, the owner token and the pair code, and a beacon that still reads v6 uses them unchanged. What does not survive: skipping the restore. A PIN-era build declares v5, reads a v6 file as unknown, clears it (`state cleared: invalid or older version; new pair code created`) and starts blank, so every device key and the owner token are lost and each phone must re-pair. Backing up before any downgrade is the whole safeguard; `oc-phone-link reset` leaves a `state.json.bak-<timestamp>` beside the state file and an owner-kept copy works the same way.

## Configuration

The beacon reads the environment variables below, plus `LOCALAPPDATA` (or the process working directory when that is unset) as the parent of its default data directory; it reads nothing else from the environment and no config file. A copyable example with safe defaults is `phone-link.example.jsonc` in this package (also in the npm tarball): merge its `env` block into your OpenCode config, or set the same variables where OpenCode is launched. With nothing set, pairing works on the defaults. The panel's Doctor section always shows the effective ports, bind host, UDP and transport state, data folder and log path (never a password, key or owner token), so you can confirm what actually took effect.

- `OC_PHONE_LINK_PORT_BASE` - absolute first port of the fixed block (default unset: block 41337 to 41341); set it only when a port is taken. The panel port is then base + 2 (HTTPS pairing base + 1, phone proxy base + 3). An unset, zero or non-numeric value silently means the default block.
- `OC_PHONE_LINK_BIND_HOST` - address to bind, default all interfaces (`0.0.0.0`).
- `OC_PHONE_LINK_DATA_DIR` - where state, TLS material and the agent log live; overrides the `LOCALAPPDATA`-based default.
- `OC_PHONE_LINK_NO_UDP` - set exactly to `1` to disable UDP discovery and pair by address instead.
- `OC_PHONE_LINK_PASSWORD` (or `OPENCODE_SERVER_PASSWORD`) - upstream password the proxy presents when OpenCode asks for one; leave unset unless your OpenCode server needs one the beacon cannot read itself.
- `OC_PHONE_LINK_UPSTREAM` - upstream port override when OpenCode is not on 28894 (auto-detected otherwise).
- `OC_PHONE_LINK_TRANSPORT` - set exactly to `tunnel` to start the plain-HTTP, loopback-bound listener on 41341 (base + 4) for a tunnel you provision.
- `OC_PHONE_LINK_TRAY` - set exactly to `0` to opt out of the bundled Windows x64 tray app (`tray/oc-phone-link-tray.exe` beside `beacon.mjs`, a silent GUI the plugin spawns at beacon start and stops on dispose; never installed). Default: unset, which spawns it on Windows when that executable exists. Other platforms never spawn it.

The test seam also reads `OC_PHONE_LINK_TEST`; only `beacon.test.mjs` sets it.

## Requirement history

An earlier README listed this requirement line. The package peer in the README Requirements section supersedes it:

- OpenCode V2.

## Links

- [npm](https://www.npmjs.com/package/oc-phone-link)
- [Package source](https://github.com/nathwn12/oc-collections/tree/main/packages/oc-phone-link)
- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-phone-link/docs/GUIDE.md)
- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Releases](https://github.com/nathwn12/oc-collections/releases)
- [MIT licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)