<p align="center">
  <img src="../assets/icon.svg" width="120" height="120" alt="oc-discord-rpc icon" />
</p>
<h1 align="center">oc-discord-rpc guide</h1>

## How it works

This guide describes what the card shows, the options that change it and its limits.

## Install

Verify it after the restart: trigger any tool call in a session. The Discord desktop client should show a `Playing OpenCode` card with the model and reasoning lines and an elapsed timer (for example `0:31`, counted from when OpenCode opened) that keeps running while OpenCode stays open. If nothing appears, confirm the Discord client is running locally and the plugin loaded; `OC_DISCORD_RPC_TRACE=1` logs each decision.

To use your own application for different branding, create an application in the Discord Developer Portal, **enable Rich Presence** for it, and pass its id as `appId` (or set `OC_DISCORD_APP_ID`). A custom application without Rich Presence enabled cannot publish a card; the bundled one already has it enabled.

```jsonc
{
  "plugins": [
    {
      "package": "oc-discord-rpc",
      "options": { "appId": "<your Discord application id>" }
    }
  ]
}
```

To stay inert, set `"enabled": false`, or pass `appId: ""`, `appId: null` or `appId: false`. An explicit empty or false option is an opt-out: it does not fall back to the bundled id, and the plugin logs one line and sends nothing.

## About the bundled app

The bundled application is named `OpenCode`. It is community-run and unverified, and is **not** an official anomalyco application. Its id (`1576225438995316886`) is public by design: it appears in OAuth URLs and is not a secret.

The id is stable by policy — it will not be removed or renamed — so you can rely on the default without configuring anything, and a presence outage will not come from the id disappearing.

## What it shows

The header and the mark are drawn by Discord; three fields come from the payload:

```text
Playing OpenCode                             activity.name, from appName
[mark]  OpenCode                             drawn by Discord, not a second text line
        Coding with DeepSeek V4.1 Flash 1017 details: model display name
        Reasoning High                       state: reasoning level
        0:31                                 timestamps.start, from when OpenCode opened
```

`type` is `0` (`Playing`). `details` is `Coding with <model display name>` — no effort on that line, and no duplicate of the header. The model name is resolved from `ctx.model.list()` by matching `modelID` before `id` inside the session's `providerID`; when the catalogue has no match or is unavailable, a deterministic prettifier turns an id such as `deepseek-v4.1-flash` into `DeepSeek V4.1 Flash`. The model is whatever the session you are in is using: read from the session list when the plugin loads into a session that already exists, seeded on `session.created`, and overridden the moment you pick a different model. Both `details` and `state` are omitted when nothing is known. A catalogue name that arrives after the first card was built replaces the fallback on the next send.

`state` is `Reasoning <Level>` on its own line. Levels are `low` → `Low`, `medium` → `Medium`, `high` → `High`, `xhigh` → `XHigh`, `max` → `Max` and `minimal` → `Minimal`; any other value keeps its text with the first letter capitalised. When the variant is `default` (any case), missing or empty, the `state` field is omitted entirely — never `Reasoning Default`. There is no middle dot and no parentheses on either text line.

`assets.large_text` is `<providerID> \u00b7 <version>`, for example `opencode-go · 2.4.2`, where the version comes from `ctx.app.version`. It is omitted when neither part is known.

The last shown model and reasoning level are sticky: a session event with no model cannot strip either line, a new model-less session cannot evict a current session that has one, and a current session revealed as a child falls back to the previous non-child. A genuine model change with no variant clears the old effort. A card that would remove a visible field (`details`, `state` or buttons) is held for five seconds instead of being published at once; if the field does not return, that settled card is published after the grace. Upgrades and clears are never held.

The clock is `timestamps.start`, set when OpenCode opens, and it counts up perpetually, idle or not. There is no end timestamp and no mode or option that moves the anchor: the timer is the length of time OpenCode has been open. Discord advances the timer on its own from `timestamps.start`, so keeping it running costs no updates — the same epoch second sent again continues the same clock instead of restarting it.

