# Changelog

## [Unreleased]

### Added

- Mode words: `pin` and `bare` are exact, case-sensitive tokens accepted anywhere in argv and stripped before the child. `pin` (alias `@pin`) is a soft lock: it pauses the update checker and runs the exact pinned `rea-agents@7.2.0` already installed in the local npx cache — a cached different version misses against the pin. `bare` is the explicit default: resolve the pinned spec with npx at launch, unchanged from before. Repeats are idempotent (`pin pin`); `pin` with `bare` is a hard error: exit 1, stderr `rea-shim: conflicting mode tokens: pin and bare`. Bare mode logs `rea-shim: bare: rea-agents@7.2.0 (registry checked at launch)`; the cold pinned path logs `rea-shim: pinned: rea-agents@7.2.0 (installed on first use; update check skipped)`. Prefix and suffix forms (`--pin`, `@PIN`, `x@pin`, `pinner`) stay unknown arguments. Usage text documents `pin`, `bare` and `@pin`.
- Pinned mode makes no network request on a warm hit: it scans `REA_SHIM_NPX_CACHE` (delimiter-separated roots; test seam), then `%LOCALAPPDATA%\npm-cache`, then `%USERPROFILE%/.npm`, then the `npm config get cache` root for an installed `rea-agents` whose version is exactly the `7.2.0` pin (name and a real `bin` file required), and runs `node <local bin> mcp` directly. Stderr: `rea-shim: pinned: rea-agents@<version> (update check skipped)`. With the pin not installed it retries the npx path once with `npm_config_offline=true`, logging `rea-shim: pinned: no cached rea-agents; retrying once with npm_config_offline=true (no download)`. The mode words never reach the child; `--help`/`-h`/`--version`/`--doctor` ignore them, and `--doctor` gained read-only `cached:` and `mode:` lines.
- Ported from the shimmering tree's unpublished `rea-shim` 0.6.1 work: its `@latest` resolution and highest-version-wins selection are narrowed here to the exact `rea-agents@7.2.0` pin, so the upstream-watch pin literals and the reviewed-pin provenance are unchanged. No speed claim is made against the live registry; the warm-path saving (no npx/cmd/npm spawn) is structural and stub-tested offline.

### Changed

- Pruned prose comments in test fixtures (9 across three fixture files); keywords refreshed (`stdio` dropped, `cli` added; 12 kept). The launcher remains zero-dependency and the default bare path still resolves `rea-agents@7.2.0` with npx.

### Fixed

- `resolvePinned` passes its environment to the npm cache-root probe, so an injected env is honored; the guide records the 7.1.0 handshake as historical and notes the pin moved to 7.2.0 without claiming a 7.2.0 runtime handshake.

## [0.5.7] - 2026-12-17

### Changed

- Corrected local vs global install instructions. No runtime change.

## [0.5.6] - 2026-12-16

### Changed

- Version alignment: manifest and lockfile synced to `0.5.6` (above published `0.5.5`); guide examples re-pinned from `rea-shim@0.5.3` to `rea-shim@0.5.6`. No runtime change: the upstream pin remains `rea-agents@7.1.0` (npm latest, verified at release time).

## [0.5.3] - 2026-12-11

### Changed

- Upstream pin: `rea-agents@7.0.0` to `rea-agents@7.1.0` (npm latest, verified 2026-12-11). Real stdio handshake through the shim: `serverInfo {"name":"rea","version":"7.1.0"}`, protocol `2025-06-18`, 285 tools, exit 0. Node range unchanged and identical to upstream 7.1.0.
- Keywords: added `model-context-protocol`, `decompiler`, `binary-analysis`. No `mcpName` is declared: upstream's own registration is `io.github.morluto/rea`, and no verified registration exists for this package.
- Docs: README and guide examples pin `rea-shim@0.5.3` instead of `@latest`. Guide adds a why-shim vs direct `npx rea-agents mcp` table, copy-paste configs for Claude Code, Claude Desktop, Cursor and VS Code, and a worked static-JavaScript first-investigation prompt.
- Added `.github/workflows/rea-upstream-watch.yml`: weekly and on-demand check that opens a pin-bump PR only when npm `rea-agents` is newer than the `PIN` in `bin/rea-shim.js`. It merges and publishes nothing.

### Notes

