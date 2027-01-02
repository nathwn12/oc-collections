# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- Dev pin `@opencode/plugin` moves `2.6.3` -> `2.6.6` (exact); peer `>=2.3.2 <3` unchanged. Keywords refreshed (generic `plugin` dropped). No title, tool or RPC behaviour changed; sources had no prose comments to prune.

### Fixed

- `oc_title_refresh` still refuses an explicit `session` that is not the calling session, while the RPC `stampLifecycle` method now documents the real V2 call context: the host's authenticated RPC route supplies only `signal` and `error`, so the dead caller-id check is gone and `state: "closed"` is accepted for a stamped session id while any other state is `invalid_state`. The `./rpc` export now carries only the contract (`LifecycleRpc`, method and id constants); handler helpers live in `lifecycle.js`. Manual-rename protection compares the current title with the last auto title recorded in `oc-title` metadata (`autoTitle`), so lowercase manual renames are preserved; older records without `autoTitle` fall back to the caps heuristic.
- Dev pin `@opencode/plugin` moves to `2.7.0`; README, guide and the tool schema describe the caller-only `session` rule.

## [0.5.1] - 2026-12-18

### Changed

- The `@opencode/plugin` dev pin moved `2.5.1` -> `2.6.3` (exact), together with the repo-root `bun.lock`. The peer range `>=2.3.2 <3` is unchanged; manifest version moves `0.5.0` -> `0.5.1`, clearing the already-published `0.5.0`. The `Plugin.define` entry, `oc_title_refresh` tool and `stampLifecycle` RPC shapes are unchanged on 2.6.3; no runtime behaviour changed.

## [0.5.0] - 2026-12-16

### Changed

- The plugin entry now uses `Plugin.define({ id: "oc-title", setup })` from `@opencode/plugin` instead of a plain default-exported object; the default-export shape, the `oc_title_refresh` tool and the `stampLifecycle` RPC are otherwise unchanged.
- The manifest now declares the `@opencode/plugin` peer range `>=2.3.2 <3` (optional) with an exact `2.5.1` dev pin and `hostRuntime: ["."]`, ships `docs/GUIDE.md` in its `files` list, and gains a `prepublishOnly` version-cell check.
- Manifest version moves `0.2.3` -> `0.5.0` (minor for the `Plugin.define` adoption and the features below); `0.5.0` also clears the already-published `0.4.0`.

### Fixed

- A manual rename survives non-closing lifecycle writes: once a title is stamped, a body that is no longer lowercase after unicode folding is an owner edit and is left alone. A closing write still closes the session (including an archived manual rename) with a normalized body.
- A closed title is final on every lifecycle event, not only on catch-up: a mapped event can no longer reopen a session the title has already closed. One shared guard reads the `closed:` prefix, a bare `closed` marker title, the `oc-title` metadata state and the archived flag on the apply, refresh and stamp paths, so refresh can no longer reopen a bare-closed session and a stamp can no longer yield `closed: closed`. Closing provenance is recorded as `closedVia` (`archived`, `rpc` or `lifecycle`); `session.unarchived` reopens only archived-closed sessions to `parked:`, and RPC-closed sessions stay closed.
- Stacked lifecycle prefixes collapse to exactly one on the apply, refresh, RPC stamp and marker paths: format characters (Cc and Cf, including zero-width space and word joiner) are stripped before prefix stripping and the clean/strip loop runs to a fixpoint, so whitespace-, BOM- and format-split stacks normalize cleanly. Unknown doubled words such as `status: status: x` are body content and are preserved.
- A failed or interrupted run on an already-parked session now persists its sticky `outcome` metadata even when the title is unchanged.
- `closedVia` is first-wins: archiving an already-closed session (metadata state `closed` or a closed title/marker) preserves the existing provenance, so an RPC-closed session stays closed through archive and unarchive; only a transition into closed sets provenance.
- Compaction-ended metadata writes persist the durable `seq`, so a reload replay of the same seq is seen and does not rewrite or flip the hint; a failed metadata update releases its hint claim so a retry can record it.
- The setup/resubscribe sweep follows archived > closed > timestamp derivation > title-prefix precedence and never reopens a closed session; the manual-title guard still protects owner titles.
- Child detection also recognizes a non-empty string `parentId` field alongside `parentID` and `parent_id`.
- The lifecycle RPC accepts a caller-less request only to seal `state: "closed"` (the local session-close tooling). A mismatched caller is always refused. An absent caller is refused for every other state.

### Added

- A `stampLifecycle` plugin RPC replaces only the leading lifecycle prefix on a session oc-title already stamped and accepts only `state: "closed"`. Every write path now satisfies one no-caps invariant: lifecycle, marker, refresh and RPC bodies are cleaned, unicode-folded, lowercased and grapheme-safely capped (lowercase before the cap, never ending on an orphaned combining mark or ZWJ, and never splitting a grapheme cluster: a partial flag or tag sequence at the cap is dropped whole). Refresh and stamp preserve prior `seq`/`via` provenance, `applyStamp` rejects states outside `active`/`parked`/`closed`, and duplicate durable seq values count as seen, including on skip paths.
- Parent-only scope: sessions with a `parentID`, `parent_id` or a non-empty string `parentId` are subagent sessions and receive no stamp, refresh, hint or title write on the sweep, events, tool or RPC paths.
- Observe-only stale-scope hint on parked transitions and `session.compaction.ended`: the newest timestamped substantive (>= 4 words) user message is compared with the body, `stale-scope` requires `scopeCreated` after the last stamp and the scope absent from the body, and the enum (`fresh`/`stale-scope`/`manual-body`/`caps-body`/`overlong`/`stacked`) plus `scopeCreated`/`scopeHash` are recorded in metadata and trace once per scope hash on metadata-writing paths (bounded LRU; the manual-rename parked hint is trace-only with zero writes). The hint never changes a title, injects a message or pollutes tool results. Unmapped events are coalesced/cached so stamped sessions skip record reads, and compaction deltas still skip.
- State v2 precedence (archived > closed > fresh mapped event > timestamp/age derivation with `BUSY_STALE_MS` > title/meta), sticky failed/interrupted `outcome` metadata cleared on the next mapped progression, restart/resubscribe sweep re-derivation for stamped sessions, per-instance writer counters, a single shared `sleep`, and bounded retry for throwing record reads. Caller binding is fail-closed on the tool path (an explicit target requires a present caller equal to the target), and on the RPC path a present caller must match the target (a mismatched caller is always refused) while an absent caller is accepted only to seal state "closed" and refused for every other state, in addition to OpenCode's authenticated RPC route and an explicit validated target session.
- First public release: session titles carry their state as `active:`, `parked:` or `closed:`, with a `oc_title_refresh` tool that rewrites only the scope of a title this plugin already stamped.

### Roadmap

- Auto-refresh stale scope on compaction or a turn threshold: observing the hint is decided and shipped above; acting on it automatically still needs a decision.
- Derive refresh scope from a session note or summary for synthetic sessions: the row shape is not defined; an explicit `scope` is the escape hatch today.

## [0.2.3] - 2026-11-30

### Changed

- Documentation only: the README now leads with the official `opencode plugin add` command, keeps the config-array route as an alternative, and states the Windows and macOS/Linux config paths once each. No runtime behaviour changed.
