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
`2150c2a5ec1360696fcfc66b6c1326932d96ec06dd80de5ab13252c1154bc485`;
`node scripts/docs-check.mjs --print-hash` prints the hash of the script actually running.

## Expected report-only findings

None fails the phase-1 report job. Run on 2027-01-02, `node scripts/docs-check.mjs --report`
printed 1 finding: a `forbidden` semver-literal match in `packages/oc-flight-deck/AGENTS.md`
where the maintainer note names the `@opencode/plugin` dev pin. The root README index
version cells carry no version literal, so they produce no findings.

The contract is the finding classes, not a count: `forbidden` semver literals in AGENTS.md
policy notes (the dev pin is a manifest fact), and any version, host-path or machine-variable
strings the configured `forbidden` patterns catch in `README.md` or `AGENTS.md` files.
See [docs-structure.md](docs-structure.md) for where the gate's files live.
