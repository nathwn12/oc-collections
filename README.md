<h1 align="center">oc-collections</h1>

**OpenCode plugins, MCP servers and CLIs that install one at a time, one folder each.**

## Install

Open [`packages/`](packages), or take a row from the catalog below. Each package installs on its own; nothing here requires the whole repository, and the root manifest is `private: true`, so there is nothing to install for the index itself.

## Use it

The catalog is grouped **Plugin → MCP → CLI → Repo**. Each package row links to its README and npm page; `oc-phone-link` also links its Android APK.

Versions live in each package.json — this index is static; npm shows the published version on each row's linked npm page.

| Package | Kind | Version | What it does | Install |
| --- | --- | --- | --- | --- |
| oc-bifrost | plugin | - | Run V1-era OpenCode plugins on V2: supported hooks bridge, the rest refuse out loud. [README](packages/oc-bifrost/README.md) · [npm](https://www.npmjs.com/package/@nathwn12/oc-bifrost) | `opencode plugin add @nathwn12/oc-bifrost` |
| oc-discord-rpc | plugin | - | An OpenCode plugin that publishes a Discord Rich Presence card with the app name, the selected model's human name and a clock that runs from when OpenCode opened. [README](packages/oc-discord-rpc/README.md) · [npm](https://www.npmjs.com/package/oc-discord-rpc) | `opencode plugin add oc-discord-rpc` |
| oc-flight-deck | plugin | - | Live cost, token, cache and context telemetry for every OpenCode session in your sidebar. [README](packages/oc-flight-deck/README.md) · [npm](https://www.npmjs.com/package/oc-flight-deck) | `opencode plugin add oc-flight-deck` |
| oc-phone-link | plugin | - | Drive OpenCode from an Android phone on the same Wi-Fi: in-server beacon, pinned TLS, one PIN, no tray, no QR. [README](packages/oc-phone-link/README.md) · [npm](https://www.npmjs.com/package/oc-phone-link) | `opencode plugin add oc-phone-link`. [Android APK](https://github.com/nathwn12/oc-collections/releases/tag/oc-phone-link-latest). |
| oc-plugin-view | plugin | - | See every loaded OpenCode server plugin in the sidebar, without opening a dialog. [README](packages/oc-plugin-view/README.md) · [npm](https://www.npmjs.com/package/oc-plugin-view) | `opencode plugin add oc-plugin-view` |
| oc-talk | plugin | - | Two-way cross-session messaging for OpenCode: send an addressed synthetic note to a live session and read the reply. [README](packages/oc-talk/README.md) · [npm](https://www.npmjs.com/package/oc-talk) | `opencode plugin add oc-talk` |
| oc-title | plugin | - | Sets an OpenCode session title from the session's lifecycle, so the list reads as a board. [README](packages/oc-title/README.md) · [npm](https://www.npmjs.com/package/oc-title) | `opencode plugin add oc-title` |
| janua | MCP | - | Persistent interactive terminals for agents: spawn once, then write and read across calls. [README](packages/janua/README.md) · [npm](https://www.npmjs.com/package/@nathwn12/janua) | `npx @nathwn12/janua` |
| oc-harness-setup | CLI | - | A consent-first OpenCode starter for Windows with skills and a doctor gate in one command. [README](packages/oc-harness-setup/README.md) · [npm](https://www.npmjs.com/package/oc-harness-setup) | `npx --yes oc-harness-setup setup` |
| rea-shim | CLI | - | Unofficial one-line MCP launcher for REA (morluto/rea). No upstream code and no install hook: the official pinned agent is resolved by npx at run time. [README](packages/rea-shim/README.md) · [npm](https://www.npmjs.com/package/rea-shim) | `npx -y rea-shim@latest` |
| oc-collections | repo | — | This index and the npm-workspaces monorepo behind it. | — |

An MCP goes into your client's server list, a plugin into `plugins` in your `opencode.jsonc`, and a CLI runs once.

`oc-talk`'s opt-in board writes `<dir>/.nstack/board.yaml` into the host repo. If you enable it, add `.nstack` to that repo's `.gitignore`.

## Requirements

- Node 22 or newer. Each workspace's `package.json` declares its own engines range; read that source instead of a copied list.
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

`bun run check` runs the vocabulary and launcher guards, the index check and its self-test, the docs check and its self-test, the host-deps check and its self-test, then every workspace's own check. `bun run pack:check` adds a build and verifies each tarball.
Pre-push hook: run `git config core.hooksPath .githooks` once; it runs `actionlint` on `.github/workflows` if installed (install: https://github.com/rhysd/actionlint/releases, or set `ACTIONLINT`), otherwise it skips.

```text
oc-collections/
|-- packages/    one family package per directory
|-- scripts/     index, docs, workspace and release checks
|-- docs/        maintainer map, architecture, migrations and releases
|-- assets/      signature glyph asset
`-- .github/     workflows, templates and dependabot config
```

A `<package>@<version>` tag is the release: `docs/RELEASE.md` derives each package's version from the commits since its last tag before you tag, then publishes that one package over OIDC with provenance. History lives in `CHANGELOG.md`, at the root for the index and beside each listed package for its release.

## Status

**Active** — maintained, issues welcome.

## Links

- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Release lane](docs/RELEASE.md)
- [Packages on npm](https://www.npmjs.com/~nathwn12)
- [Maintainer map](docs/MAINTAINING.md)
- [Migrations](docs/MIGRATIONS.md)
- [Changelog](CHANGELOG.md)
- [MIT licence](LICENSE)

<p align="center"><sub>Built by nathwn12</sub></p>
