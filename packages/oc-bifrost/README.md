<p align="center">
  <img src="https://raw.githubusercontent.com/nathwn12/oc-collections/main/packages/oc-bifrost/assets/icon.svg" width="120" height="120" alt="oc-bifrost icon" />
</p>

<h1 align="center">oc-bifrost</h1>

<p align="center"><strong>Run V1-era OpenCode plugins on V2: supported hooks bridge, the rest refuse out loud.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@nathwn12/oc-bifrost"><img src="https://img.shields.io/npm/v/@nathwn12%2Foc-bifrost" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/platform-windows--linux-2b3137" alt="Windows and Linux" />
  <a href="https://github.com/nathwn12/oc-collections/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT licence" /></a>
</p>

## Install

Install with the official OpenCode command, then restart OpenCode:

```sh
opencode plugin add @nathwn12/oc-bifrost
```

Or add the bridge entry to your config yourself — OpenCode fetches the package from npm at load time, so there is no separate npm install step:

```jsonc
{
  "plugins": [
    {
      "package": "@nathwn12/oc-bifrost",
      "options": { "plugins": ["github:obra/superpowers"], "trustRemote": true }
    }
  ]
}
```

The command installs and registers the bridge; set the `options` above to mount a V1 plugin.

Config file: `%USERPROFILE%\.config\opencode\opencode.jsonc` on Windows or `~/.config/opencode/opencode.jsonc` on macOS/Linux.

Inside config values OpenCode also substitutes `{env:USERPROFILE}` (Windows) and `{env:HOME}` (macOS/Linux) — config-string syntax, not shell syntax.

## First use

Name the plugins you want in the `plugins` option. Accepts four sources: a GitHub snapshot, a registry package, a local path, and the bundled offline `preset:rtk`. A cold `github:` cache refuses until you set `trustRemote`, then pins the snapshot by commit and digest. Registry packages, local paths and `preset:rtk` need no remote trust.

The bridge takes 24 V1 hooks: 5 bridge fully, 10 bridge with a stated loss, and 9 refuse by design. A lost hook is named, never silently dropped. Every load prints `full`, `partial`, or `unsupported` per hook and mirrors it to a durable report file, because the host discards stdout in service and stdio modes.

On each start, read the mount report so a `partial` or `unsupported` verdict tells you exactly what changed before you blame your own plugin.

### Configure it

All settings live in the `options` object of the entry above:

| Option | Effect |
| --- | --- |
| `plugins` | The V1 plugins to mount. Accepts `github:`, registry, local path, and `preset:` sources. |
| `trustRemote` | Allows a cold GitHub fetch. Without it the bridge refuses instead of fetching unverified code. |
| `provision` | How snapshot dependencies are resolved: from the host store, an `npm install --no-save` fallback, or no action. |

A stranded-file scan warns when a V1 plugin file sits in a discovery directory the host would reject before the bridge runs.

## Requirements

- OpenCode V2 with @opencode/plugin >=2.2.6 <3.
- Node 22 or later.
- The npm registry must be reachable for the first fetch of a registry or GitHub plugin.

## Status

**Unverified** — as-is, use at your own risk.

## Links

- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Releases](https://github.com/nathwn12/oc-collections/releases)
- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-bifrost/docs/GUIDE.md)
- [Changelog](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-bifrost/CHANGELOG.md)
- [Third-party notices](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-bifrost/THIRD-PARTY-NOTICES.md)
- [MIT licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)
