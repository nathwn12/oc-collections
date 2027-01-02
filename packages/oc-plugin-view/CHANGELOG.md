# Changelog

## [Unreleased]

### Changed

- Dev pins move `@opencode/plugin` `2.6.3` -> `2.6.6`, `@opentui/core` / `@opentui/solid` `^0.9.18` -> `^0.9.19`, `@types/bun` `^1.4.5` -> `^1.5.0` and `typescript` `^7.0.2` -> `^7.1.2`; peers unchanged and `solid-js` stays `1.9.21` (not the `2.0.6` major). Keywords refreshed (9). No sidebar behaviour changed; no prose comments were present.

### Fixed

- Plugin list self-match is exact (no substring), the keymap `plugins.list` command is guarded through `keymap.commands()`, load errors surface in the sidebar state, `solid-js` is an optional peer `>=1.9.12 <2`, the README no longer ends mid-sentence, `dist/tui.js` is rebuilt, and the dev pin moves to `2.7.0`.

## [0.2.7] - 2026-12-18

### Changed

- Development pin `@opencode/plugin` 2.5.1 -> 2.6.3 (exact), together with the repo-root `bun.lock`; `@opentui/core` / `@opentui/solid` dev pins stay `^0.9.18`. Peer ranges unchanged (`@opencode/plugin` `>=2.3.2 <3`). This patch clears the published 0.2.6; no runtime behaviour changed.

## [0.2.6] - 2026-12-16

### Changed

- Development pins move to `@opencode/plugin` 2.5.1 (exact) and `@opentui/core` / `@opentui/solid` `^0.9.18`. Peer ranges: `@opencode/plugin` `>=2.3.2 <3`, `@opentui/core` `>=0.8.0` (new peer) and `@opentui/solid` `>=0.8.0`. The README Requirements no longer claim a `solid-js` peer (the manifest declares none; `solid-js` stays a devDependency), and `docs/GUIDE.md` now ships in the tarball. This patch clears the published 0.2.5.
- npm metadata alignment: README wording and keywords refreshed (cosmetic).
- Failed plugins now sort before active ones in the sidebar, keeping alphabetical order inside each group.
- Server entry ids now render as their plugin name: the sidebar label strips one trailing `.host` segment (`flight-deck.host` reads as `flight-deck`), while the `source.target`/`path` fallbacks and the self-exclusion are unchanged.

## [0.2.2] - 2026-11-30

### Changed

- Documentation and assets only: the README gains the uniform product icon header and the npm install command stays `opencode plugin add oc-plugin-view`. A new `assets/icon.svg` follows the collection's icon system. No runtime behaviour changed.

## [0.1.0] - 2026-11-03

- Clicking the Plugins header now collapses and expands the section again: the sidebar no longer imports `solid-js` control-flow components, so the host's own render tracks the persisted `view.open` state instead of a second Solid instance. `bun run compile` now fails if the bundle imports `solid-js` or `solid-js/store`.
- Add a no-op server entry (`oc-plugin-view.host`) and expose the package root, so listing it in `opencode.jsonc` before other sidebar TUI plugins puts the Plugins section in the intended order.
- Add the Plugins sidebar section for installed and loaded server plugins.
