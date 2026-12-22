# Changelog

## [Unreleased]

- On 2026-12-22 a follow-up correction overrode the `oc-phone-link-latest` APK asset again in place at the same app 2.5.0 / versionCode 20500 and the same signing cert (SHA-256 `65d67f8269f91bd08b6649bbe7c951759f303e4cc4ee2f3701b1b291375a52e5`): the PIN Pair button was dead because its `LaunchedEffect` cleared pending state on entry and cancelled itself before the request left the phone, and discovery could count a PC as found on a beacon answer alone. Pending now clears after the call, the button shows Pairing while busy, and discovery only counts a PC when beacon `GET /health` reports OpenCode itself up. No plugin version moved and no beacon wire changed.

- On 2026-12-22 an emergency correction overrode the `oc-phone-link-latest` APK asset in place at the same app 2.5.0 / versionCode 20500 and the same signing cert (`25cce64238d15173d5995622c4ff05fd6f252046b1f903704fc242dcd6e06c6c`), so existing 2.5.0 installs update seamlessly with no re-pair and no new version was cut. The first 2.5.0 build had shipped with no launcher icon and a bare light theme because the in-repo rebuild never ported the `assets/icon.svg` branding; the correction restores an adaptive icon traced from that SVG, a dark `#0B0F14` window theme and a branded dark Compose UI (`#EEF3F6` text 17.2:1, `#4DD4E8` accent 10.9:1 on the ground), keeps the `OpenCode Link` label, and updates the `whitelist.json` 2.5.0 digest to SHA-256 `7cae397a7223fc0b753d3a15e30be9a7daa36ed450561517333bccd88032b289`. No beacon wire change.

- On 2026-12-22 the Android app source for `oc-phone-link` moved in-repo to `packages/oc-phone-link/android` (app 2.5.0, package `app.ocphonelink`) per the owner's ruling against a separate app repo, and the `oc-phone-link-latest` APK is now built and signed from here with a fresh key (cert SHA-256 `25cce64238d15173d5995622c4ff05fd6f252046b1f903704fc242dcd6e06c6c`) because the 2.4.0 signing key is lost; 2.4.0 users uninstall and re-pair once with the PIN while PC-side PIN and keys survive, with no beacon wire change and `packages/oc-phone-link/package.json` `files[]` unchanged so `android/` stays out of the npm tarball.

- On 2026-12-22 the comment-prune and dependency-refresh swarm stripped prose comments across all ten packages and the root `scripts/` (shebangs and `@ts-expect-error` directives kept; vendored third-party code untouched) and moved pins to current versions — `@opencode/plugin` `2.6.6`, `typescript` `^7.1.2`, `@opentui/core` / `@opentui/solid` `^0.9.19`, `@types/bun` `^1.5.0`, `@modelcontextprotocol/server` / `client` `^2.6.0` — with npm keywords refreshed per package. Held for host compatibility: `solid-js` stays `1.9.21`, `string-width` stays `7.2.0`, `@lydell/node-pty` stays `^1.1.0` (beta held), and the root `cross-spawn` / `tar` overrides stay put. No version moved and nothing is published by this change; the lockfile refresh and re-verification at the new versions are still pending.

- On 2026-11-29 the owner ruled `packages/oc-fix` no longer needed or relevant; the harness had already retired it under ADR 0041, and this change follows through in the monorepo. Deleted the package directory, its three `scripts/workspace-plan.mjs` entries, its `bun.lock` workspace block and package alias, its `$Omitted` entry in `scripts/check-index.ps1`, and the stale private-package sentence in `scripts/release-target.mjs`; recorded the removal in `docs/adr/0002-remove-oc-fix.yaml`. It was never in the release allowlist, the dispatch choice list, the index-registry scope table or the README table, so the repo still releases the same ten packages and no version moved. The dated rationale lives in that ADR; nothing is published by this change.

- Retired the memory era on the owner's ruling and deleted `packages/oc-memory` and `packages/oc-graphify`: both directories, their six `scripts/workspace-plan.mjs` entries, their `bun.lock` workspace blocks, the structural index check's `$Omitted` entry, the release-target test that read the graphify manifest, the front-door `README.md` install note, and the `docs/MIGRATIONS.md` naming decision that kept graphify private. Each package has a byte-identical copy archived outside this repository. `graymatter` replaces the memory surface. The repo releases the same seven packages, no version moved, and nothing is published by this commit.

