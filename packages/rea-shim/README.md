<p align="center"><img src="assets/icon.svg" width="120" alt="rea-shim icon" /></p>
<h1 align="center">rea-shim</h1>
<p align="center"><strong>Unofficial one-line MCP launcher for REA. No upstream code or install hook: pinned agent resolved by npx at run time.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/rea-shim"><img src="https://img.shields.io/npm/v/rea-shim" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/platform-windows--macos--linux-2b3137" alt="Windows, macOS, Linux" />
  <a href="https://github.com/nathwn12/oc-collections/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT licence" /></a>
</p>

## Install

Register the MCP server with the official OpenCode command, then restart your client:

```sh
opencode mcp add rea -- npx -y rea-shim@latest
```

Add `--global` for global config instead of project config. Or add the block yourself:

```json
{
  "mcp": {
    "servers": {
      "rea": {
        "type": "local",
        "command": ["npx", "-y", "rea-shim@latest"]
      }
    }
  }
}
```

Config file: `~/.config/opencode/opencode.jsonc`. Claude Code, Claude Desktop, Cursor and VS Code configs: see the [guide](https://github.com/nathwn12/oc-collections/blob/main/packages/rea-shim/docs/GUIDE.md#multi-client-configs).

### Offline or pinned

Install into the current project with npm instead:

```sh
npm i rea-shim@latest
```

npm links the `rea-shim` command declared in the package's `bin` field at `node_modules/.bin/rea-shim`. A local install is not put on your `PATH`, so bare `rea-shim` does not resolve outside npm scripts — run `./node_modules/.bin/rea-shim --doctor` instead (Windows: `.\node_modules\.bin\rea-shim.cmd --doctor`).

For a bare `rea-shim` on your `PATH` in every directory, install globally:

```sh
npm i -g rea-shim@latest
rea-shim --doctor
```

## Use it

One command starts the server: `npx -y rea-shim@latest`.

With no argument the launcher resolves `rea-agents@7.2.0` with npx and serves it as a stdio JSON-RPC server. `--mcp` is accepted as an alias for the same entry. `--doctor` prints a read-only diagnostic; `--version` and `--help` print the version and usage.

### Modes

Mode words are exact, case-sensitive tokens anywhere in argv, stripped before the child; repeats are fine, `pin`+`bare` exits 1. Prefix forms (`--pin`, `@PIN`, `pinner`) stay unknown arguments.

| Token | Behaviour | Stderr |
| --- | --- | --- |
| `bare` (default) | Resolve pinned `rea-agents@7.2.0` with npx every launch. | `rea-shim: bare: rea-agents@7.2.0 (registry checked at launch)` |
| `pin`, `@pin` | Run exact pinned `rea-agents@7.2.0` from the local npx cache; no network. | `rea-shim: pinned: rea-agents@<version> (update check skipped)` |

Pinned mode (`rea-shim pin`) searches `REA_SHIM_NPX_CACHE`, then the npm-cache and `~/.npm` roots, then `npm config get cache`; only the exact pin qualifies, a miss retries npx once offline, and `--doctor` adds read-only `cached:`/`mode:` lines. Detail: [guide](https://github.com/nathwn12/oc-collections/blob/main/packages/rea-shim/docs/GUIDE.md#pinned-mode).

The shim has no config file and no settings key. The pin and the child command are constants in `bin/rea-shim.js`. See the [guide](https://github.com/nathwn12/oc-collections/blob/main/packages/rea-shim/docs/GUIDE.md) for more.

## Requirements

- Node `^22.23.4 || ^24.22.1 || >=26.12.1`.
- An MCP client.
- Windows, macOS or Linux, as supported by REA. No local Ghidra or JDK is needed just to start the MCP server. Deep native analysis needs a provider configured in REA.

## Status

**Experimental** — pre-release; interfaces may change.

## Links

- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Releases](https://github.com/nathwn12/oc-collections/releases)
- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/rea-shim/docs/GUIDE.md)
- [Upstream: morluto/rea](https://github.com/morluto/rea)
- [MIT licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)
