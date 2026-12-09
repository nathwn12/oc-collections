# Checker contract (oc-collections adoption)

This repository vendors the phase-1 checker from the local template repository
`docs-template` at source commit `cffb46a6c6f09ca452ffbf04e14c349fa65af814`. The implementation and the full contract
are [docs-check.mjs](../../scripts/docs-check.mjs) and the template's own specification; this page
records this repository's configuration and its expected report.

## What runs

`node scripts/docs-check.mjs --report` is the phase-1 gate: it runs `forbidden`, `versions`,
`generated` and `checker`, and exits 0 even when it prints findings. `--strict` exits 1
when there is any finding and is not the phase-1 gate in this repository. Link checking
is a separate pinned offline `lychee` action in
[.github/workflows/ci.yml](../../.github/workflows/ci.yml) `docs` job, not part of the Node tool. A broken internal link fails that step.

Config: [docs-check.json](../../docs-check.json) pins version 0.2.1 and checker SHA-256
`5f470817bb3e544fa5b07f01ac1e199ac61ba0e9564c9a7eafc508edf3579423`;
`node scripts/docs-check.mjs --print-hash` prints the hash of the script actually running.

## Expected report-only findings

None fails the phase-1 report job. Run on 2026-11-29, `node scripts/docs-check.mjs --report`
printed 10 findings, all `forbidden` semver-literal matches in the README index
version cells (README.md:17 through :26, one per released row), ending with
`10 findings (report)` and exit 0. The six findings at fixed AGENTS.md lines
this page listed when written on 2026-11-26 no longer describe the report; a
line list is not the contract, because the index table moves.

The contract is the finding classes, not a count: `forbidden` semver literals
in the index version cells (source-manifest versions the release runner writes
and then restores, per `docs/RELEASE.md`) and any version or host-path strings
the configured `forbidden` patterns catch in AGENTS.md files. At the time the
six-finding list was written those policy files were preserved byte-for-byte by
this adoption: the root file is this repository's active policy surface and the
package files are package-owned policy with their own installation sources, so
relocating those facts exceeded the seam and the findings stayed report-only
rather than suppressed. See [docs-structure.md](docs-structure.md) for where
the gate's files live.
