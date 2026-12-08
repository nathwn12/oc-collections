<p align="center">
  <img src="../assets/icon.svg" width="120" height="120" alt="oc-title icon" />
</p>
<h1 align="center">oc-title guide</h1>

## How it works

This guide covers scope refresh, the lifecycle RPC and the event rules behind the title.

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

## Configure it

There is no config file. Scope refresh is the `oc_title_refresh` tool described above.

## Commands

The package exposes one tool, `oc_title_refresh`. Run `bun test .` from the package directory to run the tests (see Development).

## Shape

`index.js` is wiring. `state.js` holds the event map. `refresh.js` reads a user-message scope. `title.js` holds the pure title rules. `write.js` is the only module that touches the context, and it owns per-session ordering. Tests sit in `test/`.

`rpc.js` holds the lifecycle RPC endpoint.

## Development

```sh
bun test .
```

## Troubleshooting

No separate troubleshooting steps ship. The Events section above states the retry and catch-up behaviour.

## Limitations

Closed is final, and a record without a string title is left alone.

## Links

- [npm](https://www.npmjs.com/package/oc-title)
- [Package source](https://github.com/nathwn12/oc-collections/tree/main/packages/oc-title)
- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-title/docs/GUIDE.md)
- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Releases](https://github.com/nathwn12/oc-collections/releases)
- [Changelog](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-title/CHANGELOG.md)
- [MIT licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)
