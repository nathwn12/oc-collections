# Scripts map

Zero-dependency Node (and one PowerShell) helpers. Run from the repo root with `node scripts/<file>`. Do not move `scripts/docs-check.mjs`: its SHA-256 is pinned in `docs-check.json`.

## Gates and checks

- `scripts/check-docs.mjs` — path claims and package README front-door rules; `scripts/check-docs.selftest.mjs` proves it red/green.
- `scripts/check-index.ps1` — README catalog structural and registry checks; `scripts/check-index.selftest.ps1` proves both.
- `scripts/check-host-deps.mjs` — host-provided packages must stay optional peers only.
- `scripts/check-launcher.mjs`, `scripts/check-launchers.mjs` — Windows launcher and shim checks; `scripts/check-launcher.selftest.mjs`.
- `scripts/check-version-cell.mjs` — release-tag version cell guard; `scripts/check-version-cell.test.mjs`.
- `scripts/check-vocabulary.mjs` — blocks internal vocabulary in root files.
- `scripts/mcp-conformance.mjs` — janua MCP protocol and tool-count conformance.
- `scripts/preflight.mjs` — pre-release local checks; `scripts/preflight.test.mjs`.
- `scripts/docs-check.mjs` — vendored phase-1 docs gate (report mode in CI).
- `scripts/check-cache.mjs` — green-check cache used by the workspace runner.

## Workspace and testing

- `scripts/workspace-plan.mjs` — single source of per-workspace check/build/test commands; `scripts/workspace-plan.test.mjs`.
- `scripts/workspace-run.mjs` — runs the plan with bounded concurrency and optional cache.
- `scripts/test-isolated.mjs` — batches every workspace test into one temporary isolated environment with redirected user paths and a path-leak check.
- `scripts/test-isolated.selftest.mjs` — proves redirection, leak detection and flag errors.
- `scripts/ci-matrix.mjs` — derives the GitHub Actions check matrix from the plan.
- `scripts/cleanroom.mjs` — packs and installs every tarball into an empty project and probes entry points.
- `scripts/pack-check.mjs` — verifies tarball contents, entry points and README description parity.
- `scripts/index-table.mjs`, `scripts/index-registry.ps1` — shared README table grammar and package release registry.

## Release

- `scripts/derive-release.mjs` — version derivation, runner-only cell writes and tag checks.
- `scripts/release-target.mjs` — release allowlist and registry guard; `scripts/release-target.test.mjs`, `scripts/release-target.pbt.test.mjs`.
- `scripts/close-changelog.mjs` — closes a package changelog at the release version.
- `scripts/set-version.mjs` — manifest/lockfile version writer; `scripts/set-version.test.mjs`.
- `scripts/npm-passkey.mjs` — local npm passkey helper.

## Layout rules

- Root configs (`docs-check.json`, `package.json`, `bun.lock`) stay at the repo root.
- Package scripts and tests live inside their package directory.
- Generated lockfiles, `node_modules`, `.cache` and `.stack` are never committed.
