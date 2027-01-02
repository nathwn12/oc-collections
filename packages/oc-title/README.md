<p align="center"><img src="assets/icon.svg" width="120" alt="oc-title icon" /></p>
<h1 align="center">oc-title</h1>
<p align="center"><strong>Sets an OpenCode session title from the session's lifecycle, so the list reads as a board.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/oc-title"><img src="https://img.shields.io/npm/v/oc-title" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/platform-any-2b3137" alt="Any platform the host runs on" />
  <a href="https://github.com/nathwn12/oc-collections/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT licence" /></a>
</p>

## Install

Install with the official OpenCode command:

```sh
opencode plugin add oc-title
```

### Wire it yourself

```json
{ "plugins": ["oc-title"] }
```

V2 applies config changes live and reloads plugins on save. Config file: `~/.config/opencode/opencode.jsonc`.

## Use it

Open a session. Its title follows the session lifecycle:

- Parent sessions read `active: text`, `parked: text` or `closed: text`.
- Child sessions read the lowercased text alone, with no state prefix.
- The state is also written to session metadata as `oc-title: { state, at }`, so the title is never the only copy.
- Closed is final: an archived session is never reopened by a late idle.
- A tool call is never invented: a record without a string title is left alone.

Verify it: open a new session and its title reads `active: <text>`; park the session and the prefix changes to `parked: <text>`. The session metadata carries the same state as `oc-title: { state, at }`.

The `oc_title_refresh` tool rewrites only that scope, from the session's latest user request or an explicit `scope` argument; an explicit `session` may only name the calling session (its failure shape is `{"ok":false,"reason":"…"}`). The full scope rules are in the [guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-title/docs/GUIDE.md).

## Requirements

- Node `^22.23.4 || ^24.22.1 || >=26.12.1`.
- OpenCode V2 with @opencode/plugin >=2.3.2 <3 (tool registration and plugin RPC).
- Bun >=1.0.0.
- Any platform the host runs on.

## Status

**Active** — maintained, issues welcome.

## Links

- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Releases](https://github.com/nathwn12/oc-collections/releases)
- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-title/docs/GUIDE.md)
- [MIT licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)