- Root cause of the 0.5.x gap in this file: the release lane derives each version from the highest `rea-shim@<version>` tag, writes the derived version into the manifest, root index cell and lockfile, and closes `[Unreleased]` only inside the release job, then restores the tree. Main therefore kept manifest `0.4.2` and the restore text under `[Unreleased]` while tags and npm advanced to `0.5.2`. Sections `0.5.0` to `0.5.2` below reconstruct that record from tag history. This change sets the manifest to `0.5.3`; the root index cell is written by the release lane and must move with it.

## [0.5.2] - 2026-12-05

### Changed

- Documentation only: npm-facing README refresh (#211). No runtime change.
- npm metadata alignment: README wording and keywords refreshed (cosmetic).

## [0.5.1] - 2026-12-05

### Changed

- OpenCode v2 conventions alignment (#210): removed the launcher `module.exports` line and the `opencode-plugin` keyword. No behaviour change.

## [0.5.0] - 2026-11-30

### Changed

- Restored launcher: `rea-shim` returns to its original purpose, a thin builtins-only launcher for morluto/rea. It resolves the official pinned `rea-agents@7.0.0` with npx at run time and serves it over stdio (`cmd.exe /d /c npx -y rea-agents@7.0.0 mcp` on Windows, `npx -y rea-agents@7.0.0 mcp` elsewhere). stdout carries only the child's JSON-RPC frames, diagnostics go to stderr and the child's exit status is forwarded. `--doctor` is read-only. The legacy `--mcp` flag stays an alias.
- Removed from active behavior: the Craft Anything archive pin and SHA-256, download, cache, marker, first-run config writer, window launch and CLI launch. No Ghidra/JDK discovery, bootstrap or environment injection remains: upstream 7.0.0 answers initialize and tools/list and lists 274 tools with `GHIDRA_INSTALL_DIR` and `JAVA_HOME` scrubbed, so that plumbing is not needed for the stdio entry.
- Pin provenance: npm registry `rea-agents@7.0.0` and the `mcp.json` shipped by morluto/rea (`npx -y rea-agents@7.0.0 mcp`); upstream still accepts the historical `--mcp` flag. A controlled real handshake returned `serverInfo {"name":"rea","version":"7.0.0"}` and exit 0. No speed claim is made and leanrea stays a separate workflow skill.

## [0.4.2] - 2026-11-30

### Changed

- Documentation only: the README now leads with the official `opencode mcp add` command, keeps the raw `mcp.servers` block as an alternative, and states the Windows and macOS/Linux config paths once each. No runtime behaviour changed.
- The Windows-only install fence is gone: the README says in one line that the package is Windows 10 or 11 x64, and the install command is shell-neutral.

## [0.4.0] - 2026-11-24

### Added

- `--mcp` starts a standard-input/output JSON-RPC server for an MCP client such as OpenCode. It reuses the pinned install, hash gate and config rule, then runs the bundled command line with stderr reserved for progress and errors. The no-argument install-and-launch route is unchanged.

## [0.3.0] - 2026-11-24

### Changed

- Breaking: `npx -y rea-shim@latest` now installs and launches the official Craft Anything portable build for Windows x64. It no longer serves a server over stdio, and it no longer installs or resolves the former upstream toolchain. Clients that depended on that transport must be retired.
- The one command verifies the pinned v0.6.1 archive with native SHA-256 before extraction, installs under the user profile without elevation, and starts the app. A rerun reuses the verified install and downloads nothing.
- The first run writes one setting, `auto_mode = false`, only when no config exists. Existing settings are left byte-identical. Every launch points the app at the same supported config directory through its native environment key.
- Unsupported hosts exit with an explicit message instead of guessing a payload or a hash.

### Removed

- The bootstrap command, the toolchain discovery and the server handshake. No second flag, path, environment setup, client block or agent configuration is needed. No background updater, service or `PATH` edit.

### Added

- Offline contract coverage for the pinned architecture map, the hash gate before extraction, corrupt-payload recovery, zero-fetch reuse, one-key first-run config, byte-identical existing settings and the explicit host refusal.

### Notes

- The published tag `rea-shim@0.2.4` carried a manifest declaring 0.2.3. The new version follows the highest tag, not the stale manifest; the owner reconciles the registry pair before tagging.
- The offline suite is not runtime proof. First-run window reachability, reuse and corrupt recovery require a separate isolated native run.

## [0.2.2] - 2026-10-29

### Added

- `test/package.test.js`: a manifest guard that keeps the launcher dependency-free. It asserts that no runtime dependency is declared, that no dependency field names `@opencode/*`, and that `engines.node` is a non-empty range, so "builtins only" is a checked property instead of a claim.

### Changed

- The package lives in the `nathwn12/oc-collections` monorepo at `packages/rea-shim`; `repository` names that monorepo with `directory: "packages/rea-shim"`, the guide and README links point there, and `docs/PUBLISHING.md` describes that repo's `rea-shim@<version>` release tag. No runtime change.
- Compatibility re-check; no runtime change. Upstream `rea-agents` 6.8.0 still declares `^22.23.4 || ^24.22.1 || >=26.12.1`, so `engines` is unchanged and the package still carries no dependency of any kind.
- `--print-config` is documented against the OpenCode 2.2 line, verified through 2.2.2, instead of one 2.2.0 binary. 2.2.1's only breaking scope is direct `@opencode/ai` imports, which this package does not use, and 2.2.2's `mcp add` writes the same `mcp.servers` block, so the printed block and its assertion are unchanged.
- The README requirement no longer carries a verification date that goes stale; it names the upstream release whose `engines` field is the thing to re-check.
- `docs/PUBLISHING.md` no longer names sibling packages released from their own repositories, and its "no monthly bump workflow" note no longer leans on a workflow outside this repo.

## [0.2.1] - 2026-10-28

### Added

- `npm test` and `npm run check`. The suite existed but nothing ran it: `test/bootstrap.test.js` was orphaned (no `scripts` block), so 57 contract tests were unreachable from the package. `check` syntax-checks every `bin/*.js` and `lib/*.js`, and a test asserts that coverage so a new source file cannot be left out.
- `test/handshake.test.js`: a spawned-binary handshake. A stub `npx` first on `PATH` stands in for upstream, and the real launcher is driven through `initialize` and `tools/list`. It asserts that stdout carries only JSON-RPC frames (one per line), that upstream receives the frames byte-identically, that the child exit code is forwarded, and that a refusal writes nothing to stdout.

### Fixed

- `--print-config` printed a flat `"rea": { ... }` entry with a `timeout` key. OpenCode 2.2.0 reads MCP servers at `mcp.servers.<name>` and writes `{ type, command }` itself; the printed block omitted the `servers` level and promised a startup timeout the client does not write or honour. It now prints the 2.2.0 shape, generated with `JSON.stringify` so it is always valid JSON. `docs/GUIDE.md` showed the older `mcpServers` shape for the same block and is corrected.

## [0.2.0] - 2026-10-26

### Added

- `--bootstrap`: one explicit command takes a clean Windows x64 machine with no Java and no Ghidra to a checked upstream setup. It installs one exact `rea-agents` release, the official NSA Ghidra release that release accepts, and the Eclipse Temurin JDK that Ghidra requires, then runs the upstream doctor, MCP inventory, and a Ghidra analysis against that same set. The Ghidra archive and JDK are checked against the checksums published with their official releases.
- The bootstrap follows upstream release data rather than a shim version table: the Ghidra line comes from the exact `rea-agents` release, the JDK minimum comes from that Ghidra's `application.properties`, and the Node range matches the current upstream release.

### Fixed

- Windows short paths and path aliases are accepted: a DOS 8.3 name, a different letter case, or a substituted drive is treated as the directory it names, not refused as a reparse point. Real links, junctions, and other redirections are still refused.
- Archive extraction refuses traversal, absolute paths, NTFS alternate data streams, reserved names, links, and other non-regular entries. A download never overwrites an existing file, and a mismatched cache entry is reported and kept.

## [0.1.4] - 2026-10-23

- Pipeline-verification patch; no functional change.

## [0.1.3] - 2026-10-23

- Corrected `docs/PUBLISHING.md`: the release lane has executed four times, one package per run, all four publishing over OIDC with provenance. The only unproven step is the post-publish registry verify. No code change.

## [0.1.2] - 2026-10-22

- Version bump for the monorepo release; no runtime change.
- The pinned example now matches the manifest.

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.1] - 2026-10-21

### Fixed

- README/npm-page patch.

## [0.1.0] - 2026-10-18

### Added

- Initial `rea-shim` launcher: resolve JDK 21+ and Ghidra, then serve upstream `rea-agents --mcp` over stdio.
