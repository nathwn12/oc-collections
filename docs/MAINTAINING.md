# Maintaining oc-collections

Start with the [root README](../README.md) for the public catalog and [RELEASE.md](RELEASE.md) for the canonical release lane. This file is only the maintainer map.

## Key paths

| Path | Job |
| --- | --- |
| [packages/](../packages/) | Workspace packages; read the package's `AGENTS.md` where present before manifest changes. |
| [scripts/workspace-plan.mjs](../scripts/workspace-plan.mjs) | Exact per-workspace check, build and test commands. |
| [scripts/index-table.mjs](../scripts/index-table.mjs) | Shared README grammar and inventory reader. |
| [scripts/check-index.ps1](../scripts/check-index.ps1) | Offline structural gate and post-publish registry gate. |
| [scripts/check-docs.mjs](../scripts/check-docs.mjs) | Path claims and package README front-door rules. |
| [scripts/derive-release.mjs](../scripts/derive-release.mjs) | Version derivation and runner-only version-cell writes. |
| [scripts/release-target.mjs](../scripts/release-target.mjs) | Releasable-package allowlist and registry guard. |
| [scripts/pack-check.mjs](../scripts/pack-check.mjs) | Tarball contents and entry-point checks. |
| [scripts/cleanroom.mjs](../scripts/cleanroom.mjs) | Empty-project install probe. |
| [.github/workflows/ci.yml](../.github/workflows/ci.yml) | Pull-request checks. |
| [.github/workflows/release.yml](../.github/workflows/release.yml) | Tag-triggered npm publish and manual dry run. |

## Index grammar

- Keep one root README table: `Package | Kind | Version | What it does | Install`.
- Every data row starts with `|`; cell one is the bare unscoped label, not a link.
- Cell three carries no version literal (`-`): versions live in each `package.json`; the root repo row uses `—`.
- Keep five columns. Group by row order and prose, never heading rows or a second table; put README, npm and artifact links in later cells.
- Inventory is the root manifest plus `packages/*/package.json` and any `archive/*/package.json`. Package changes also update the workspace plan and release/registry inventories.

## Common commands

Run from the repository root:

```sh
bun install --frozen-lockfile
bun run check
bun run test:isolated
bun run test:isolated:selftest
bun run pack:check
node scripts/workspace-run.mjs check --package <dir>
pwsh -NoProfile -File scripts/check-index.ps1 --structural
node --test scripts/check-version-cell.test.mjs scripts/set-version.test.mjs
node scripts/check-docs.mjs --file docs/MAINTAINING.md
git diff --check
```

Direct workspace-runner checks use `--no-cache`; through a package manager set `OC_CHECK_CACHE=0`. Release rehearsal and registry verification commands live in [RELEASE.md](RELEASE.md).

## Isolated test runs

`node scripts/test-isolated.mjs [--serial] [--package <name>]` runs every workspace's `test` entry from [scripts/workspace-plan.mjs](../scripts/workspace-plan.mjs) inside one temporary root under `os.tmpdir()`, batching all packages instead of isolating each one separately. Each workspace gets its own `home`, `config`, `data`, `cache`, `state`, `tmp` and app data directories; child processes receive redirected `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `XDG_*`, `TMP`/`TEMP`, `JANUA_HOME`, `OC_PHONE_LINK_DATA_DIR`, `OPENCODE_CONFIG_DIR`, `npm_config_cache` and related repo-specific variables. The root is removed on exit. Child environments drop inherited test-runner context (`NODE_TEST_CONTEXT`, `NODE_TEST_WORKER_ID`) and `GIT_INDEX_FILE` so nested `node --test` runs execute instead of skipping. `node scripts/test-isolated.selftest.mjs` proves writes land in the root, outside writes are detected, unknown flags exit 2, and parent test-runner/Git index variables are stripped from child environments.

Before and after the run, the script fingerprints a short list of real user scoped paths (OpenCode config and cache, phone-link and janua app data, and the real temp opencode directory) and fails if any changed or appeared. This is environment redirection plus a targeted leak check, not OS-level sandboxing; it does not block a child that hard-codes an absolute path outside those watched targets, and it does not cover repository working-tree writes. Unrelated processes writing to a watched path on the same host can also register as a leak. On Windows, do not treat it as a substitute for a VM when running untrusted code.

## Check status

`bun run check` is the maintainer gate. `node scripts/docs-check.mjs --report` is the separate phase-1 report-only check; `--strict` exits 1 on any finding and is not the CI gate. Its AGENTS.md version-literal findings conflict with required manifest pins, so record them rather than weakening the index contract. [ADR 0001](adr/0001-vendor-docs-gate.yaml) owns that decision.

[ARCHITECTURE.md](ARCHITECTURE.md) is a short hand-written map, not a live inventory. [MIGRATIONS.md](MIGRATIONS.md) records package history. [scripts/README.md](../scripts/README.md) maps every script by job, and [llms.txt](../llms.txt) is the root agent catalog.
