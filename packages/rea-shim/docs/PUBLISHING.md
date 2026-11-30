# Publishing rea-shim (owner only)

`npx rea-shim@latest` ships the launcher only. It carries no upstream code and no install-time script. The official pinned `rea-agents` release is resolved by npx at run time; the shim downloads, verifies, persists and configures nothing.

Do not publish, tag or release from an automated session. Publication is an owner act.

## Release lane

`rea-shim` is released from the `nathwn12/oc-collections` monorepo. A merge to `main` runs `scripts/derive-release.mjs`, which derives the next version from the conventional commits since the package's highest tag. The release workflow gates, publishes over OIDC with provenance and creates the tag at the pushed commit. A `v<version>` tag does nothing; the workflow does not trigger on tags.

`rea-shim` is one of the allowlisted packages in `scripts/release-target.mjs`, and the dispatch choice list in `.github/workflows/release.yml` matches it. The trusted-publisher binding names `nathwn12/oc-collections` and that workflow. Self-hosted runners are not trusted publishers.

## Version checklist

A release requires `packages/rea-shim/package.json` and a `CHANGELOG.md` entry on the same commit. Do not hand-edit the root index version cell: the runner writes the derived version into the manifest, the index cell and the lockfile in the release job, then restores every tracked file (`docs/RELEASE.md`). A manifest bump without the matching cell fails the structural index check, and the runner supplies both.

The upstream pin is data in `bin/rea-shim.js`: the exact `rea-agents` version and the child command. Moving it requires the same primary-source readback used for `7.0.0` (npm registry plus the `mcp.json` shipped by morluto/rea) in the commit that changes it. There is no scheduled bump and no background updater.

`repository.url` names `https://github.com/nathwn12/oc-collections` with `directory: packages/rea-shim`; provenance requires it. The manifest has no install-time lifecycle hook. Its development scripts are `test` and `check`; `prepublishOnly` runs `node ../../scripts/check-version-cell.mjs .` only at publish time as a version guard, never during an npx install. The `files` list ships `bin/`, the two docs and the assets.

## Version reconciliation

The historical tag `rea-shim@0.2.4` carried a manifest declaring 0.2.3. The 0.3.0 release moved the manifest from that stale value under the 0.x breaking rule; the 0.4.0 cell was aligned when this was written. 2026-11-29: npm reports 0.4.1 (`npm view rea-shim version`) and the runner writes the derived cell only inside the release job before restoring the tree, so the committed cell is a source-manifest value, not a live registry claim. The owner resolves the live registry tag pair before tagging.

## Release evidence

`npm test` is an offline contract suite: a stub npx on `PATH`, no download and no third-party process. `npm run check` syntax-checks the shipped source. The package test also guards the manifest: no runtime dependency, no install-time hook and an `engines` range.

These checks are not runtime proof. A controlled real-upstream initialize and tools/list exchange and the independent gate are recorded separately. Do not describe a contract-suite pass as a claim about an analysis target.

Before publishing, verify that the packed contents carry no Craft Anything installer, no vendor archive pin, no config writer and no bootstrap command. Publishing from any other tree may silently redeploy the former behaviour under the same package name.
