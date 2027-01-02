<p align="center">
  <img src="../assets/icon.svg" width="120" height="120" alt="oc-title icon" />
</p>
<h1 align="center">oc-title guide</h1>

## How it works

This guide covers scope refresh, the lifecycle RPC and the event rules behind the title.

Requires OpenCode V2 with @opencode/plugin >=2.3.2 <3 (see README Requirements).

## Scope refresh

In a long session the state stays right while the scope text goes stale. The
`oc_title_refresh` tool rewrites only that scope, from the session's latest user
request (or an explicit `scope` argument). It updates a title oc-title already
stamped, keeps the current state (parked stays parked), keeps a child's bare title,
keeps other metadata, applies the same cap, and never reopens a closed session.
When the tool writes, it stamps scope provenance (`scopeHash` and, when the scope came from a user message, `scopeCreated`) into the `oc-title` metadata; when the scope already matches, it returns `unchanged` with no write and no new `scopeHash`. The tool result itself carries no hint. An explicit target session requires a caller session present and equal to the target; a missing or mismatched caller is refused.
An empty, tool-only or unstamped session produces no write. A session with a `parentID`, `parent_id` or a non-empty string `parentId` is a subagent session: refresh, lifecycle events, the sweep and the RPC never write its title or metadata. The refresh shares the
writer's per-session chain, so it cannot race a lifecycle event.
Synthetic, steered or tool-only sessions have no user request to read: pass the
`scope` argument explicitly to refresh those. No scope is invented from a note
or summary.

## Lifecycle RPC

`stampLifecycle` is registered on the plugin RPC channel through `ctx.rpc.register` (call it with the RPC client as `oc-title/stampLifecycle`). It accepts only `state: "closed"` and replaces just the leading lifecycle prefix of a session oc-title already stamped; active and parked are refused. The emitted body always satisfies the same no-caps invariant as every other write path: it is cleaned of control characters, unicode-folded and lowercased, collapsed, and capped without splitting a grapheme. It preserves prior `oc-title` provenance such as `seq` and `via`, records `closedVia: "rpc"`, and refuses a child title. OpenCode's authenticated RPC route is the access boundary: the V2 RPC call context carries only `signal` and `error`, never a caller session id, so the endpoint accepts `state: "closed"` for any stamped, non-child session id from a caller allowed to invoke RPC. Any other state is refused with `invalid_state`. The HTTP response carries only a soft hint (`ok`, `sessionID`, `state`, `prefixOwner`): it is never a message, a tool result or a title suffix. The authoritative title is read back from the session itself.

## Events

State follows one precedence: archived, then closed, then a fresh seq-monotonic mapped event, then timestamp derivation, then the title or metadata. Closed is read the same way on every path - the `closed:` prefix, a bare `closed` marker title, `oc-title` metadata state `closed`, or the archived flag - and a closed write records how it closed in `closedVia` (`archived`, `rpc` or `lifecycle`). A `session.unarchived` event returns a session to `parked:` only when `closedVia` is `archived`; an RPC-closed session stays closed. Failed and interrupted runs keep the `parked:` prefix and record a sticky `outcome` in metadata until the next mapped progression clears it.

Any other session.* event is a catch-up: it stamps only a session that has no `oc-title` metadata yet, and it never reopens a title that already reads closed. Duplicate durable seq values are treated as seen, and skip paths record the seq they consumed. Unmapped per-token events are coalesced and cached: once a session is known stamped, they cause no record read. A created event that beats its own record is retried for about a second instead of dropping the write, and a throwing record read gets the same bounded retry as a miss. Busyness is read from the busy and idle timestamps with a five-minute stale threshold (`BUSY_STALE_MS`): a busy record with no fresher activity ages to `parked:`, and the last run's outcome never means closed. At setup and on resubscribe the sweep re-derives sessions so missed transitions repair themselves under archived > closed > timestamp derivation > title-prefix precedence; the sweep never reopens a closed session, because the closed guard (title, marker or metadata, with `closedVia` preserved) wins over derivation, and the manual-rename and parent-only guards still apply. Body caps count code points, lowercase before capping, never end on an orphaned combining mark or ZWJ, and never split a grapheme cluster: a lone regional indicator or a partial tag sequence at the cap is dropped whole, so an emoji is never split into a lone surrogate. A stamped title whose text differs from the last title oc-title wrote (`autoTitle` in `oc-title` metadata) is a manual rename and is left alone by non-closing events; older records without `autoTitle` fall back to the caps-after-NFKC-folding heuristic.

On parked transitions and on `session.compaction.ended` only, the writer observes scope staleness. The scope is the newest timestamped user message with at least four words (one unstamped row does not void it). The hint is `stale-scope` only when that normalized scope is absent from the current body and was created after the last stamp; the other hints are `fresh`, `manual-body`, `caps-body`, `overlong` and `stacked`. On paths that write metadata (parked transitions and compaction), the hint enum and the scope provenance (`scopeCreated`, `scopeHash`) go to metadata and the trace, once per scope hash; on the manual-rename parked path the hint goes to the trace only, with zero writes and no hint metadata. Hints never change the title, inject a message, or add imperative text to a tool result. A failed metadata write releases the hint claim so a retry can record it.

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

Closed is final except for the archived-unarchive rule above, a record without a string title is left alone, and subagent (parent) sessions are never titled by this plugin. There is no `session.status` payload mapping: that event is unmapped and flows through the catch-up/coalescing path only.

## Links

- [npm](https://www.npmjs.com/package/oc-title)
- [Package source](https://github.com/nathwn12/oc-collections/tree/main/packages/oc-title)
- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-title/docs/GUIDE.md)
- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Releases](https://github.com/nathwn12/oc-collections/releases)
- [Changelog](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-title/CHANGELOG.md)
- [MIT licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)
