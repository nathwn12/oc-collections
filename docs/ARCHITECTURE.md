# Architecture

The catalog and ten released packages live in one npm-workspaces monorepo. Each package is self-contained: it installs alone from npm, ships its own README, guide, changelog and assets, and never imports another workspace at runtime.

## Layout

- `packages/` — one directory per published package. Each carries its own manifest, README front door and tests.
- `scripts/` — repository gates and release automation; see [scripts/README.md](../scripts/README.md) for the file map.
- `docs/` — maintainer map, this overview, migrations, release lane, ADRs and the docs-gate spec.
- `llms.txt` — single-file catalog for AI agents.
- `.github/` — CI, release, upstream-watch and dependency automation.

## Packages

| Package | Kind | Entry point | Runtime |
| --- | --- | --- | --- |
| oc-bifrost | plugin | `dist/index.js` | OpenCode V2 server; bridges V1 hooks or refuses explicitly |
| oc-discord-rpc | plugin | `src/index.js` | OpenCode V2 server; Discord IPC presence |
| oc-flight-deck | plugin | `dist/index.js`, `dist/tui/index.js` | OpenCode V2 server no-op + TUI sidebar |
| oc-phone-link | plugin | `index.js` | OpenCode V2 server; beacon, TLS, tray |
| oc-plugin-view | plugin | `dist/index.js`, `dist/tui.js` | OpenCode V2 server no-op + TUI sidebar |
| oc-talk | plugin | `src/index.js` | OpenCode V2 server; cross-session messaging tools |
| oc-title | plugin | `index.js`, `rpc.js` | OpenCode V2 server; lifecycle title writer + RPC |
| janua | MCP server | `bin/janua.js` | stdio MCP; PTY sessions and MCP gateway |
| oc-harness-setup | CLI | `bin/cli.js` | Node CLI; starter harness, doctor, evolve |
| rea-shim | CLI | `bin/rea-shim.js` | Node launcher; MCP stdio shim for REA |

## Build and test flow

- `scripts/workspace-plan.mjs` is the single source of per-workspace check, build and test commands.
- `scripts/workspace-run.mjs` runs that plan in parallel with an optional green cache.
- `scripts/test-isolated.mjs` runs every workspace test in one temporary isolated environment with redirected user paths and a leak check.
- `oc-flight-deck` and `oc-plugin-view` commit their compiled `dist/` entries and verify them with `check:dist`; `oc-bifrost` compiles at build time.
- Release derivation and publication live in `scripts/derive-release.mjs` and `.github/workflows/release.yml`; see [RELEASE.md](RELEASE.md).

## Contracts

- The root README table is the static catalog: five columns, no version literals in version cells.
- Every package README carries an npm-version badge, the official install command and the front-door section order enforced by `scripts/check-docs.mjs`.
- The root manifest stays private and has no install-time lifecycle scripts.
