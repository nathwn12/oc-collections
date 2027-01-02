# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- Pruned prose comments (4 in `test/controlled-pipe.test.js`). Dev pin `@opencode/plugin` moves `2.6.3` -> `2.6.6` (exact); peer `>=2.3.2 <3` unchanged. Keywords refreshed (generic `plugin` dropped). No presence or IPC behaviour changed.
- The presence clock epoch now reads back the persisted state file (`~/.local/state/opencode/discord-rpc.json`) and survives a host restart within the existing 12-hour age cap, regardless of pid change; past the cap it re-anchors to host uptime. `resolveOpenedAtMemory` remains exported for compatibility but setup no longer uses it.

### Fixed

- Each pipe attempt in the sequential `discord-ipc-0..9` walk now has a 15000 ms handshake timeout (from attempt start until `READY`); a silent or never-connecting pipe is aborted and the walk continues to the next pipe, then backs off and re-walks as before.
- Execution lifecycle events are now subscribed and applied (`session.execution.started` sets busy; `session.execution.succeeded`/`failed`/`interrupted` clear busy and retrying) alongside the legacy `session.status`/`session.idle` handling, which stays subscribed for hosts that still emit it. Execution events never move the current-session card or its revision, and a background session's execution events never become current. Busy/retrying flags remain informational state with no card effect.

### Fixed

- Model catalogue refresh uses the V2 `ctx.model.list({ location: { directory } })` shape and filters to local providers, failed refreshes honor a cooldown and recover on a later fetch, opened-at persistence is wired through `ctx.storage`, child sessions are detected through `parentId`, and the guide states the true epoch wording. Dev pin moves to `2.7.0`.

## [0.5.1] - 2026-12-18

### Changed

- The `@opencode/plugin` dev pin moved `2.5.1` -> `2.6.3` (exact), together with the repo-root `bun.lock`. The peer range `>=2.3.2 <3` is unchanged; manifest version moves `0.5.0` -> `0.5.1`, clearing the already-published `0.5.0`. The `Plugin.define` entry shape and setup behaviour are unchanged on 2.6.3; no runtime behaviour changed.

## [0.5.0] - 2026-12-16

### Changed

- The plugin entry now uses `Plugin.define({ id: 'oc-discord-rpc', setup })` from `@opencode/plugin` instead of a plain default-exported object; the default-export shape and setup behaviour are otherwise unchanged.
- The manifest now declares the `@opencode/plugin` peer range `>=2.3.2 <3` (optional) with an exact `2.5.1` dev pin and `hostRuntime: ["."]`. `docs/GUIDE.md` now ships in the package `files` list.
- Manifest version moves `0.4.9` -> `0.5.0` (minor for the `Plugin.define` adoption); `0.5.0` also clears the already-published `0.4.10`.

## [0.4.9] - 2026-12-12

### Added

- The plugin now ships a bundled Discord application id (`1576225438995316886`) and works on install with no Developer Portal setup. Resolution order is `appId` option, then `OC_DISCORD_APP_ID`, then the bundled default; an explicit `appId: ""`, `null` or `false` stays inert. The bundled app is named `OpenCode`, is community-run and unverified (not an official anomalyco application), and its public id is permanent by policy.

### Changed

- The card now renders `details: Coding with <model display name>` and `state: Reasoning <Level>` instead of a single combined line. `details` no longer repeats the header name; `state` is omitted entirely at `default` (any case) or with no variant.
- The model's human name comes from `ctx.model.list()` (matching `modelID` before `id` inside the session's `providerID`), with a deterministic prettifier fallback instead of the raw id. A catalogue name that arrives late replaces the fallback on the next send.
- Levels use display names (`Low`, `Medium`, `High`, `XHigh`, `Max`, `Minimal`) with first-letter capitalisation for anything else; no middle dot or parentheses remain on the text lines.
- `assets.large_text` carries `<providerID> · <version>` from `ctx.app.version`, omitted when neither part is known. `type` is explicitly `0` (`Playing`).
- The clock still runs from when OpenCode opened with no end timestamp, mode or command, but its epoch is now stable across a same-pid `/reload` within a 12-hour freshness window. A host restart (new pid) re-anchors it to that instance's start.

