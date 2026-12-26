<p align="center"><img src="assets/icon.svg" width="120" alt="oc-phone-link icon" /></p>
<h1 align="center">oc-phone-link</h1>
<p align="center"><strong>Drive OpenCode from an Android phone on the same Wi-Fi: in-server beacon, pinned TLS, a 6-digit one-time pair code, a bundled silent Windows x64 tray app the plugin spawns, no QR.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/oc-phone-link"><img src="https://img.shields.io/npm/v/oc-phone-link" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/platform-any-2b3137" alt="Any platform the host runs on" />
  <a href="https://github.com/nathwn12/oc-collections/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT licence" /></a>
</p>

## Install

```sh
opencode plugin add oc-phone-link
```

That command plus a restart is the only install step. The package's `files[]` ships `cli.mjs` and `tray/oc-phone-link-tray.exe` beside the beacon, so there is no separate installer, MSI, service registration, autostart entry, or download of either.

### Wire it yourself

```json
{ "plugins": ["oc-phone-link"] }
```

Config file: ~/.config/opencode/opencode.jsonc.

## Use it

1. Connect the PC and Android phone to the same Wi-Fi (or use the tunnel transport with an app that supports it).
2. Sideload app 2.7.0 (package app.ocphonelink, minSdk 29, targetSdk 36): a locally built, locally signed APK, cert SHA-256 25cce64238d15173d5995622c4ff05fd6f252046b1f903704fc242dcd6e06c6c, the same signing cert as earlier app builds, so it installs in place over any already-installed oc-phone-link build: no uninstall, no re-pair, paired devices kept. Check its SHA-256 against the 2.7.0 entry in `whitelist.json` before installing. Older builds cannot pair with this beacon.
3. Open the panel link printed when OpenCode starts — http://127.0.0.1:41339/?owner=... on the PC (41338 is the phone pairing port, not the panel). The panel shows the current 6-digit one-time pair code and the short TLS fingerprint. On Windows x64 the plugin spawns the bundled native tray app (tray/oc-phone-link-tray.exe) when the beacon starts and stops it on dispose; it is a silent GUI binary (no console window), never installed, and OC_PHONE_LINK_TRAY=0 opts out. It shows the same pair code.
4. On the phone, compare the short fingerprint with the short code in the Pairing section of the loopback panel, then enter the 6-digit pair code once. Pairing mints a device key for the phone and rotates the pair code to a fresh 6-digit code, so the old code stops working. Later launches reuse the device key and ask for nothing until the key is revoked on the PC or the phone's stored pairing is cleared; every wrong code counts toward a lockout. The panel and tray can Pause/Resume pairing, issue a New pair code, revoke one device, revoke all, or Reset the pair code. Forget, upgrade, rollback and troubleshooting are in the guide.

The beacon reads OC_PHONE_LINK_PORT_BASE, OC_PHONE_LINK_BIND_HOST, OC_PHONE_LINK_DATA_DIR, OC_PHONE_LINK_NO_UDP, OC_PHONE_LINK_PASSWORD, OC_PHONE_LINK_UPSTREAM, OC_PHONE_LINK_TRANSPORT and OC_PHONE_LINK_TRAY; copyable safe defaults are in phone-link.example.jsonc in this package, and the panel's Doctor section shows what is in effect. Its default data directory sits under the local app-data folder, or under the process working directory when that is unset. Discovery, pairing without discovery, pause and reset, the CLI (oc-phone-link status | code | reset) and the later steps are in the [guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-phone-link/docs/GUIDE.md).

## Requirements

- Node ^22.23.4 || ^24.22.1 || >=26.12.1.
- OpenCode V2 with @opencode/plugin >=2.3.2 <3.
- openssl on PATH (used once to mint the pinned TLS certificate).
- Any platform the host runs on. The tray app is a Windows x64 binary the plugin spawns and stops with OpenCode; Linux and macOS run without a tray, with the panel and CLI as the control surface.
- An Android phone on the same Wi-Fi, or the tunnel transport.

## Status

**Active** — maintained, issues welcome.

## Links

- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Releases](https://github.com/nathwn12/oc-collections/releases/tag/oc-phone-link-latest)
- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-phone-link/docs/GUIDE.md)
- [MIT licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)
