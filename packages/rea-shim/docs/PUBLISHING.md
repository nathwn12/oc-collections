# Publishing rea-shim (owner only)

`npx rea-shim@latest` ships the launcher only. It carries no upstream code and no install-time script. The official pinned `rea-agents` release is resolved by npx at run time; the shim downloads, verifies, persists and configures nothing.

Do not publish, tag or release from an automated session. Publication is an owner act.

## Release lane

`rea-shim` is released from the `nathwn12/oc-collections` monorepo. `scripts/derive-release.mjs` derives the next version from the conventional commits since the package's highest tag; tagging `<package>@<version>` at that commit triggers `.github/workflows/release.yml`, which publishes over OIDC with provenance. Plugin releases live on npm per package; the sole GitHub Release is the signed `oc-phone-link` APK built by `.github/workflows/android-apk.yml`. A `v<version>` tag does nothing.

`rea-shim` is one of the allowlisted packages in `scripts/release-target.mjs`, and the dispatch package list in `.github/workflows/release.yml` matches it. The trusted-publisher binding names `nathwn12/oc-collections` and that workflow. Self-hosted runners are not trusted publishers.

## Version checklist

`packages/rea-shim/package.json` is the only committed version home. The root index cell stays a static `-` and never carries a version literal (`node scripts/check-version-cell.mjs packages/rea-shim` fails when it does); the release lane writes the derived version into the manifest and `bun.lock` inside the release job and closes the `CHANGELOG.md` `[Unreleased]` heading there, so a merge PR commits no version bump. `prepublishOnly` runs the version-cell gate at publish time.

The upstream pin is data in `bin/rea-shim.js`: the exact `rea-agents` version and the child command. Moving it requires the same primary-source readback used for `7.0.0` (npm registry plus the `mcp.json` shipped by morluto/rea) in the commit that changes it. The weekly upstream-watch workflow (`.github/workflows/rea-upstream-watch.yml`) opens a pin-bump pull request when npm moves; it merges and publishes nothing, and there is no background updater.

`repository.url` names `https://github.com/nathwn12/oc-collections` with `directory: packages/rea-shim`; provenance requires it. The manifest has no install-time lifecycle hook. Its development scripts are `test` and `check`; `prepublishOnly` runs `node ../../scripts/check-version-cell.mjs .` only at publish time as a version guard, never during an npx install. The `files` list ships `bin/`, the two docs and the assets.

## Version reconciliation

The historical tag `rea-shim@0.2.4` carried a manifest declaring 0.2.3. The 0.3.0 release moved the manifest from that stale value under the 0.x breaking rule; the 0.4.0 cell was aligned when this was written. The committed manifest carries the last lane-written version and `bun.lock` matches it; the root index cell stays static `-` by design, and `check-version-cell` gates any literal drift before publish. The owner resolves the live registry tag pair before tagging.

## Release evidence

`npm test` is an offline contract suite: a stub npx on `PATH`, no download and no third-party process. `npm run check` syntax-checks the shipped source. The package test also guards the manifest: no runtime dependency, no install-time hook and an `engines` range.

These checks are not runtime proof. A controlled real-upstream initialize and tools/list exchange and the independent gate are recorded separately. Do not describe a contract-suite pass as a claim about an analysis target.

Before publishing, verify that the packed contents carry no Craft Anything installer, no vendor archive pin, no config writer and no bootstrap command. Publishing from any other tree may silently redeploy the former behaviour under the same package name.
