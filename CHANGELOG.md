# Changelog

## [Unreleased]

- 2026-12-31 `rea-shim` manifest synced to published 0.6.0 (no code change, no new release).
- 2026-12-31 `scripts/derive-release.mjs`: when a package manifest version is ahead of its highest tag, derivation now bases on the manifest version and counts only commits after the commit that introduced it, instead of recounting the tagged range and deriving an already-published version. No tag or publish in this change.
- 2026-12-31 `oc-discord-rpc` now subscribes to the V2 execution lifecycle (`session.execution.started` sets busy; `succeeded`/`failed`/`interrupted` clear busy and retrying) alongside the legacy `session.status`/`session.idle` subscription, without moving the current-session card or letting background execution events become current. `@nathwn12/oc-bifrost` refusal wording only: `config`/`auth`/`provider` now state that V2 destinations exist with different semantics and no one-to-one map for the generic V1 hooks, and `command.execute.before` now states that command transforms register owned commands only (`CommandEditor.add`) and cannot intercept other commands. No version bump, tag, or publish in this change; expected next releases are patch bumps for both packages.
- 2026-12-26 `oc-phone-link` app 2.7.0 is pinned to APK SHA-256 `69d834a647644df8fd1209fffd57ca4e5b6b6bf6219ffef5a226fe29e2afa883` (md5 `b35217cda3e92ebd839da5603e944fcc`) in `whitelist.json` and in the guide's sideload step; the pairing screen now renders the PC beacon's short fingerprint next to the 6-digit pair-code field, guarded on `Fingerprint.isValid`, and asks the user to compare it with the short code in the Pairing section of the PC panel before entering the code (`CodeScreenFingerprintTest` guards the label, the single render and the validity guard). The Windows tray is respawned and tracked per beacon: an exited or failed tray child clears its handle, logs `tray exited`/`tray spawn failed` without the pair code or owner token, and a late teardown from an earlier `setup()` no longer kills the reloaded beacon's tray or its shared keep-alive `HttpAgent` (`beacon.test.mjs` covers both). The `android-apk` workflow resolves the release to attach to (the `release_tag` input, else the versioned release when it exists, else the package name), waits up to 2 minutes with a first-attempt warning, and reports the resolved release in the run summary. No wire change.
- 2026-12-26 `oc-phone-link` docs: refresh for release across the package README, guide, example, both changelogs and `android/README.md`. Dropped the always-paired marketing wording and the separate-track package naming; `android/README.md` now states app 2.7.0 / versionCode 2100000000 and the APK file names match what is on disk. Tray documented as a silent Windows x64 GUI binary the plugin spawns at beacon start and stops on dispose, never installed (no installer/MSI/service/autostart/registry/admin; `OC_PHONE_LINK_TRAY=0` opts out; no tray on Linux or macOS), with `cli.mjs` and `tray/oc-phone-link-tray.exe` stated to ship in `files[]`. Guide gains forget/disconnect, port-block, firewall, cert-changed and rollback sections plus the LAN threat model; the APK is described as a locally built, locally signed sideload whose digest must be checked against `whitelist.json`, with any other download unverified. No code, wire or version change.
- 2026-12-26 `oc-phone-link`: pair-code protocol (server plugin, state v6) replaces the pairing PIN with a single-use 6-digit pair code shown in the loopback panel, a bundled native Windows tray app (`OC_PHONE_LINK_TRAY=0` opts out) and the `status`/`code`/`reset` CLI; `POST /pair` mints a device key and rotates the code, and `/pairing`, `/rotate`, `/revoke`, `/reset` control pause, rotation and revocation; v5 state migrates keeping paired devices.
- 2026-12-26 `oc-phone-link`: fixed paired home black page (the WebView was destroyed one frame after creation; the dispose effect is now keyed `DisposableEffect(Unit)`), added a dedicated cert-changed overlay for a TLS cert mismatch and a Loading overlay until `onPageFinished`; the beacon now ignores and filters `169.254.x.x` link-local cert SANs; `whitelist.json` 2.5.0 digest updated to `783b386c381f323856d7b977315d7f9cf71ac777a07b4bb190890c9f0398bd14` (md5 `91891ddfc4eab5a4923ccf9309038194`). No version/wire change.
- Comment/doc purge: stripped prose comments (workflows, scripts, Kotlin, phone-link JS; directives, licence and security warnings kept), deleted stale `docs/superpowers/` plans, trimmed root `README.md`/`CHANGELOG.md`, and made the `github-release` job upsert one fixed-tag GitHub Release per package (latest commit/date body) instead of a new release per version tag. npm version tags unchanged.
- 2026-12-22 `oc-phone-link`: paired home loads OpenCode's own web UI in a WebView via the beacon proxy (fingerprint TLS, device-key cookie); APK overridden in place at app 2.5.0/versionCode 20500, cert `84da9b96b66a37684f65af479cb8bd85c82aeea11cec83b8a9b0d5c9bd6b2758`, then hardened (sticky errors, insets, teardown, permission bridge) and overridden again (`0b70aa89e8207a5304404bc198e102295c651c3e8fc9e29b54f18dadbe1b4852`). No protocol/plugin change.
- 2026-12-22 `oc-phone-link`: paired home restructured to the official OpenCode Android skeleton (drawer, docked composer, adaptive widths) with live beacon polling (drawer 5s, thread 2.5s); APK overridden in place at app 2.5.0/versionCode 20500, cert `ef612c07a525034377b2d60461fdcc27c02b5b7c188b76deebaf583f327d6214`. Pairing/protocol/PIN unchanged.
- 2026-12-22 `oc-phone-link`: fixed beacon pairing hang (plugin 2.6.1, app 2.5.0 unchanged; APK `83659f8f2fd35463cf01bab086e473bee09fc1c5e696665553164b10d4073c1b`): Bun `close` at body end no longer abandons `POST /auth`, `readBody` drains by async iteration with a hard settle timeout; added manual `reset|status` CLI. Verified under Bun (first-PIN 200, wrong PIN 401, correct PIN 200 + key).
- 2026-12-22 `oc-phone-link`: fixed dead PIN Pair button (pending cleared on entry cancelled its own effect) and discovery counting a beacon-only answer as found; APK overridden in place at app 2.5.0/versionCode 20500, cert `65d67f8269f91bd08b6649bbe7c951759f303e4cc4ee2f3701b1b291375a52e5`. No version/wire change.
- 2026-12-22 `oc-phone-link`: emergency APK override at app 2.5.0/versionCode 20500, cert `25cce64238d15173d5995622c4ff05fd6f252046b1f903704fc242dcd6e06c6c` (no re-pair, no new version): restored adaptive icon from `assets/icon.svg`, dark `#0B0F14` theme/branded UI, `whitelist.json` digest `7cae397a7223fc0b753d3a15e30be9a7daa36ed450561517333bccd88032b289`. No beacon change.
- 2026-12-22 `oc-phone-link`: Android app source moved in-repo to `packages/oc-phone-link/android` (app 2.5.0, `app.ocphonelink`); APK now built/signed here with a fresh key (cert `25cce64238d15173d5995622c4ff05fd6f252046b1f903704fc242dcd6e06c6c`, 2.4.0 key lost; 2.4.0 users uninstall/re-pair once). `android/` stays out of the npm tarball.
- 2026-12-22 comment-prune/dependency-refresh: stripped prose comments (shebangs/`@ts-expect-error` kept, vendored untouched); pins `@opencode/plugin` `2.6.6`, `typescript` `^7.1.2`, `@opentui/*` `^0.9.19`, `@types/bun` `^1.5.0`, `@modelcontextprotocol/*` `^2.6.0`. Held: `solid-js` `1.9.21`, `string-width` `7.2.0`, `@lydell/node-pty` `^1.1.0`. No version moved.
- 2026-11-29 retired `packages/oc-fix` (owner ruling; ADR `docs/adr/0002-remove-oc-fix.yaml`): directory, workspace-plan entries, lockfile block, `$Omitted` entry and stale sentence deleted. Never in the release allowlist; ten packages still release.
- Retired `packages/oc-memory` and `packages/oc-graphify` (owner ruling; copies archived outside the repo; `graymatter` replaces the surface): directories, plan entries, lockfile blocks, `$Omitted` entry, graphify test, README note and MIGRATIONS naming decision deleted.
- Reshaped root `README.md` to the house skeleton (Install, Use it with the package table, Requirements, Development, Status, Links); deleted the four `packages/oc-bifrost/docs/superpowers/` planning docs. No code/version change.
- Retired `packages/oc-stacked` (owner ruling): directory, plan entries, lockfile blocks, `$Omitted` entry and MIGRATIONS passages deleted; already absent from the release allowlist and index checks.
- Imported `oc-stacked` (`67eeef4`), `oc-puppet` (`8eb1c2d`→renamed from `puppet-mcp@7.0.2`), `oc-gladius` (`abba9b1`→renamed from `gladius-mcp@0.7.1`) by subtree; launcher manifests moved to package roots. See `docs/MIGRATIONS.md`.
- Private packages stay out of the release allowlist (a private entry aborts `resolvePackage`): privacy by omission from `ALLOWED` plus `private: true`.
- Added `packages/oc-graphify` 0.1.0 (later retired above): private source-only plugin injecting Graphify Atlas counts/path/freshness per request via `context`/`compaction`/`generate`.
- Wired `oc-gladius`/`oc-puppet`/`oc-stacked` into `workspace-plan.mjs`, index and registry tables; `check-index.ps1 --structural` green (rows=10 packages=10 omitted=2).
- Repinned stale install examples against the registry: `oc-talk@0.2.2`, `oc-flight-deck@0.21.3` in package READMEs. No manifest/lockfile/source change.
- Moved committed version cells onto published releases (`janua` 0.5.1, `oc-bifrost` 1.7.1, `oc-flight-deck` 0.21.3, `oc-harness-setup` 1.0.2, `oc-plugin-view` 0.2.0, `oc-talk` 0.2.2, `rea-shim` 0.2.3), each backed by highest tag + registry `latest`.
- Corrected the index platform claim: Requirements now names `rea-shim`/`oc-harness-setup` Windows-only and claims nothing the package READMEs do not state.
- Corrected the release story in `AGENTS.md`/package docs to the running lane (merge-driven `derive-release.mjs`, CI gate, OIDC publish, created tag); `release-target.mjs` allows seven packages.
- Moved `@opencode/plugin` dev pins (`oc-bifrost`, `oc-flight-deck`, `oc-plugin-view`, `oc-talk`) to `2.2.6` and `@opentui` dev pins to `^0.8.3`/`0.8.3`; runtime/peer ranges unchanged, no `dist/` bytes changed.
- Added `packages/janua` 0.1.0: stdio MCP server for persistent PTYs (`pty_spawn`/`write`/`read`/`kill`/`list`) via `@lydell/node-pty`; in allowlist, dispatch list, plan and index.
- Renamed `oc-session-driver` to `oc-talk`; package no longer private, released at 0.1.0.
- Removed frozen MCP copies (`gladius-mcp`, `puppet-mcp`, `oc-unified`) and Rust crates (`crates/gladius`, `crates/puppet`) from plan, lockfile, Cargo workspace and index.
- Removed then restored `rea-shim` 0.2.2 the same day (own repo ↔ monorepo): `--bootstrap` work and contract suite travel with it; see [packages/rea-shim/CHANGELOG.md](packages/rea-shim/CHANGELOG.md).