### Fixed

- The presence clock epoch is now anchored in process memory (`Symbol.for('oc-discord-rpc.openedAt.v1')` on `globalThis`) instead of host storage: it survives a same-process `/reload` unchanged and resets to the new host process start (clock minus uptime) on a host restart. The state file (`~/.local/state/opencode/discord-rpc.json`) is now a write-through mirror only, written on each setup and never read back as the anchor, so a stale or tampered mirror cannot move the clock. `resolveOpenedAtMemory` in `src/epoch.mjs` owns this; `resolveOpenedAtWithStorage` remains for compatibility.
- A real host restart no longer keeps the previous instance's uptime: a persisted epoch is reused only when its `hostPid` matches the current process, so the card counts from the new service instance. A same-pid `/reload` still preserves the epoch.
- The presence clock no longer restarts from zero on `/reload`. `openedAt` resolves once at setup from a fresh persisted record (`~/.local/state/opencode/discord-rpc.json`, 12-hour maximum age) written by the same host pid, or from the host process start time, and refreshes `hostPid`/`updatedAt` on reuse. Missing, corrupt and unwritable state files are ignored without throwing.
- The model catalogue is now one bounded snapshot per provider (one-hour TTL, 60-second miss cooldown) instead of a permanent per-model cache: a failed or empty fetch no longer poisons the name, and a model added mid-day appears without a restart.
- A boot sweep that seeds no model now retries on a bounded schedule (2 s, 5 s, 15 s, 60 s, then every five minutes, capped) and falls back to an unfiltered query when the directory-scoped query finds no model. A live model event cancels the retries; cleanup leaves no timer armed.
- The last shown model, provider and effort are sticky, and a current session revealed as a child recovers the previous non-child session instead of blanking the card. A model change without a variant clears the old effort.
- A card that would remove `details`, `state` or buttons is held for a five-second grace instead of being published immediately; it is published if the field stays gone. Upgrades and clears bypass the hold, and cleanup leaves no grace timer armed.
- The model on a `session.step.started` event now refreshes the card for the session already shown, so a model set before the plugin subscribed no longer leaves the previous model on screen until a picker event fires. Only the current session's step is consumed: a step from an unrelated root, an unknown session or a child whose parent metadata has not arrived cannot promote itself or seed the card, and an explicit `session.model.selected` change still wins.

[Unreleased]: https://github.com/nathwn12/oc-collections/compare/oc-discord-rpc@0.3.0...HEAD

## [0.4.4] - 2026-11-30

### Changed

- Documentation only: the README now leads with the official `opencode plugin add` command, keeps the config-array route as an alternative, and states the Windows and macOS/Linux config paths once each. No runtime behaviour changed.

## [0.1.0] - 2026-11-28

> 2026-11-29: this heading is bookkeeping, not a release. `0.1.0` was never published: no `oc-discord-rpc@0.1.0` tag exists and `npm view oc-discord-rpc@0.1.0 version` answers `E404`. The first version npm actually served is `0.3.0` (`npm view oc-discord-rpc@0.3.0 version` -> `0.3.0`; tag `refs/tags/oc-discord-rpc@0.3.0`). The links here now resolve to that first obtainable tag; they do not describe a 0.1.0 release.

### Added

- The first release: a Discord IPC transport over the local discord-ipc-0 through discord-ipc-9 sockets, a presence model with the app name as details, the explicitly selected model with effort as state, and a clock from when OpenCode opened that keeps counting, plus the plugin wiring that registers it with OpenCode.

[0.1.0]: https://github.com/nathwn12/oc-collections/tree/oc-discord-rpc@0.3.0