That epoch is stable across a soft `/reload` and a host restart within the 12-hour window. It is resolved once at setup from a fresh record (within 12 hours) stored through `ctx.storage` under the key `discord-rpc`; when the host exposes no storage (or the record is missing there), the legacy file `~/.local/state/opencode/discord-rpc.json` holding `{ openedAt, hostPid, updatedAt }` is migrated into storage. Without a readable fresh record it falls back to the host process start time (`now - process.uptime()`), never a bare load-time `Date.now()`. Writing is best-effort, so an unwritable or corrupt record never blocks the plugin. `hostPid` is recorded for diagnostics only: a host restart within the 12-hour window reuses the epoch so the clock keeps the original open time; after the window, or when no fresh record exists, it re-anchors to the current host start.

## Privacy

The card never carries the current tool name or a tool's input. A tool name alone says almost nothing, and a tool's input carries file paths. It never carries message text, prompts, or file contents either.

## Image

The chosen image is `https://raw.githubusercontent.com/anomalyco/opencode/2204311ec6e966db8d67988ab3638ad95a811a46/packages/ui/src/assets/favicon/apple-touch-icon-v3.png` — the official mark, pinned to an immutable commit so it cannot move. It is a third-party URL that Discord fetches through its media proxy; this package ships no image file. Set `largeImage` to that URL to use it, or to another full `https://` URL or an uploaded asset key to use a different image. Leave `largeImage` empty and no image is sent at all; Discord then shows your app's own icon.

The alternative is `https://raw.githubusercontent.com/lobehub/lobe-icons/refs/heads/master/packages/static-avatar/avatars/opencode.webp`: the same mark from the lobehub icon set, 1280×1280, on a moving branch.

## Options

- `appId` — a custom Discord application id for different branding; also settable with `OC_DISCORD_APP_ID`. Defaults to the bundled `1576225438995316886` when neither is set; pass `""`, `null` or `false` to stay inert.
- `enabled` — default `true`; `false` disables the plugin without uninstalling it.
- `minIntervalMs` — minimum gap between presence updates, default `15000`; positive values under `1000` clamp up to `1000`.
- `largeImage` — a full `https://` URL or an uploaded asset key for `large_image`; empty sends no image.
- `buttons` — up to two `{label, url}` buttons; none by default.
- `appName` — the `activity.name` header; default `OpenCode`. `details` carries the model instead.

When `largeImage` is not set, the pinned URL above is the default. Set `largeImage` to an empty string to send no image.

## Limits

- The Discord desktop client must be running on the same machine. The plugin speaks Discord's local IPC socket (`discord-ipc-0` through `discord-ipc-9`) and does nothing when no client is up.
- Updates are coalesced at a minimum interval (`minIntervalMs`, default 15 seconds) because Discord rate-limits activity updates. The card is a status line, not a live log.
- The bundled id works out of the box. A custom `appId` must already exist with Rich Presence enabled; the plugin does not create Discord applications for you. Explicit `appId: ""`, `null` or `false`, and `enabled: false`, keep the plugin inert.
- The header line reads `activity.name` and is not taken from `details`. Discord's docs only say that the App Name is configured in the app's settings ("You can't set App Name when setting presence—it's always the name configured in your app's settings"), but the live card contradicts that: over the local IPC path `activity.name` is honoured, so a registered portal app named `OpenCode` is **not** required for the header. This was observed with the app id still naming a different program. The icon still comes from the application registered against your `appId`.

## Known limitations

- Restart and reload behaviour is proven in unit tests but not yet on a live Discord host: the tests inject pid, uptime and the state file, so an actual OpenCode restart with Discord watching the card has not been observed.
- Tested platform scope is Windows and Linux: unit tests cover the Windows named-pipe and Linux socket-directory candidate lists. macOS has no equivalent test, and no live card has been observed on macOS or Linux. The macOS/Linux config path above is OpenCode's own, not evidence that presence was verified there.

## Tracing

Set the environment variable `OC_DISCORD_RPC_TRACE=1` to print a trace of every decision the plugin makes. It is not a config key.

## Troubleshooting

Troubleshooting is the verify step under Install above.

## Requirement history

Current requirement: OpenCode V2 with @opencode/plugin >=2.3.2 <3 (see README Requirements).

An earlier README listed this requirement line. The manifest engines range in the README Requirements section supersedes it:

- Node 20 or newer, or Bun.

## Links

- [npm](https://www.npmjs.com/package/oc-discord-rpc)
- [Package source](https://github.com/nathwn12/oc-collections/tree/main/packages/oc-discord-rpc)
- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-discord-rpc/docs/GUIDE.md)
- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Releases](https://github.com/nathwn12/oc-collections/releases)
- [MIT licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)
