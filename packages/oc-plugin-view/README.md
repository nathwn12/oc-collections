<p align="center"><img src="assets/icon.svg" width="120" alt="oc-plugin-view icon" /></p>
<h1 align="center">oc-plugin-view</h1>
<p align="center"><strong>See every loaded OpenCode server plugin in the sidebar, without opening a dialog.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/oc-plugin-view"><img src="https://img.shields.io/npm/v/oc-plugin-view" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/platform-any-2b3137" alt="Any platform the host runs on" />
  <a href="https://github.com/nathwn12/oc-collections/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT licence" /></a>
</p>

## Install

Install with the official OpenCode command, then restart OpenCode:

```sh
opencode plugin add oc-plugin-view
```

List this package before any other sidebar TUI plugin to keep its Plugins section above other rows:

### Wire it yourself

```jsonc
{ "plugins": ["oc-plugin-view", "another-plugin"] }
```

## Use it

The plugin manager hides its list behind a dialog. `oc-plugin-view` puts the loaded plugins in a sidebar section with their state. It ships a no-op server entry next to the TUI export; that entry places the section in the plugin order.

The section appears when at least one other package or local server plugin is installed. It excludes its own entries, so with no other plugin installed the section stays hidden.

After the restart, open a session with another plugin installed and look for the Plugins section. Each row shows a state: Active (green bullet) means the server loaded the plugin; Error (red bullet) means the server failed to load it.

Order comes from the position of the entry in the `plugins` array. There is no config file. To disable, remove the entry and restart. To remove the package, run `opencode plugin remove oc-plugin-view` and restart. The [guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-plugin-view/docs/GUIDE.md) covers the rest.

## Requirements

- Node `^22.23.4 || ^24.22.1 || >=26.12.1`.
- OpenCode V2 CLI and TUI, with @opencode/plugin >=2.3.2 <3.
- `@opentui/core` >=0.8.0 and `@opentui/solid` >=0.8.0 (supplied by the host).
- Bun >=1.4.0.
- Any platform the host runs on.

## Status

**Maintenance** — works, changes only on breakage.

## Links

- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Releases](https://github.com/nathwn12/oc-collections/releases)
- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-plugin-view/docs/GUIDE.md)
- [MIT licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)
