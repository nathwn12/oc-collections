<h1 align="center">oc-collections</h1>

<p align="center"><strong>OpenCode plugins, MCP servers and CLIs that install one at a time, one folder each.</strong></p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-blue.svg"></a>
  <a href="https://github.com/nathwn12/oc-collections/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/nathwn12/oc-collections/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://www.npmjs.com/~nathwn12"><img alt="Packages on npm" src="https://img.shields.io/badge/npm-@nathwn12-CB3837?logo=npm"></a>
</p>

Ten packages for OpenCode 2 and MCP clients — each installs on its own, so take only the one you want from the catalog below.

## Quick Start

Pick a row from the catalog and run its install command, for example:

```sh
# Plugin — live telemetry in the OpenCode sidebar
opencode plugin add oc-flight-deck

# MCP server — persistent interactive terminals for agents
opencode mcp add janua -- npx -y @nathwn12/janua

# CLI — consent-first OpenCode starter for Windows
npx --yes oc-harness-setup setup
```

Nothing installs the whole workspace: the root manifest is `private: true`, and every package publishes separately to npm.

## Install

Open [`packages/`](packages) and take a row from the catalog below. Each package installs on its own; the root manifest is `private: true`.

## Use it

Catalog grouped **Plugin → MCP → CLI → Repo**; each row links its README and npm page (`oc-phone-link` also its APK). Versions live in each `package.json`; this index is static.

| Package | Kind | Version | What it does | Install |
| --- | --- | --- | --- | --- |
| oc-bifrost | plugin | - | Run V1-era OpenCode plugins on V2: supported hooks bridge, the rest refuse out loud. [README](packages/oc-bifrost/README.md) · [npm](https://www.npmjs.com/package/@nathwn12/oc-bifrost) | `opencode plugin add @nathwn12/oc-bifrost` |
| oc-discord-rpc | plugin | - | Publishes a Discord Rich Presence card: app name, the model's human name and a clock from when OpenCode opened. [README](packages/oc-discord-rpc/README.md) · [npm](https://www.npmjs.com/package/oc-discord-rpc) | `opencode plugin add oc-discord-rpc` |
| oc-flight-deck | plugin | - | Live cost, token, cache and context telemetry for every OpenCode session in your sidebar. [README](packages/oc-flight-deck/README.md) · [npm](https://www.npmjs.com/package/oc-flight-deck) | `opencode plugin add oc-flight-deck` |
| oc-phone-link | plugin | - | Drive OpenCode from an Android phone on the same Wi-Fi: in-server beacon, pinned TLS, 6-digit pair code, native Windows tray. [README](packages/oc-phone-link/README.md) · [npm](https://www.npmjs.com/package/oc-phone-link) | `opencode plugin add oc-phone-link`. [Android APK](https://github.com/nathwn12/oc-collections/releases/tag/oc-phone-link-latest). |
| oc-plugin-view | plugin | - | See every loaded OpenCode server plugin in the sidebar, without opening a dialog. [README](packages/oc-plugin-view/README.md) · [npm](https://www.npmjs.com/package/oc-plugin-view) | `opencode plugin add oc-plugin-view` |
| oc-talk | plugin | - | Two-way cross-session messaging for OpenCode: send an addressed synthetic note to a live session and read the reply. [README](packages/oc-talk/README.md) · [npm](https://www.npmjs.com/package/oc-talk) | `opencode plugin add oc-talk` |
| oc-title | plugin | - | Sets an OpenCode session title from the session's lifecycle, so the list reads as a board. [README](packages/oc-title/README.md) · [npm](https://www.npmjs.com/package/oc-title) | `opencode plugin add oc-title` |
| janua | MCP | - | Persistent interactive terminals for agents: spawn once, then write and read across calls. [README](packages/janua/README.md) · [npm](https://www.npmjs.com/package/@nathwn12/janua) | `opencode mcp add janua -- npx -y @nathwn12/janua` |
| oc-harness-setup | CLI | - | A consent-first OpenCode starter for Windows with skills and a doctor gate in one command. [README](packages/oc-harness-setup/README.md) · [npm](https://www.npmjs.com/package/oc-harness-setup) | `npx --yes oc-harness-setup setup` |
| rea-shim | CLI | - | Unofficial one-line MCP launcher for REA. No upstream code or install hook: pinned agent resolved by npx at run time. [README](packages/rea-shim/README.md) · [npm](https://www.npmjs.com/package/rea-shim) | `opencode mcp add rea -- npx -y rea-shim@latest` |
| oc-collections | repo | — | This index and the npm-workspaces monorepo behind it. | — |

An MCP goes into your client's server list, a plugin into `plugins` in your `opencode.jsonc`, and a CLI runs once.

`oc-talk`'s opt-in board writes `<dir>/.nstack/board.yaml` into the host repo. If you enable it, add `.nstack` to that repo's `.gitignore`.

## Requirements

- Node `^22.23.4 || ^24.22.1 || >=26.12.1`. Each workspace's `package.json` declares its own engines range; read that source instead of a copied list.
- OpenCode 2 for the plugins and the starter. Each package's install guide and manifest state its own host floor; read those sources rather than a copied table.
- Windows 10 or 11 x64 for `oc-harness-setup`. `rea-shim` and `janua` run on Windows, Linux and macOS.
- An MCP client for `janua` and `rea-shim`.

## Development

From the repo root:

```sh
bun install --frozen-lockfile
bun run check
bun run pack:check
```

`bun run check` runs the vocabulary, launcher, index, docs and host-deps guards (with self-tests), then every workspace's own check; `bun run pack:check` adds a build and verifies each tarball. Pre-push hook: `git config core.hooksPath .githooks` once (runs `actionlint` on workflows if installed, else skips).

```text
oc-collections/
|-- packages/    one family package per directory
|-- scripts/     index, docs, workspace and release checks
|-- docs/        maintainer map, architecture, migrations and releases
|-- assets/      signature glyph asset
`-- .github/     workflows, templates and dependabot config
```

A `<package>@<version>` tag releases that package to npm (`docs/RELEASE.md`); the GitHub Release upserts on the fixed `<package>` tag with the latest commit and date. History lives in `CHANGELOG.md`.

## Status

**Active** — maintained, issues welcome.

## License

MIT — see [LICENSE](LICENSE).

## Links

- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Release lane](docs/RELEASE.md)
- [Packages on npm](https://www.npmjs.com/~nathwn12)
- [Maintainer map](docs/MAINTAINING.md)
- [Migrations](docs/MIGRATIONS.md)
- [Changelog](CHANGELOG.md)
- [MIT licence](LICENSE)

<p align="center"><sub>Built by nathwn12</sub></p>
