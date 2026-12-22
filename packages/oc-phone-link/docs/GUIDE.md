<p align="center">
  <img src="../assets/icon.svg" width="120" height="120" alt="oc-phone-link icon" />
</p>
<h1 align="center">oc-phone-link guide</h1>

<p align="center"><a href="https://www.npmjs.com/package/oc-phone-link"><img src="https://img.shields.io/npm/v/oc-phone-link" alt="npm version"></a></p>

## How it works

The beacon is a keyed reverse proxy in front of the OpenCode server on this PC. The sections below cover pairing, configuration and security.

## Install

There is no version pin here on purpose: npm's published version changes on every release, so the install line stays true after the next publish. Two version numbers are in play and they are not the same: the beacon is this npm plugin, whose version is the package version shown in the badge above; the Android app has its own version, currently 2.5.0. Both are needed for the four-digit pairing flow below. The plugin starts the beacon during setup and stops it when the session disposes. There is no tray app, no separate service and no QR code: the beacon is a keyed reverse proxy in front of the OpenCode server your PC already runs.

Current requirement: OpenCode V2 with @opencode/plugin >=2.3.2 <3 (see README Requirements). One PC prerequisite is easy to miss: `openssl` must be on PATH — the beacon uses it once, on first start, to mint its pinned TLS certificate; without it the plugin refuses to start and says so in `agent.log`.

## Upgrading from 2.2.0 or 2.3.x

An eight-digit PIN stored by an older beacon cannot work with the four-digit rule. On first start the beacon clears that PIN and its claim and logs one line in `agent.log`: set a four-digit PIN again on the PC. Device keys, paired phones and the owner token are kept, so paired devices stay paired and keep using their existing keys while the new PIN is set. The migration runs once; a state that already stores the PIN length is left untouched, including across restarts.

## First use — one entry, then automatic

