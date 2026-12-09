<p align="center">
  <img src="../assets/icon.svg" width="120" height="120" alt="oc-plugin-view icon" />
</p>
<h1 align="center">oc-plugin-view guide</h1>

## How it works

The section appears when at least one other package or local server plugin is installed. It excludes its own entries, so with no other plugin installed the section is hidden. Verify it after the restart: with another plugin installed, open a session and look for the Plugins section in the sidebar; each row shows a state:

- **Active** — the server loaded the plugin; a green bullet.
- **Error** — the server failed to load it; a red bullet.

Click a row to open OpenCode's native plugin manager at `plugins.list`. With more than two rows, click the section header to collapse or expand it. The collapsed header reads `Plugins (N active)` or `Plugins (N active, M errors)`, and the choice persists across restarts.

Builtin and SDK entries are not listed; only package and local file sources are, excluding any id or path that names `oc-plugin-view`.

## Configure it

There is no config file. To disable the plugin, remove its entry from `plugins` and restart.

## Commands

- `opencode plugin remove oc-plugin-view` removes the package. Restart OpenCode afterwards.
- A row click opens the native plugin manager at `plugins.list`.

## Troubleshooting

If the Plugins section does not appear, confirm at least one other package or local server plugin is installed. The section hides itself when there is none.

## Limitations

Builtin and SDK entries are not listed. The section excludes its own entries.

## Requirement history

An earlier README listed these requirement lines. The README Requirements section supersedes them:

- OpenCode 2.2.6 V2 CLI and TUI.
- Node 22 or newer, or Bun 1.4 or newer.

## Links

- [npm](https://www.npmjs.com/package/oc-plugin-view)
- [Package source](https://github.com/nathwn12/oc-collections/tree/main/packages/oc-plugin-view)
- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-plugin-view/docs/GUIDE.md)
- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Releases](https://github.com/nathwn12/oc-collections/releases)
- [MIT licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)
