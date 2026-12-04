<p align="center"><img src="https://raw.githubusercontent.com/nathwn12/oc-collections/main/packages/oc-phone-link/assets/icon.svg" width="120" height="120" alt="oc-phone-link icon" /></p>
<h1 align="center">oc-phone-link</h1>

<p align="center"><strong>Drive OpenCode from an Android phone on the same Wi-Fi: in-server beacon, pinned TLS, one PIN, no tray, no QR.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/oc-phone-link"><img src="https://img.shields.io/npm/v/oc-phone-link" alt="npm version"></a>
  <img src="https://img.shields.io/badge/platform-windows--linux-2b3137" alt="platform">
  <a href="https://github.com/nathwn12/oc-collections/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT"></a>
</p>

## Install

Install the published [oc-phone-link plugin](https://www.npmjs.com/package/oc-phone-link) with the official OpenCode command, then restart OpenCode:

```sh
opencode plugin add oc-phone-link
```

Or add the plugin to your config yourself:

```json
{ "plugins": ["oc-phone-link"] }
```

Config file: `%USERPROFILE%\.config\opencode\opencode.jsonc` on Windows or `~/.config/opencode/opencode.jsonc` on macOS/Linux.

Inside config values OpenCode also substitutes `{env:USERPROFILE}` (Windows) and `{env:HOME}` (macOS/Linux) — config-string syntax, not shell syntax.

There is no version pin here on purpose: npm's published version changes on every release, so the install line stays true after the next publish. Two version numbers are in play and they are not the same: the beacon is this npm plugin, whose version is the package version shown in the badge above; the Android app has its own version, currently 2.4.0. Both are needed for the four-digit pairing flow below. The plugin starts the beacon during setup and stops it when the session disposes. There is no tray app, no separate service and no QR code: the beacon is a keyed reverse proxy in front of the OpenCode server your PC already runs.

## Upgrading from 2.2.0 or 2.3.x

An eight-digit PIN stored by an older beacon cannot work with the four-digit rule. On first start the beacon clears that PIN and its claim and logs one line in `agent.log`: set a four-digit PIN again on the PC. Device keys, paired phones and the owner token are kept, so paired devices stay paired and keep using their existing keys while the new PIN is set. The migration runs once; a state that already stores the PIN length is left untouched, including across restarts.

## First use — one entry, then automatic

1. Connect the PC and Android phone to the same Wi-Fi (or use the tunnel transport with an app that supports it).
2. Install the Android app from the [oc-phone-link Releases page](https://github.com/nathwn12/oc-collections/releases/tag/oc-phone-link-latest); the APK linked there is app version 2.4.0 — [direct download](https://github.com/nathwn12/oc-collections/releases/download/oc-phone-link-latest/oc-phone-link.apk). The page keeps that stable filename updated for each app release. From app 2.4.0 the app and beacon share the four-digit flow; a 2.2.0 app still expects eight digits and cannot pair with this build.
3. Open `https://localhost:41338` on the PC. That page is the beacon's own control panel. Set a **four-digit** PIN there (or let the phone set the first one in step 5).
4. Open the phone app. You can let discovery find the PC, or enter the beacon address once and call `GET /info?pair=1` on the HTTPS port (41338) instead. That endpoint returns the beacon's LAN `urls` and `agentUrls`, `httpsPort`, `proxyPort`, `hosts`, `fingerprint` and `pinRequired` (`true` when no code has been set yet). It returns no code, key, owner token or password; a plain `GET /info` still needs a device key or the owner cookie. This is the pairing-without-discovery path.
5. The app shows a short TLS fingerprint. Compare it with the Verify line on the PC page. Enter the four digits **once** after the fingerprints match: the first code can be set from the phone through `/setup`, and a later device uses `/auth`. A successful call mints a device key. Five wrong codes from one source IP in five minutes arm a 15-minute lockout for that source; only a wrong code counts, and a correct one clears the record.
6. Every later launch reuses that device key and asks for nothing. The key idle-expires after 180 days and rotates after 45 days of age on use; each use refreshes the idle clock, so weekly use never re-pairs. At most 16 keys are held.

Discovery order on the phone is: last proven address first, then a UDP broadcast probe on 41337, then a parallel HTTPS scan of the local /24 on 41338. Entering the address and using `/info?pair=1` skips all three probes.

The PC page also lists paired devices with issue date, last use and last IP, and can revoke one device, revoke all of them, or reset the PIN. A revoked key fails closed on its next request.

Once paired, the phone sends its requests to the beacon on port 41340, which checks the device key and forwards to OpenCode on its own port (28894 by default). The beacon keeps a loopback-only, plain-HTTP owner panel on 41339. When `OC_PHONE_LINK_TRANSPORT=tunnel` is set it also starts a plain-HTTP listener bound to `127.0.0.1:41341` for a tunnel client you provision. That listener serves the proxy plus `/health`, `/auth` and `/info` (plain `/info` still needs a device key or owner cookie, while `/info?pair=1` stays available for pairing) and answers 404 for `/setup`, `/reset` and `/revoke`. It does not exist in the default local-network mode.

By default nothing is uploaded anywhere: discovery, pairing and proxying all stay on your local network. Under `OC_PHONE_LINK_TRANSPORT=tunnel`, traffic through the 41341 listener is carried out of your network by the tunnel you provision, so that default claim no longer holds for those requests. The package itself ships no cloud relay, account or telemetry.

## Troubleshooting

- **The phone cannot find the beacon.** The app tries the last proven address, then UDP broadcast on 41337, then a parallel HTTPS /24 sweep on 41338; a blocked UDP port still leaves the sweep. `OC_PHONE_LINK_NO_UDP=1` disables the beacon's UDP listener for pair-by-address setups; enter the beacon address and use `GET /info?pair=1` instead. The log writes a `discovery addresses` line at startup and a `discovery request ... answer on` line for each probe, naming the addresses the beacon answers on; a probe from any other source is logged once per source as `discovery unexpected source`. Check `agent.log` before assuming the Wi-Fi is at fault.
- **The TLS fingerprints differ.** Do not enter the PIN. Confirm the phone is showing this PC's beacon and compare its short fingerprint with the Verify line on the PC page before trying again.
- **The Android app cannot pair.** The old Android 1.4.1 and 2.2.0 apps expect eight digits and cannot pair with this beacon. Install the 2.4.0 app from the [Releases page](https://github.com/nathwn12/oc-collections/releases/tag/oc-phone-link-latest).
- **The control panel does not open.** Confirm the plugin loaded after the OpenCode restart. If a port is taken, set `OC_PHONE_LINK_PORT_BASE` to shift the fixed port block.

## Development

Run these from the package directory (`packages/oc-phone-link`) in a repo checkout; neither script ships in the npm tarball:

```sh
node --test beacon.test.mjs
node probe-bench.mjs
```

The test file covers PIN derivation, key revoke and rotation, discovery and the proxy gate. The bench script measures UDP discovery and the first proxied response on loopback through the public startBeacon seam.

## Security

- **PIN**: exactly four digits (`^\d{4}$` in the panel, `/setup` and `/auth`), stretched with the same PBKDF2-SHA256 at 600,000 iterations and stored salted and hashed. Only the owner's own networks may claim the first PIN.
- **TLS**: a self-signed certificate is generated on first start and pinned by the phone on first use. The PC page prints the full fingerprint and a short form for comparison.
- **Keys**: per-device, tagged with the device that minted them. A key idle-expires after 180 days (`KEY_TTL`) and rotates after 45 days of age on use; presenting it refreshes the idle clock, so wall-clock age alone never expires a key in use. The cookie carries a matching 180-day `Max-Age`. A targeted revoke fails closed and drops only that device's keys; revoke all drops every key.
- **Lockout**: at most five wrong codes from one source IP in five minutes; the fifth arms a 15-minute lockout that is logged once. Constants in `beacon.mjs`: `AUTH_FAIL_MAX = 5`, `AUTH_WINDOW_MS = 5 * 60 * 1000`, `AUTH_LOCKOUT_MS = 15 * 60 * 1000`.
- **Pre-pair info**: `GET /info?pair=1` exposes only endpoint discovery (LAN URLs, HTTPS port, `pinRequired`); no code, key, owner token or password. Plain `/info` stays gated.
- **Limits**: ten requests per minute per address, request bodies capped at 4 KB, upstream calls time out after five seconds.
- **Local only**: no telemetry, no cloud relay, no analytics.

## Configuration

The beacon reads the environment variables below, plus `LOCALAPPDATA` (or the process working directory when that is unset) as the parent of its default data directory; it reads nothing else from the environment.

- `OC_PHONE_LINK_PORT_BASE` - shift the fixed port block (41337 to 41341) by an offset, for when a port is taken.
- `OC_PHONE_LINK_BIND_HOST` - address to bind, default all interfaces.
- `OC_PHONE_LINK_DATA_DIR` - where state, TLS material and the agent log live; overrides the `LOCALAPPDATA`-based default.
- `OC_PHONE_LINK_NO_UDP` - set to 1 to disable UDP discovery and pair by address instead.
- `OC_PHONE_LINK_PASSWORD` (or `OPENCODE_SERVER_PASSWORD`) - upstream password the proxy presents when OpenCode asks for one.
- `OC_PHONE_LINK_UPSTREAM` - upstream port override when OpenCode is not on 28894.
- `OC_PHONE_LINK_TRANSPORT` - set to `tunnel` to start the plain-HTTP, loopback-bound listener on 41341 for a tunnel you provision.

## Requirements

- OpenCode V2.
- Node 22 or newer.
- An Android phone on the same Wi-Fi, or the tunnel transport.

## Status

**Unverified** - as-is, use at your own risk.

## Links

- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Releases](https://github.com/nathwn12/oc-collections/releases)
- [Package source](https://github.com/nathwn12/oc-collections/tree/main/packages/oc-phone-link)
- [MIT licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)