1. Connect the PC and Android phone to the same Wi-Fi (or use the tunnel transport with an app that supports it).
2. Install the Android app from the [oc-phone-link Releases page](https://github.com/nathwn12/oc-collections/releases/tag/oc-phone-link-latest); the APK linked there is app version 2.5.0 — [direct download](https://github.com/nathwn12/oc-collections/releases/download/oc-phone-link-latest/oc-phone-link.apk). The page keeps that stable filename updated for each app release. From app 2.4.0 the app and beacon share the four-digit flow; a 2.2.0 app still expects eight digits and cannot pair with this build. App 2.5.0 is signed with a fresh key because the 2.4.0 signing key is lost, so Android refuses an in-place update over 2.4.0: uninstall app 2.4.0 first, install 2.5.0, then pair once more with the PIN. The PC-side PIN, device keys and owner token are untouched, so pairing again mints a fresh device key and nothing else changes. Installing a corrected 2.5.0 APK over an existing 2.5.0 install updates in place with no re-pair: the correction keeps package `app.ocphonelink`, app version 2.5.0 and the same signing cert, and only restores the launcher icon and branded dark UI.
3. Open the panel link printed when OpenCode starts: `http://127.0.0.1:41339/?owner=<token>` on the PC (with `OC_PHONE_LINK_PORT_BASE` set, the panel port is base + 2). That loopback page is the beacon's own control panel — its Setup checklist walks you from PIN to pairing, and its Pairing section shows the short fingerprint code and the manual pairing address. Do not use `https://…:41338` for the panel: 41338 is the HTTPS pairing port the phone uses, not the panel. Set a **four-digit** PIN there (or let the phone set the first one in step 5).
4. Open the phone app. You can let discovery find the PC, or enter the beacon address once and call `GET /info?pair=1` on the HTTPS port (41338) instead. Discovery only counts the PC as found when the beacon reports OpenCode itself up (`GET /health` upstream state); a beacon answering while OpenCode is closed on that PC is skipped with an open-OpenCode-first message. That endpoint returns the beacon's LAN `urls` and `agentUrls`, `httpsPort`, `proxyPort`, `hosts`, `fingerprint` and `pinRequired` (`true` when no code has been set yet). It returns no code, key, owner token or password; a plain `GET /info` still needs a device key or the owner cookie. This is the pairing-without-discovery path.
5. The app shows a short TLS fingerprint. Compare it with the short code in the Pairing section of the PC panel. Enter the four digits **once** after the fingerprints match: the first code can be set from the phone through `/setup`, and a later device uses `/auth`. A successful call mints a device key. Five wrong codes from one source IP in five minutes arm a 15-minute lockout for that source; only a wrong code counts, and a correct one clears the record.
6. Every later launch reuses that device key and asks for nothing. The key idle-expires after 180 days and rotates after 45 days of age on use; each use refreshes the idle clock, so weekly use never re-pairs. At most 16 keys are held.

Discovery order on the phone is: last proven address first, then a UDP broadcast probe on 41337, then a parallel HTTPS scan of the local /24 on 41338. Entering the address and using `/info?pair=1` skips all three probes.

The PC page also lists paired devices with issue date, last use and last IP, and can revoke one device, revoke all of them, or reset the PIN. A revoked key fails closed on its next request.

Once paired, the phone sends its requests to the beacon on port 41340, which checks the device key and forwards to OpenCode on its own port (28894 by default). The beacon keeps a loopback-only, plain-HTTP owner panel on 41339 (Setup checklist, PIN, Pairing, Devices, Manage and Doctor sections). When `OC_PHONE_LINK_TRANSPORT=tunnel` is set it also starts a plain-HTTP listener bound to `127.0.0.1:41341` for a tunnel client you provision. That listener serves the proxy plus `/health`, `/auth` and `/info` (plain `/info` still needs a device key or owner cookie, while `/info?pair=1` stays available for pairing) and answers 404 for `/setup`, `/reset` and `/revoke`. It does not exist in the default local-network mode.

By default nothing is uploaded anywhere: discovery, pairing and proxying all stay on your local network. Under `OC_PHONE_LINK_TRANSPORT=tunnel`, traffic through the 41341 listener is carried out of your network by the tunnel you provision, so that default claim no longer holds for those requests. The package itself ships no cloud relay, account or telemetry.

## Troubleshooting

- **The phone cannot find the beacon.** The app tries the last proven address, then UDP broadcast on 41337, then a parallel HTTPS /24 sweep on 41338; a blocked UDP port still leaves the sweep. `OC_PHONE_LINK_NO_UDP=1` disables the beacon's UDP listener for pair-by-address setups; enter the beacon address and use `GET /info?pair=1` instead. The panel's Pairing section prints that manual pairing address (`https://<this-PC-LAN-IP>:41338/info?pair=1`) so you do not have to invent it; also confirm both devices are on the same Wi-Fi (not a guest/AP-isolated network) and accept any Windows firewall prompt for OpenCode. The log writes a `discovery addresses` line at startup and a `discovery request ... answer on` line for each probe, naming the addresses the beacon answers on; a probe from any other source is logged once per source as `discovery unexpected source`. Check `agent.log` before assuming the Wi-Fi is at fault.
- **The TLS fingerprints differ.** Do not enter the PIN. Confirm the phone is showing this PC's beacon and compare its short fingerprint with the short code in the Pairing section of the PC panel before trying again.
- **The Android app cannot pair.** The old Android 1.4.1 and 2.2.0 apps expect eight digits and cannot pair with this beacon. Install the 2.5.0 app from the [Releases page](https://github.com/nathwn12/oc-collections/releases/tag/oc-phone-link-latest). If 2.4.0 is already installed, uninstall it first — 2.5.0 uses a fresh signing key, so an in-place update is refused — then install 2.5.0 and pair once with the PIN; the PC-side PIN and keys survive.
- **The control panel does not open, or you land on a JSON page.** The panel is not on 41338 — that port answers JSON, not a page. Open the exact `http://127.0.0.1:41339/?owner=<token>` link printed when OpenCode started (with `OC_PHONE_LINK_PORT_BASE` set, the panel port is base + 2). A bare `http://127.0.0.1:41339/` visit now explains this instead of showing JSON; if you cleared cookies, reopen the printed link. Confirm the plugin loaded after the OpenCode restart. If a port is taken, set `OC_PHONE_LINK_PORT_BASE` to shift the fixed port block.
- **The plugin seems absent and no panel exists.** Check `agent.log` for `tls unavailable, refusing to serve`: that means `openssl` is not on PATH (it is needed once to mint the certificate). Install it or add its folder to PATH, then restart OpenCode.
- **Wrong PINs keep being refused.** Five wrong codes from one source in five minutes lock that source out for 15 minutes (and ten wrong codes overall in 15 minutes lock everyone out for 15 minutes); wait, then enter the code once, slowly. The panel shows errors in plain language with a retry countdown.

## Development

Run these from the package directory (`packages/oc-phone-link`) in a repo checkout; neither script ships in the npm tarball:

```sh
node --test beacon.test.mjs
node probe-bench.mjs
```

The test file covers PIN derivation, key revoke and rotation, discovery and the proxy gate. The bench script measures UDP discovery and the first proxied response on loopback through the public startBeacon seam.

## Security

- **PIN**: exactly four digits (`^\d{4}$` in the panel, `/setup` and `/auth`), stretched with the same PBKDF2-SHA256 at 600,000 iterations and stored salted and hashed. Only the owner's own networks may claim the first PIN.
- **TLS**: a self-signed certificate is generated on first start and pinned by the phone on first use. The panel's Pairing section prints the short code for comparison plus the full fingerprint.
- **Keys**: per-device, tagged with the device that minted them. A key idle-expires after 180 days (`KEY_TTL`) and rotates after 45 days of age on use; presenting it refreshes the idle clock, so wall-clock age alone never expires a key in use. The cookie carries a matching 180-day `Max-Age`. A targeted revoke fails closed and drops only that device's keys; revoke all drops every key.
- **Lockout**: at most five wrong codes from one source IP in five minutes; the fifth arms a 15-minute lockout that is logged once. A global backstop counts ten wrong codes overall in 15 minutes and locks everyone out for 15 minutes. Constants in `beacon.mjs`: `AUTH_FAIL_MAX = 5`, `AUTH_WINDOW_MS = 5 * 60 * 1000`, `AUTH_LOCKOUT_MS = 15 * 60 * 1000`, `AUTH_GLOBAL_FAIL_MAX = 10`, `AUTH_GLOBAL_WINDOW_MS = 15 * 60 * 1000`, `AUTH_GLOBAL_LOCKOUT_MS = 15 * 60 * 1000`.
- **Pre-pair info**: `GET /info?pair=1` exposes only endpoint discovery (LAN URLs, HTTPS port, `pinRequired`); no code, key, owner token or password. Plain `/info` stays gated.
- **Limits**: ten requests per minute per address, request bodies capped at 4 KB, upstream calls time out after five seconds.
  Each listener accepts at most 512 connections (the all-interfaces bind is by design for LAN phones), upstream port and password lookup runs as an async single-flight resolution with 30s negative caching so unauthenticated pairing hits cannot freeze the beacon, and the Android app source lives in this repo at `packages/oc-phone-link/android` with its own app versioning independent of this npm beacon.
- **Local only**: no telemetry, no cloud relay, no analytics.

## PIN persistence and reset (manual only)

The PIN is set once and saved hashed in the beacon state file. It survives beacon restarts, OpenCode restarts and plugin updates at the same state version; nothing clears it automatically. On the phone, the device key saved at pairing likewise survives app updates installed in place (same package, same signing cert). A clean install of the app (uninstall, then install the same APK again) starts unpaired by design — enter the same PIN once and it pairs again, minting a fresh device key.

Reset is manual only, on this PC. Easiest path: ask your agent to reset your oc-phone-link PIN — your agent runs the reset below for you, then you set the PIN you want and pair again. The two ways reset can run:

- The panel's Reset button (owner token required), or
- The command `oc-phone-link reset` on the PC (from the installed plugin's `bin`; `oc-phone-link status` shows whether a PIN is saved and how many devices are paired). Until a publish carrying the command rolls out, an agent can run the same reset directly against the local state.

Reset backs up `state.json` to `state.json.bak-<timestamp>` first, clears the PIN and every device key, and keeps the owner token, so the panel link stays valid. Phones must then pair once more with the new PIN. There is no automatic or remote reset.

## Configuration

The beacon reads the environment variables below, plus `LOCALAPPDATA` (or the process working directory when that is unset) as the parent of its default data directory; it reads nothing else from the environment and no config file. A copyable example with safe defaults is `phone-link.example.jsonc` in this package (also in the npm tarball): merge its `env` block into your OpenCode config, or set the same variables where OpenCode is launched. With nothing set, pairing works on the defaults. The panel's Doctor section always shows the effective ports, bind host, UDP and transport state, data folder and log path (never a password, key or owner token), so you can confirm what actually took effect.

- `OC_PHONE_LINK_PORT_BASE` - absolute first port of the fixed block (default unset: block 41337 to 41341); set it only when a port is taken. The panel port is then base + 2 (HTTPS pairing base + 1, phone proxy base + 3). An unset, zero or non-numeric value silently means the default block.
- `OC_PHONE_LINK_BIND_HOST` - address to bind, default all interfaces (`0.0.0.0`).
- `OC_PHONE_LINK_DATA_DIR` - where state, TLS material and the agent log live; overrides the `LOCALAPPDATA`-based default.
- `OC_PHONE_LINK_NO_UDP` - set exactly to `1` to disable UDP discovery and pair by address instead.
- `OC_PHONE_LINK_PASSWORD` (or `OPENCODE_SERVER_PASSWORD`) - upstream password the proxy presents when OpenCode asks for one; leave unset unless your OpenCode server needs one the beacon cannot read itself.
- `OC_PHONE_LINK_UPSTREAM` - upstream port override when OpenCode is not on 28894 (auto-detected otherwise).
- `OC_PHONE_LINK_TRANSPORT` - set exactly to `tunnel` to start the plain-HTTP, loopback-bound listener on 41341 (base + 4) for a tunnel you provision.

The test seam also reads `OC_PHONE_LINK_TEST` (`beacon.mjs:1625`); only `beacon.test.mjs` sets it.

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
