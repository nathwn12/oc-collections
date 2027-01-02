<p align="center"><img src="assets/icon.svg" width="120" alt="oc-bifrost icon" /></p>
<h1 align="center">oc-bifrost</h1>
<p align="center"><strong>Run V1-era OpenCode plugins on V2: supported hooks bridge, the rest refuse out loud.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@nathwn12/oc-bifrost"><img src="https://img.shields.io/npm/v/@nathwn12%2Foc-bifrost" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/platform-windows-2b3137" alt="Windows (CI verified)" />
  <a href="https://github.com/nathwn12/oc-collections/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT licence" /></a>
</p>

## Install

Install with the official OpenCode command; config reloads live, and `/reload` forces it.

```sh
opencode plugin add @nathwn12/oc-bifrost
```

### Wire it yourself

Add the bridge entry to `~/.config/opencode/opencode.jsonc` yourself — OpenCode fetches the package from npm at load time, so there is no separate npm install step:

```jsonc
{
  "plugins": [
    {
      "package": "@nathwn12/oc-bifrost",
      "options": { "plugins": ["github:obra/superpowers"] }
    }
  ]
}
```

The command installs and registers the bridge; set `options` to mount a V1 plugin. A cold GitHub snapshot refuses until you opt in with `"trustRemote": true` (or `OC_BIFROST_TRUST=github`) for a publisher you trust, because that code runs with your user rights.

## Use it

Name the plugins you want in the `plugins` option. It accepts four sources: a GitHub snapshot, a registry package, a local path, and the bundled offline `preset:rtk`. A cold `github:` cache refuses until you set `trustRemote`, then pins the snapshot by commit and digest. Registry packages, local paths and `preset:rtk` need no remote trust.

The bridge takes 24 V1 hooks: 5 bridge fully, 10 bridge with a stated loss, and 9 refuse by design. A lost hook is named, never silently dropped. Every load prints `full`, `partial`, or `unsupported` per hook and mirrors it to a durable report file, because the host discards stdout in service and stdio modes. On each start, read the mount report so a `partial` or `unsupported` verdict tells you exactly what changed before you blame your own plugin.

All settings live in the `options` object of the entry above:

| Option | Effect |
| --- | --- |
| `plugins` | The V1 plugins to mount. Accepts `github:`, registry, local path, and `preset:` sources. |
| `trustRemote` | Allows a cold GitHub fetch. Without it the bridge refuses instead of fetching code it has not verified. |
| `provision` | How snapshot dependencies are resolved: from the host store, an `npm install --no-save` fallback, or no action. |

A stranded-file scan warns when a V1 plugin file sits in a discovery directory the host would reject before the bridge runs. Automated tests cover the package. The [guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-bifrost/docs/GUIDE.md) has the full source and hook detail.

## Requirements

- Node `^22.23.4 || ^24.22.1 || >=26.12.1` (the manifest `engines` range).
- OpenCode V2 with @opencode/plugin >=2.2.6 <3.
- The npm registry must be reachable for the first fetch of a registry or GitHub plugin.
- Windows. CI runs this package check on `windows-latest`; other platforms are not CI-verified for this package.

## Status

**Active** — maintained, issues welcome.

## Links

- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Releases](https://github.com/nathwn12/oc-collections/releases)
- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-bifrost/docs/GUIDE.md)
- [Licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)