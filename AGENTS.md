# oc-collections

## Landmines / do-not-touch

- The root is private and never installed: never add an install-time lifecycle script (`install`, `postinstall`, `preinstall`, `prepare`, `prepack`) to the root manifest. No check enforces this, and the index must not execute on install.
- Updating from npm: delete the npm lockfile and `node_modules` before installing with bun; a second lockfile is a source of truth no check reads.

  ```sh
  rm -f package-lock.json && rm -rf node_modules
  bun install
  ```

## Scope & routing

- Read the package's own guidance before changing its manifest: `packages/<name>/AGENTS.md` where present; `packages/oc-harness-setup/AGENTS.md` is the shipped starter contract, so its maintainer guidance is `packages/oc-harness-setup/CONTRIBUTING.md`. Otherwise start from the package README, changelog and guide.
- Tests that touch user-scoped state run in one batched isolated environment: `bun run test:isolated` (or `node scripts/test-isolated.mjs --serial --package <name>`); prove the harness with `bun run test:isolated:selftest`.

## Reporting

- Never paste check output the script did not print. There is no captured output block in `README.md`; run the script and quote its real output.

## Releases

- Every npm release must carry an npm-version README with an exact npm version badge and the official install command; the published README is part of the release contract.
