<p align="center"><img src="assets/icon.svg" width="120" alt="oc-discord-rpc icon" /></p>
<h1 align="center">oc-discord-rpc</h1>
<p align="center"><strong>Publishes a Discord Rich Presence card: app name, the model's human name and a clock from when OpenCode opened.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/oc-discord-rpc"><img src="https://img.shields.io/npm/v/oc-discord-rpc" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/platform-windows--linux-2b3137" alt="Windows and Linux (macOS untested)" />
  <a href="https://github.com/nathwn12/oc-collections/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT licence" /></a>
</p>

## Install

Install with the official OpenCode command, then restart OpenCode:

```sh
opencode plugin add oc-discord-rpc
```

### Wire it yourself

Add the plugin to `~/.config/opencode/opencode.jsonc` yourself:

```json
{ "plugins": ["oc-discord-rpc"] }
```

The plugin ships with a bundled application id and publishes a card out of the box. No Discord Developer Portal account or setup step is needed.

## Use it

Verify it after the restart: trigger any tool call in a session. The Discord desktop client should show a `Playing OpenCode` card with the model and reasoning lines and an elapsed timer (for example `0:31`, counted from when OpenCode opened) that keeps running while OpenCode stays open.

To use your own application for different branding, create an application in the Discord Developer Portal, enable Rich Presence for it, and pass its id as `appId` (or set `OC_DISCORD_APP_ID`). The [guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-discord-rpc/docs/GUIDE.md) covers the bundled application, what the card shows, and all options. Automated tests cover the package.

## Requirements

- Node `^22.23.4 || ^24.22.1 || >=26.12.1`.
- OpenCode V2 with @opencode/plugin >=2.3.2 <3.
- The Discord desktop client, running locally on the same machine.
- macOS is untested; no live card has been observed there.

## Status

**Active** — maintained, issues welcome.

## Links

- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Releases](https://github.com/nathwn12/oc-collections/releases)
- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-discord-rpc/docs/GUIDE.md)
- [Licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)