## [0.2.6] - 2026-10-22

- Converted to an npm-workspaces monorepo: private root `package.json`, fan-out `check`/`build`/`test`, root lockfile; README rewritten as the monorepo index (see [MIGRATIONS.md](docs/MIGRATIONS.md)).
- Moved `@nathwn12/oc-bifrost@1.6.9`, `oc-flight-deck@0.20.1`, `oc-harness-setup@0.4.3`, `oc-unified@0.5.0`, `rea-shim@0.1.1` into `packages/`; archived `oc-todo@0.5.1`; imported `gladius@0.4.2`/`puppet@4.5.3` crates and launchers from release tags.
- Guards: vocabulary scope narrowed (excludes `crates/`), `check-index.ps1` fails on zero rows (selftest proves both directions), split `--structural`/`--registry`; `pack-check.mjs` fails closed on zero/missing workspaces; `workspace-run.mjs` generalised.
- `npm run pack:check` runs workspace check (rebuilds `dist/`) before packing; CI runs it after the workspace check.
- Added `scripts/check-launcher.mjs` (offline launcher validation; engine binaries still from original repos' release assets) and `scripts/release-target.mjs` with parser/guard tests.
- Added `.github/workflows/release.yml`: tag-driven per-package OIDC releases with dry-run dispatch and registry guard (npm-only install route; `gladius-mcp`/`puppet-mcp` deferred, `oc-unified`/`oc-todo` excluded).
- Bumped releasable packages for the monorepo release (bifrost 1.6.10, flight-deck 0.20.2, harness 0.4.4, rea-shim 0.1.2); unpinned consumer install commands.

## [0.2.5] - 2026-10-21

- Re-pinned oc-bifrost to 1.6.9.
- Replaced the prose check count with the script's captured output block.
- No other pin changes.

## [0.2.4] - 2026-10-21

- Fix the oc-todo row so its EOL is a clickable link; no pin changes.

## [0.2.3] - 2026-10-21

- Re-pinned the index table to the live releases: oc-todo 0.5.1 (deprecated), oc-bifrost 1.6.8, oc-flight-deck 0.20.1, oc-harness-setup 0.4.3.
- Marked oc-todo end-of-life; see its [EOL.md](https://github.com/nathwn12/oc-todo/blob/main/EOL.md).

## Index

- This repo is an index of the nathwn12 oc-* plugin family; the plugin table in `README.md` is the source of truth. Install the listed plugins, not this repo.
- The bundled plugin implementation, its suite, its config schema and example, and the old install routes are removed from the tracked tree.
- Earlier entries describing the removed implementation are omitted from this file.
