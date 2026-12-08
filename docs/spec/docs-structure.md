# Documentation structure (oc-collections adoption)

This repository vendors the phase-1 docs gate from the local template repository
`docs-template` at source commit `cffb46a6c6f09ca452ffbf04e14c349fa65af814`. That template owns the general placement
rules; this page records only this repository's adoption and cites the template by
name and commit instead of restating or copying it.

## What this repository owns

- The root [README.md](../../README.md) is the plugin index and the source of truth for its table.
- The root [AGENTS.md](../../AGENTS.md) holds repository policy; package `AGENTS.md` files hold package-local deltas only.
- `docs/` holds migration and release history; each fact lives in one home there.
- Decisions live under `docs/adr/`.

## Vendored gate files

- [docs-check.mjs](../../scripts/docs-check.mjs) — the zero-dependency Node checker, version 0.2.1.
- [docs-check.json](../../docs-check.json) — this repository's config and checker pin.
- [checker.md](checker.md) — what the gate checks here and its expected report.
- [.github/workflows/ci.yml](../../.github/workflows/ci.yml) — pull-request-only `docs` job using pinned offline lychee; a broken internal link fails the job.

Phase 1 is report-only for `scripts/docs-check.mjs` findings; a broken internal link fails the lychee step. The gate's `forbidden` findings on pre-existing policy files are
listed in [checker.md](checker.md); they are reported, not failed.
