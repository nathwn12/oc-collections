<p align="center"><img src="assets/icon.svg" width="120" alt="oc-phone-link icon" /></p>
<h1 align="center">oc-phone-link</h1>
<p align="center"><strong>Drive OpenCode from an Android phone on the same Wi-Fi: in-server beacon, pinned TLS, one PIN, no tray, no QR.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/oc-phone-link"><img src="https://img.shields.io/npm/v/oc-phone-link" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/platform-any-2b3137" alt="Any platform the host runs on" />
  <a href="https://github.com/nathwn12/oc-collections/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT licence" /></a>
</p>

## Install

Install the published plugin with the official OpenCode command, then restart OpenCode:

```sh
opencode plugin add oc-phone-link
```

### Wire it yourself

```json
{ "plugins": ["oc-phone-link"] }
```

Config file: `~/.config/opencode/opencode.jsonc`.

## Use it

1. Connect the PC and Android phone to the same Wi-Fi (or use the tunnel transport with an app that supports it).
2. Install the Android app from the [Releases page](https://github.com/nathwn12/oc-collections/releases/tag/oc-phone-link-latest); the APK there is the current app build ([direct download](https://github.com/nathwn12/oc-collections/releases/download/oc-phone-link-latest/oc-phone-link.apk)).
3. Open `https://localhost:41338` on the PC. That page is the beacon's own control panel. Set a four-digit PIN there, or let the phone set the first one in step 4.
4. Enter the four digits once on the phone after the fingerprints match. Later launches reuse the device key.

The beacon reads `OC_PHONE_LINK_PORT_BASE`, `OC_PHONE_LINK_BIND_HOST`, `OC_PHONE_LINK_DATA_DIR`, `OC_PHONE_LINK_NO_UDP`, `OC_PHONE_LINK_PASSWORD`, `OC_PHONE_LINK_UPSTREAM` and `OC_PHONE_LINK_TRANSPORT`. Its default data directory sits under `LOCALAPPDATA`, or under the process working directory when that is unset. Discovery, pairing without discovery and the later steps are in the [guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-phone-link/docs/GUIDE.md).

## Requirements

- Node `^22.23.4 || ^24.22.1 || >=26.12.1`.
- OpenCode V2 with @opencode/plugin >=2.3.2 <3.
- Any platform the host runs on.
- An Android phone on the same Wi-Fi, or the tunnel transport.

## Status

**Active** — maintained, issues welcome.

## Links

- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Releases](https://github.com/nathwn12/oc-collections/releases/tag/oc-phone-link-latest)
- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-phone-link/docs/GUIDE.md)
- [MIT licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)
