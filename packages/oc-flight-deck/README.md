<p align="center"><img src="assets/icon.svg" width="120" alt="oc-flight-deck icon" /></p>
<h1 align="center">oc-flight-deck</h1>
<p align="center"><strong>Live cost, token, cache and context telemetry for every OpenCode session in your sidebar.</strong></p>
<p align="center">
  <a href="https://www.npmjs.com/package/oc-flight-deck"><img src="https://img.shields.io/npm/v/oc-flight-deck" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/platform-windows--linux-2b3137" alt="Windows and Linux" />
  <a href="https://github.com/nathwn12/oc-collections/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT licence" /></a>
</p>

## Install

Install with the official OpenCode command, then restart OpenCode:

```sh
opencode plugin add oc-flight-deck
```

Or add the plugin to `~/.config/opencode/opencode.jsonc` yourself:

```json
{ "plugins": ["oc-flight-deck"] }
```

## Use it

Open a session and check that the telemetry panel appears beside it. The rail draws up to 22 named fields in the order you choose; `MAX_LINES` (24) caps fixed lines plus live rows together. Among the fields:

- **Honest zeros** — every numeric row draws a real zero when there is no data, never a dash or a blank.
- **Money** — the current model's spend for this session, and a durable lifetime total for the subagent tree. The old `cost` and `total` row names still work as aliases.
- **Tokens and cache** — input and output tokens, and a cache hit rate with writes excluded.
- **Context gauge** — occupancy as a bar plus a percentage, marked `~` when estimated.
- **Speed** — a settled-turn average, a realtime estimate, or both plus time to first token.
- **Caution annunciator** — an opt-in watchdog that stays silent until a tool or a turn stops moving, and reports what it saw without killing anything.
- **Quota and session rows** — the Go usage dials, and a session id row that copies the full id on click.

A cache hit rate excludes writes from its denominator, because a write is not a lookup. Elapsed time is recomputed from the turn spans the host recorded, so it survives a restart and never steps backwards. Estimates carry a `~` and say so out loud.

All settings live in one global file; there are no per-project files. Start from the [example config](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-flight-deck/flight-deck.example.jsonc) and check the [schema](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-flight-deck/flight-deck.schema.json) for each key and its default. Automated tests cover the package; the [guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-flight-deck/docs/GUIDE.md) explains every row.

### Known limits

- **Cost is an estimate, not a bill.** Figures use recorded charges where the host has them and catalog prices where it does not. A figure is a floor (`>=`) when host history is incomplete, so the true figure can be higher.
- **Realtime speed is estimated.** The `rt` rate counts tokens estimated from streaming delta bytes. Exact counts arrive only when a step settles.
- **Elapsed depends on host spans.** Elapsed time is recomputed from the turn spans the host recorded. If the host has no span for part of a session, that part is not counted.

## Requirements

- Node `^22.23.4 || ^24.22.1 || >=26.12.1`.
- OpenCode V2 with @opencode/plugin >=2.3.2 <3.
- `@opentui/core` >=0.8.0 and `@opentui/solid` >=0.8.0 (supplied by the host).
- `solid-js` >=1.9.0 <2 (supplied by the host).
- Bun >=1.4.0.
- Windows or Linux. Both run in CI. macOS is not tested, and no claim is made for it.

The terminal entry (`tui` export) loads inside the OpenCode TUI host only. Its compiled imports use the host's `opentui:runtime-module:*` ids to share the host's Solid instance, so a plain Node import throws `ERR_UNSUPPORTED_ESM_URL_SCHEME` by design. The package root loads under plain Node.

## Status

**Active** — maintained, issues welcome.

## Links

- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Search oc-flight-deck issues](https://github.com/nathwn12/oc-collections/issues?q=is%3Aissue%20oc-flight-deck)
- [Releases](https://github.com/nathwn12/oc-collections/releases)
- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-flight-deck/docs/GUIDE.md)
- [Licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)