- Reshaped the root `README.md` to the house product skeleton: HTML H1, one bold pitch, then `## Install`, `## Use it` carrying the package table, `## Requirements`, `## Development`, `## Status` and `## Links`. The table moved under `## Use it` with the same columns, the same eight rows and the same pins, and the house README contract reads CONFORMANT. Removed the `## What it does` section and the absolute browse URL in favour of a relative link. Deleted the four planning documents under `packages/oc-bifrost/docs/superpowers/` and repointed the one `VERIFIED-PLUGINS.md` sentence that cited a spec file there. No code changed and no version moved.

- Retired `packages/oc-stacked` on the owner's ruling and deleted it: the directory, its three `scripts/workspace-plan.mjs` entries, its two `bun.lock` workspace blocks, its `$Omitted` entry in `scripts/check-index.ps1`, and the two `docs/MIGRATIONS.md` passages that described it as a live copy. It was already absent from the release allowlist, the dispatch choice list, the index-registry scope table, the doc checker's map and the structural self-test, so the repo releases the same seven packages. `oc-graphify` stays in the tree and stays off npm; `docs/MIGRATIONS.md` now records that as a ruling rather than an open release line. No version moved and nothing is published by this commit.

- Imported three repositories into the workspace: `oc-stacked` (branch `master`, HEAD `67eeef4`), `oc-puppet` (`8eb1c2d`) and `oc-gladius` (`abba9b1`), the last two by `git subtree`, history included. Two were renamed on the way in: `puppet-mcp@7.0.2` -> `oc-puppet`, `gladius-mcp@0.7.1` -> `oc-gladius`; both old names stay on npm frozen rather than disappearing. Their npx launcher manifests moved from `npm/package.json` to the package root so each directory is a valid workspace, with `bin` and `files` pointing into `npm/` and no source file moved. `docs/MIGRATIONS.md` records the same facts.

- Kept private packages out of the release allowlist: `oc-stacked` is `private: true` and a private package inside `ALLOWED` aborts the whole plan at `resolvePackage`, so one plugin commit would have blocked every other release. Privacy is now expressed by omission from `ALLOWED` plus the flag; the allowlist guard moves to nine names.

- Added `packages/oc-graphify` at 0.1.0: an OpenCode plugin that injects the Graphify Atlas counts, path and freshness into every request (603 chars, once per request, through the `context`, `compaction` and `generate` hooks). No tools, no CLI calls, no rebuild, `node:` imports only. `private: true`, source-only, registered in the workspace plan, deliberately absent from the release allowlist and from the index table (`$Omitted` carries the reason).

- Gave the four new workspaces their plan and index cells: `oc-gladius`, `oc-puppet` and `oc-stacked` entries in `scripts/workspace-plan.mjs` (so `workspace-run.mjs check` no longer dies at `checkPlan`), `oc-gladius` and `oc-puppet` in the index table and the registry scope table, and `oc-stacked` plus `oc-graphify` in `$Omitted`. `check-index.ps1 --structural` is green at rows=10 packages=10 omitted=2 failed=0.

- Repinned the two install examples left stale by the version realign: `packages/oc-talk/README.md` now shows `oc-talk@0.2.2` (was `0.1.8`) and `packages/oc-plugin-view/README.md` shows `oc-flight-deck@0.21.3` (was `0.21.1`), each checked against the registry first (`npm view oc-talk version` -> `0.2.2`, `npm view oc-flight-deck version` -> `0.21.3`). No manifest, lockfile, source or index cell changed, so nothing is released by this commit.

- Moved the committed version cells onto the published releases, the human move `AGENTS.md` reserves after the runner-only bump: `janua` 0.3.1 -> 0.5.1, `oc-bifrost` 1.6.13 -> 1.7.1, `oc-flight-deck` 0.21.1 -> 0.21.3, `oc-harness-setup` 1.0.0 -> 1.0.2, `oc-plugin-view` 0.1.0 -> 0.2.0, `oc-talk` 0.1.8 -> 0.2.2, and `rea-shim` 0.2.2 -> 0.2.3, in `README.md`, each package manifest and `package-lock.json`. Every target is backed twice: it is the highest `<package>@<version>` tag reachable from `origin` and the registry's `latest` (`npm view <pkg> version`); no tag and registry pair disagreed. No source, dependency or peer range changed, so nothing is released by this commit and no tag is created.

