<h1 align="center">oc-collections</h1>

<p align="center"><strong>OpenCode plugins, MCP servers and CLIs that install one at a time, one folder each.</strong></p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-blue.svg"></a>
  <a href="https://github.com/nathwn12/oc-collections/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/nathwn12/oc-collections/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://www.npmjs.com/~nathwn12"><img alt="Packages on npm" src="https://img.shields.io/badge/npm-@nathwn12-CB3837?logo=npm"></a>
</p>

Ten packages for OpenCode 2 and MCP clients — each installs on its own, so take only the one you want from the catalog below. Nothing installs the whole workspace: the root manifest is `private: true`, and every package publishes separately to npm.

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

`opencode plugin add` writes the global config and config changes reload live; use `/reload` if a plugin does not appear. `opencode mcp add` defaults to project config — add `--global` to install the server for every project.

## Catalog

Catalog grouped **Plugin → MCP → CLI → Repo**; each row links its README and npm page (`oc-phone-link` also its APK). Versions live in each `package.json`; this index is static.

| Package | Kind | Version | What it does | Install |
| --- | --- | --- | --- | --- |
| oc-bifrost | plugin | - | Run V1-era OpenCode plugins on V2: supported hooks bridge, the rest refuse out loud. [README](packages/oc-bifrost/README.md) · [npm](https://www.npmjs.com/package/@nathwn12/oc-bifrost) | `opencode plugin add @nathwn12/oc-bifrost` |
| oc-discord-rpc | plugin | - | Publishes a Discord Rich Presence card: app name, the model's human name and a clock from when OpenCode opened. [README](packages/oc-discord-rpc/README.md) · [npm](https://www.npmjs.com/package/oc-discord-rpc) | `opencode plugin add oc-discord-rpc` |
| oc-flight-deck | plugin | - | Live cost, token, cache and context telemetry for every OpenCode session in your sidebar. [README](packages/oc-flight-deck/README.md) · [npm](https://www.npmjs.com/package/oc-flight-deck) | `opencode plugin add oc-flight-deck` |
| oc-phone-link | plugin | - | Drive OpenCode from an Android phone on the same Wi-Fi: in-server beacon, pinned TLS, 6-digit pair code, native Windows tray. [README](packages/oc-phone-link/README.md) · [npm](https://www.npmjs.com/package/oc-phone-link) · [Android APK guide](packages/oc-phone-link/android/README.md) | `opencode plugin add oc-phone-link` |
| oc-plugin-view | plugin | - | See every loaded OpenCode server plugin in the sidebar, without opening a dialog. [README](packages/oc-plugin-view/README.md) · [npm](https://www.npmjs.com/package/oc-plugin-view) | `opencode plugin add oc-plugin-view` |
| oc-talk | plugin | - | Two-way cross-session messaging for OpenCode: send an addressed synthetic note to a live session and read the reply. [README](packages/oc-talk/README.md) · [npm](https://www.npmjs.com/package/oc-talk) | `opencode plugin add oc-talk` |
| oc-title | plugin | - | Sets an OpenCode session title from the session's lifecycle, so the list reads as a board. [README](packages/oc-title/README.md) · [npm](https://www.npmjs.com/package/oc-title) | `opencode plugin add oc-title` |
| janua | MCP | - | Persistent interactive terminals for agents: spawn once, then write and read across calls. [README](packages/janua/README.md) · [npm](https://www.npmjs.com/package/@nathwn12/janua) | `opencode mcp add janua -- npx -y @nathwn12/janua` |
| oc-harness-setup | CLI | - | A consent-first OpenCode starter for Windows with skills and a doctor gate in one command. [README](packages/oc-harness-setup/README.md) · [npm](https://www.npmjs.com/package/oc-harness-setup) | `npx --yes oc-harness-setup setup` |
| rea-shim | CLI | - | Unofficial one-line MCP launcher for REA. No upstream code or install hook: pinned agent resolved by npx at run time. [README](packages/rea-shim/README.md) · [npm](https://www.npmjs.com/package/rea-shim) | `opencode mcp add rea -- npx -y rea-shim@latest` |
| oc-collections | repo | — | This index and the npm-workspaces monorepo behind it. | — |

An MCP goes into your client's server list, a plugin into `plugins` in your `opencode.jsonc`, and a CLI runs once. Notes:

- `oc-talk`'s opt-in board writes `<dir>/.nstack/board.yaml` into the host repo. If you enable it, add `.nstack` to that repo's `.gitignore`.
- `oc-phone-link` ships a locally built Android app; check its SHA-256 against `whitelist.json` and the guide before sideloading.
- `oc-harness-setup` asks for confirmation at the plan before writing; run `setup --dry-run` or `setup --ci` first when an agent is preparing the plan for a human.

### Which one do I need?

- **Sidebar telemetry or plugin visibility:** `oc-flight-deck`, `oc-plugin-view`.
- **Session organization or coordination:** `oc-title` for lifecycle titles, `oc-talk` for cross-session messages.
- **Run existing V1 plugins on V2:** `oc-bifrost`.
- **Discord presence / phone control:** `oc-discord-rpc`, `oc-phone-link`.
- **Agent tools outside OpenCode or reusable terminals:** `janua` (MCP), `rea-shim` (MCP launcher).
- **Starter harness for Windows:** `oc-harness-setup`.

## For AI agents

Read [llms.txt](llms.txt) for a single-file, machine-friendly catalog with install commands, requirements and links to tool schemas and skills. Every package README follows the same order: `Install` → `Use it` → `Requirements` → `Status` → `Links`; each package's guide carries the full behavior and options.

## Requirements

- Node in the `engines` range each workspace's `package.json` declares; read that source instead of a copied list.
- OpenCode 2 for the plugins and the starter. Each package's install guide and manifest state its own host floor; read those sources rather than a copied table.
- Windows 10 or 11 x64 for `oc-harness-setup`. `rea-shim` and `janua` run on Windows, Linux and macOS.
- An MCP client for `janua` and `rea-shim`.
- The TUI plugins run inside the OpenCode host, which supplies the plugin runtime and OpenTUI packages; their README requirements list the peer floors.

## Development

From the repo root:

```sh
bun install --frozen-lockfile
bun run check
bun run test:isolated
bun run pack:check
```

`bun run check` runs the vocabulary, launcher, index, docs and host-deps guards (with self-tests), then every workspace's own check. `bun run test:isolated` batches every workspace test suite inside one temporary isolated environment with redirected home, config, cache and temp paths, then verifies the real user paths were untouched; `bun run test:isolated:selftest` proves that harness. `bun run pack:check` adds a build and verifies each tarball. Pre-push hook: `git config core.hooksPath .githooks` once (runs `actionlint` on workflows if installed, else skips).

```text
oc-collections/
|-- packages/    one family package per directory
|-- scripts/     index, docs, workspace, isolated-test and release checks (map in scripts/README.md)
|-- docs/        maintainer map, architecture, migrations and releases
|-- assets/      signature glyph asset
`-- .github/     workflows, templates and dependabot config
```

A `<package>@<version>` tag releases that package to npm (`docs/RELEASE.md`). Plugin releases live on npm per package; the sole GitHub Release is the signed `oc-phone-link` APK. History lives in `CHANGELOG.md`.

## Status

**Active** — maintained, issues welcome.

## License

MIT — see [LICENSE](LICENSE).

## Links

- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Release lane](docs/RELEASE.md)
- [Packages on npm](https://www.npmjs.com/~nathwn12)
- [Maintainer map](docs/MAINTAINING.md)
- [Architecture](docs/ARCHITECTURE.md)
- [LLM index](llms.txt)
- [Migrations](docs/MIGRATIONS.md)
- [Changelog](CHANGELOG.md)
- [MIT licence](LICENSE)

<p align="center"><sub>Built by nathwn12</sub></p>
