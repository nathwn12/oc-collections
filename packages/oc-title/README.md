<p align="center"><img src="https://raw.githubusercontent.com/nathwn12/oc-collections/main/packages/oc-title/assets/icon.svg" width="120" height="120" alt="oc-title icon" /></p>
<h1 align="center">oc-title</h1>

<p align="center"><strong>Sets an OpenCode session title from the session's lifecycle, so the list reads as a board.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/oc-title"><img src="https://img.shields.io/npm/v/oc-title" alt="npm version"></a>
  <img src="https://img.shields.io/badge/platform-windows--linux-2b3137" alt="platform">
  <a href="https://github.com/nathwn12/oc-collections/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT"></a>
</p>

## Install

Install with the official OpenCode command:

```sh
opencode plugin add oc-title
```

Or add the plugin to your config yourself:

```json
{ "plugins": ["oc-title"] }
```

V2 applies config changes live and reloads plugins on save.

Config file: `%USERPROFILE%\.config\opencode\opencode.jsonc` on Windows or `~/.config/opencode/opencode.jsonc` on macOS/Linux.

Inside config values OpenCode also substitutes `{env:USERPROFILE}` (Windows) and `{env:HOME}` (macOS/Linux) — config-string syntax, not shell syntax.

## First use

Open a session. Its title follows the session lifecycle:

- Parent sessions read `active: text`, `parked: text` or `closed: text`.
- Child sessions read the lowercased text alone, with no state prefix.
- The state is also written to session metadata as `oc-title: { state, at }`, so the title is never the only copy.
- Closed is final: an archived session is never reopened by a late idle.
- A tool call is never invented: a record without a string title is left alone.

Verify it: open a new session and its title reads `active: <text>`; park the session and the prefix changes to `parked: <text>`. The session metadata carries the same state as `oc-title: { state, at }`.

## Scope refresh

In a long session the state stays right while the scope text goes stale. The
`oc_title_refresh` tool rewrites only that scope, from the session's latest user
request (or an explicit `scope` argument). It updates a title oc-title already
stamped, keeps the current state (parked stays parked), keeps a child's bare title,
keeps other metadata, applies the same cap, and never reopens a closed session.
An empty, tool-only or unstamped session produces no write. The refresh shares the
writer's per-session chain, so it cannot race a lifecycle event.
Synthetic, steered or tool-only sessions have no user request to read: pass the
`scope` argument explicitly to refresh those. No scope is invented from a note
or summary.

## Lifecycle RPC

`stampLifecycle` is registered on the plugin RPC channel (`POST /api/rpc/oc-title/stampLifecycle`). It accepts only `state: "closed"` and replaces just the leading lifecycle prefix of a session oc-title already stamped; active and parked are refused. It leaves the rest of the title byte-for-byte, and preserves a manual rename's body byte-for-byte and refuses a child title. Access rests on OpenCode's existing authenticated RPC route plus an explicit validated target session and reserved-prefix-only mutation: there is no caller-session binding over HTTP. An optional identity field, when the host supplies one, is checked but is not a security guarantee. The HTTP response carries only a soft hint (`ok`, `sessionID`, `state`, `prefixOwner`): it is never a message, a tool result or a title suffix. The authoritative title is read back from the session itself.

## Events

Any other session.* event is a catch-up: it stamps only a session that has no `oc-title` metadata yet, and it never reopens a title that already reads closed.
A created event that beats its own record is retried for about a second instead of dropping the write. Busyness is read from the busy and idle timestamps: an older busy stamp is idle, and the last run's outcome never means closed. Body caps count code points so an emoji is never split into a lone surrogate.

## Shape

`index.js` is wiring. `state.js` holds the event map. `refresh.js` reads a user-message scope. `title.js` holds the pure title rules. `write.js` is the only module that touches the context, and it owns per-session ordering. Tests sit in `test/`.

## Development

```sh
bun test .
```

## Requirements

- Bun >=1.0.0.
- OpenCode V2 with tool registration and plugin RPC.

## Status

**Unverified** — as-is, use at your own risk.

## Links

- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Releases](https://github.com/nathwn12/oc-collections/releases)
- [Package source](https://github.com/nathwn12/oc-collections/tree/main/packages/oc-title)
- [Changelog](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-title/CHANGELOG.md)
- [MIT licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)