- Corrected the platform claim in the index: `README.md` said every package targets Windows and none claims support elsewhere, while `packages/oc-bifrost/README.md` and `packages/oc-flight-deck/README.md` say any platform the host runs on, `packages/janua/README.md` says the CLI runs on Windows, Linux and macOS, and `packages/oc-talk/README.md` and `packages/oc-plugin-view/README.md` name no platform at all. The Requirements section now names the two Windows-only packages (`rea-shim` and `oc-harness-setup`) and claims nothing the package READMEs do not state. No version moved, and no package was published for this change.

- Corrected the public release story to the lane that actually runs: `AGENTS.md`, `packages/oc-bifrost/AGENTS.md`, `packages/oc-flight-deck/AGENTS.md`, `packages/oc-harness-setup/CONTRIBUTING.md` and `packages/rea-shim/docs/PUBLISHING.md` described a tag-push trigger (`**@*`) that `.github/workflows/release.yml` no longer has; they now state the merge-driven derivation (`scripts/derive-release.mjs`), the gate, the OIDC publish and the tag the run creates. The same text stops claiming six releasable packages and, in the package files, four or three: `scripts/release-target.mjs` allows seven, and `oc-plugin-view` is now named in each list. No version moved, and no package was published for this change.

- Moved the `@opencode/plugin` development pins in `oc-bifrost`, `oc-flight-deck`, `oc-plugin-view` and `oc-talk` to `2.2.6`, the current published release (verified with `npm view @opencode/plugin version` -> `2.2.6` before the bump). Every runtime and peer range is unchanged: `oc-flight-deck`, `oc-plugin-view` and `oc-talk` keep `^2.2.5` as their runtime dependency, which already resolves `2.2.6`, and `oc-bifrost` keeps its `>=2.1.1 <3` peer, so no published manifest and no `dist/` byte changes. The `@opentui` development pins follow the renderer `2.2.6` declares as its own floor (`>=0.8.1`): `oc-flight-deck` moves to `^0.8.3` and `oc-plugin-view` to the exact `0.8.3`, with both peer ranges left at `>=0.8.0`. No source change was needed: the `dist/promise` and `dist/tui` declarations these plugins import are byte-identical between `2.2.5` and `2.2.6` (`@opencode/plugin` declares exactly the same identifiers in both), and every package passes `npm run check`, `npm run build` and `npm run pack:check` against `2.2.6`.

- Added `packages/janua` at 0.1.0: a stdio MCP server that keeps interactive PTYs alive and exposes `pty_spawn`, `pty_write`, `pty_read`, `pty_kill`, and `pty_list`. Node-native via `@lydell/node-pty` (prebuilt binaries, no toolchain). Registered in the release allowlist, the dispatch choice list, the workspace plan, the index table, and the registry scope table.
- Renamed `oc-session-driver` to `oc-talk` (directory, manifest name, index row, workspace plan, index guards, lockfile). The package is no longer private: it is released at 0.1.0 from this repo.
- Removed the frozen in-repo MCP copies and the dead private package: `packages/gladius-mcp`, `packages/puppet-mcp`, `packages/oc-unified`, `crates/gladius`, and `crates/puppet`. The root workspace plan, lockfile, Cargo workspace, and index table no longer reference them; no retained package file was changed by this removal.
- Removed `packages/rea-shim`: the package now lives in its own `rea-shim` repository at 0.2.2. The root workspace plan, lockfile, release allowlist, dispatch choice list, index table, registry scope table, doc checker, and index self-test no longer reference it; the repo releases three packages. Historical migration and release records are unchanged.
- `rea-shim` left this repo with its own instructions: the `--bootstrap` work (upstream Ghidra policy, JDK minimum from the installed Ghidra, hardened extraction and version gates, offline contract suite) shipped from its own repository, where the package now lives at 0.2.2. Its changelog travels with it; this repo no longer carries a copy.
- Restored `packages/rea-shim` at 0.2.2 from `nathwn12/rea-shim` (`main` at `82a0a52`), reversing the removal above the same day. The workspace plan, lockfile, release allowlist and its test, dispatch choice list, index-registry scope table, doc checker (scope and front-door map), structural index self-test, README install text and index row, and the package's own repository metadata, CHANGELOG 0.2.2 entry and publishing doc all describe this monorepo again. The `--bootstrap` work, the contract suite including `test/package.test.js`, and the 0.2.1 fixes travel with the package; the repo releases four packages again. See [packages/rea-shim/CHANGELOG.md](packages/rea-shim/CHANGELOG.md).

## [0.2.6] - 2026-10-22

- Converted the repo to an npm-workspaces monorepo: a private root `package.json` with fan-out `check`/`build`/`test` scripts, a root lockfile, and a workspace-wide check in `.github/workflows/check.yml`.
- Moved `@nathwn12/oc-bifrost@1.6.9` into `packages/oc-bifrost` (source branch `docs/1.6.9`, HEAD `9723533`); see [MIGRATIONS.md](docs/MIGRATIONS.md).
- Rewrote the README to the monorepo truth: one index table with the in-repo package marked, the install line, and the publish rule.
- Adapted the check vocabulary guard's scope and the no-implementation-files assertion for the imported package tree; see [MIGRATIONS.md](docs/MIGRATIONS.md).
- `scripts/check-index.ps1` now fails when it recognises no index rows; `scripts/check-index.selftest.ps1` proves both the failing and passing directions.
- Root `npm run pack:check` runs the workspace check (which rebuilds `dist/`) before packing, so the sanctioned pack path cannot ship a dist-less tarball.
- Moved `oc-flight-deck@0.20.1`, `oc-harness-setup@0.4.3`, `oc-unified@0.5.0`, and `rea-shim@0.1.1` into `packages/` (versions unchanged); archived `oc-todo@0.5.1` at `archive/oc-todo/`.
- Generalised the root fan-out (`scripts/workspace-run.mjs`) and the pack guard (`scripts/pack-check.mjs`); `npm run pack:check` now checks, builds, and verifies every workspace tarball.
- Narrowed the vocabulary guard to the index's own files and allowed package/archive sources in the implementation-file assertion; see [MIGRATIONS.md](docs/MIGRATIONS.md).
- `scripts/pack-check.mjs` now fails closed on zero workspaces or a workspace missing from the shared plan (`scripts/workspace-plan.mjs`, also used by `workspace-run.mjs`).
- `.github/workflows/check.yml` now runs `npm run pack:check` after the workspace check, so tarball verification runs in CI.
- Corrected `docs/MIGRATIONS.md`: oc-flight-deck's `dist/` is tracked by policy but is not yet committed.
- Imported `gladius@0.4.2` and `puppet@4.5.3` from their release tags: Rust crates under `crates/`, npx launchers under `packages/gladius-mcp` and `packages/puppet-mcp`, plus the root Cargo workspace.
- Added `scripts/check-launcher.mjs` (offline bin/manifest validation) and wired both launchers into the workspace plan; `pack:check` now covers seven packages.
- Engine binaries still come from the original repos' release assets; the launchers' manifests, install guards, and `os`/`cpu` gap are unchanged.
- Vocabulary guard now excludes `crates/` as well (imported Rust sources and docs use the guarded words as ordinary English).
- Added `.github/workflows/release.yml`: tag-driven per-package releases for the four releasable packages, with a dry-run dispatch (default), OIDC trusted publishing, and a registry guard; `gladius-mcp`/`puppet-mcp` are deferred, and `oc-unified`/`oc-todo` are excluded per the owner's deprecated/private ruling.
- Added `scripts/release-target.mjs` and its parser/guard tests; CI now runs the parser test.

- Bumped the four releasable packages for the monorepo release (bifrost 1.6.10, flight-deck 0.20.2, harness 0.4.4, rea-shim 0.1.2) and removed every git/local-clone install route; npm is the only install route.
- Split the index check into `--structural` (offline, PR) and `--registry` (post-publish); unpinned every consumer install command and moved registry verification into the release workflow after publish.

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
