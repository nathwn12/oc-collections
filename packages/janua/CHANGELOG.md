# Changelog

## [Unreleased]

- Pruned prose comments (6 in `lib/gateway.js`, plus test and fixture comments; shebangs kept) with no code change. `@modelcontextprotocol/server` and `@modelcontextprotocol/client` move `^2.5.0` -> `^2.6.0`; `zod` stays `^4.6.7` (already latest) and `@lydell/node-pty` stays `^1.1.0` (stable max; the `1.2.0-beta.19` beta tag is held). Keywords refreshed (`model-context-protocol` and `cli` added). No PTY, gateway or daemon behaviour changed.

- Gateway slice: `mcp_start` mounts any stdio MCP server at runtime (command, args and env, no config edit) under a name and namespaces its tools as `<server>/<tool>`, so same-named tools on different servers never overwrite each other; `mcp_list` shows mounted servers and their tools, `mcp_call` forwards calls with schema and result passthrough, and `mcp_stop` terminates the child and removes the mount. Mount names are unique among live servers (`name_taken`), unknown mounts and tools are `mcp_server_not_found` and `mcp_tool_not_found`, a crashed child is `mcp_server_exited`, and protocol failures are `mcp_call_failed` or `mcp_start_failed`.

- Daemon slice: `janua serve` owns sessions on a local socket (a Windows named pipe, a Unix domain socket elsewhere) and `janua list`, `janua attach <name>` and `janua stop` are clients of it, so a session survives a client restart and several clients can read one session. A stale socket is cleaned on start, a second daemon on a live endpoint is refused (`daemon_already_running`), a missing daemon is `daemon_not_running`, and a protocol-version mismatch is `version_skew`.

- Gateway spawns `.cmd` shims through `cmd.exe` with an argument array on Windows and advertises protocol `2025-11-25`; gateway inputs are capped. Session reads advance and return text when a live unterminated escape sequence fills the read window, so `run` and `read` no longer stall on it. Added regression tests for `.cmd` spawn and the unterminated-escape window; README shows tool-call examples and the shipped terminals skill.

## [0.6.8] - 2026-12-16

- MCP skills (SEP-2640): serve the package's skills folder via `@modelcontextprotocol/server` `loadSkills`/`attach`, add `skills/terminals/SKILL.md`, and ship `skills/` in the npm package.
- npm metadata alignment: README wording and keywords refreshed (cosmetic).
## [0.6.3] - 2026-11-30

### Changed

- Documentation only: the README now leads with the official `opencode mcp add` command, keeps the raw `mcp.servers` block as an alternative, and states the Windows and macOS/Linux config paths once each. No runtime behaviour changed.

## [0.5.2] - 2026-11-15

### Added

- `janua run`, a one-shot command runner: one call starts a fresh PTY, writes optional `stdin`, and returns
  `data`, `exitCode`, `timedOut`, `matched`, `sessionId`, `name`, `cursor`, `dropped`, `bytes`,
  `truncated` and `durationMs` when the command exits, `match` appears, or `timeoutMs` runs out.
  `maxBytes` caps the returned data while the run keeps draining, so `bytes` and `truncated` stay
  honest; a match or a timeout kills the process tree unless `keep: true`, and `keep` leaves the
  session addressable by id or name. `shell: true` runs one platform command line through
  `cmd.exe /d /s /c` or `/bin/sh -c`.
- Named sessions: `pty_spawn` takes `name` (1-64 characters) and `reuse`. Every tool that takes a
  `sessionId` also accepts the name; `pty_list` returns `name`, and `pty_spawn` returns
  `{name, reused}`. A spawn with a live name returns that session (`reused: true`) instead of a second
  copy, `reuse: false` is `invalid_args` with `name_taken`, and an exited session releases its name.
- `janua` is now a CLI as well as an MCP server: `janua run [--cwd] [--timeout] [--stdin] [--json]
  [--max-bytes] [--raw] [--shell] [--name] [--match] -- <command> [args...]` writes the
  command's output to stdout with no added newline and exits with its code (124 on timeout, 2 on a
  usage or spawn error); `--json` prints the whole result. `janua --version` prints the package
  version and `janua --help` prints usage. Bare `janua` and `janua mcp` still start the stdio MCP
  server exactly as before.
- `janua upgrade [version]`: installs a version beside the running one under `JANUA_HOME`
  (`%LOCALAPPDATA%\janua` on Windows, `${XDG_DATA_HOME:-~/.local/share}/janua` elsewhere), verifies
  the candidate's own `--version` and a real `run` before switching `current.json` atomically, and
  leaves the previous version installed, so an upgrade can be rolled back with
  `janua upgrade <old version>`. Each version directory is a complete npm prefix, moved into place in
  one rename after it answers from both the staged copy and its final path. A failed install or check
  leaves the pointer untouched. `bin/janua.js` is now a thin launcher that runs the version
  `current.json` names, so an upgrade takes effect when the MCP client restarts; the direct entry is
  `bin/janua-cli.js`. One upgrade runs at a time: the `upgrade.lock` directory is only removed by the
  upgrade that took it, so a second one is refused with `upgrade_in_progress`, and a lock left by a
  killed run is cleared by hand once nothing is running. A kill before the pointer write leaves the
  old version current; a kill after it leaves the already-verified new version current.

### Changed

- The default session cap is 32 instead of 16 (`JANUA_MAX_SESSIONS` still overrides it).
- Windows process-tree termination now runs asynchronously with a bounded wait. `pty_kill` reports
  failure when descendant termination is unconfirmed, even if the direct process exits.

### Removed

- Removed the MCP run tool; one-shot commands belong to the shell, the CLI run remains.

## [0.3.1] - 2026-11-01

### Fixed

- `pty_read` could emit a child's last escape byte as literal text. A child killed inside an escape
  sequence (`ESC [ 3` with no final byte) left that fragment at the end of the buffer, and the exit
  flush stripped what it could and returned the rest verbatim. The exit flush now drops a trailing
  incomplete sequence instead of emitting its bytes; a raw (`stripAnsi: false`) read still returns
  them. Replies also carry `truncated: true` when the stream ended inside a character or sequence.
- `pty_read` lost a UTF-8 character cut by the end of the buffer. A read that reached the tail inside
  a multi-byte character decoded U+FFFD and moved the cursor past the fragment, so the next chunk
  decoded as garbage too. A live read now stops before that character and returns `incomplete: true`
  until its bytes arrive; after the child exits the fragment is flushed and reported as
  `truncated: true`, so a repeated read either advances or says why it cannot.
- `pty_read`'s `maxBytes` description now names both ways a read may exceed the bound: finishing one
  straddling UTF-8 character or escape sequence, and the 65536-byte ceiling flush when a sequence is
  still unfinished there. The overage is never more than 65536 bytes; `docs/GUIDE.md` says the same.

### Added

- `pty_read` and `pty_write` replies carry `incomplete` and `truncated` booleans, so a caller can
  tell a tail still waiting for bytes from one the child's exit cut off.

## [0.3.0] - 2026-11-01

### Added

- `pty_resize` changes the size of a running session's terminal, the one thing `pty_spawn`'s
  `cols`/`rows` could not reach: a full-screen program started at 80x24 used to stay there for the
  life of the session. `cols` and `rows` are integers 1-1000; give both, or give one and the other
  keeps the size in force. The size reaches the program itself — SIGWINCH on POSIX, a resize of the
  ConPTY on Windows — so a TUI redraws instead of drawing off the old edge. The reply is
  `{ok, cols, rows}` for the geometry now in force, which `pty_list` reports from then on. A call
  naming neither dimension is `invalid_args`; resizing a session whose program has already exited is
  `pty_resize_failed` rather than a crash, and a Windows resize requested before the terminal has
  produced its first byte is applied when it does.

## [0.2.1] - 2026-11-01

### Fixed

- `pty_read` ignored a small `maxBytes` on the first read of every session. A ConPTY opens with
  escape-only chunks, so the window began inside an unfinished escape sequence and the read widened to
  the rest of the buffer to decode it: `maxBytes: 7` could return the whole ring and move the cursor to
  its end. The widen now stops at the end of the one straddling sequence, and if that sequence does not
  finish within `maxBytes` + 65536 bytes the read flushes what it has and advances rather than widening
  further; a fragment frozen by a child's exit is flushed the same way. A read never returns more than
  `maxBytes` plus the bytes needed for one straddling character or sequence.

## [0.2.0] - 2026-11-01

### Added

- `pty_write` takes `waitMs`, `match`, `cursor`, `maxBytes` and `stripAnsi`, the same read options
  `pty_read` has. With `waitMs` above zero the reply is read in the same call and the payload grows
  the read fields (`data`, `cursor`, `exited`, `exitCode`, `dropped`, `matched`), so a prompt that
  answers a write no longer costs a second call. Without it the tool is unchanged.
- `pty_list` returns `description`, `args`, `cwd`, `cols` and `rows`, so a session can be recalled
  from the list alone. The spawn-time description existed only to make a later list readable and was
  not returned earlier.
- `pty_kill` returns `exited`, `exitCode` and `pid`, the exit state it confirmed after the request.
  A process that survives the attempt comes back as `ok: false` with a `pty_kill_failed` error naming
  the pid and the fallback to run, instead of an unconditional `ok: true`.

### Fixed

- A read that ended inside a multi-byte UTF-8 character returned U+FFFD and advanced the cursor into
  the character, so the rest of it decoded as garbage. Slices now end on a character boundary (a
  character wider than `maxBytes` is returned whole), and successive reads rebuild the exact bytes.
- A read that ended inside an ANSI escape sequence returned the raw head as text and the tail as
  literal characters on the next read. The unfinished sequence is now held back (the cursor stays on
  its first byte) until it arrives whole, widening the window rather than stalling when the sequence
  is longer than `maxBytes`; at end of output the tail is flushed instead of being stranded.
- `pty_spawn` refused a description that was not 5-10 words, which turned a memory aid into a hard
  gate. It is now optional, defaults to the title, and only a 200-character bound is enforced.

### Changed

- `pty_spawn`'s `description` is optional, and `pty_list` reads better because of it.

### Added

- `pty_read` takes `match`, a regular expression it waits for, and returns `matched`: the read returns
  once the text from the cursor matches, or reports `matched: false` when `waitMs` runs out or the
  session exits, so a non-zero `waitMs` is what makes it useful.
- `pty_list` is paged with `limit`/`offset` and returns `{sessions, total, nextOffset}`, so a session
  list longer than one page is still walkable and a lost session id is recoverable.
- Every tool declares MCP `annotations` (read-only, mutating, destructive) and an `outputSchema`, so a
  client can validate a result and judge a call before making it.

### Changed

- Windows: `pty_spawn` resolves a bare `command` through `PATH` x `PATHEXT` and runs a `.cmd`/`.bat`
  shim (`npm`, `npx`, `pnpm`, `yarn`, `tsc`) through `cmd /c`, because `CreateProcess` consults
  neither.
- `pty_read` waits for visible text instead of returning an escape-only chunk: the cursor and title
  sequences ConPTY emits ahead of any output no longer end a read early.
- Migrated to MCP TypeScript SDK v2 (`@modelcontextprotocol/server` 2.4.0).

## [0.1.0] - 2026-10-31

### Added

- `janua`: a stdio MCP server exposing persistent interactive terminals. Five tools: `pty_spawn`,
  `pty_write`, `pty_read`, `pty_kill`, `pty_list`. A PTY outlives a single command, so a program can
  be talked to across several tool calls: prompts, REPLs, and dev servers that need a restart rather
  than a relaunch.
- Per-session output ring buffer with monotonic byte cursors: a read continues where the last one
  stopped, and a cursor older than the 1 MiB window reports the bytes it lost in `dropped`.
- `pty_read` blocks with `waitMs` instead of being polled, and strips ANSI escape sequences by
  default, including ConPTY window titles that contain Windows paths.
- Typed tool failures instead of exceptions across the MCP boundary: `invalid_args`,
  `session_not_found`, `spawn_failed`, `pty_write_failed`, `too_many_sessions`.
- Guards: `cwd` must exist, `command` must not be empty, a 5-10 word `description` is required per
  session, and 16 concurrent sessions is the default cap.
- Every session is killed on server exit, `SIGINT` and `SIGTERM`, and on stdin close.
- Windows: taskkill-based tree termination, dead-pid guard before kill, and disposal of node-pty's
  console worker after a child exits so the server (and its tests) can shut down cleanly.
- `test/` covers spawn/read/list/kill, writing to a stdin-reading child, typed `session_not_found`,
  cursor/`maxBytes` continuity, and an end-to-end MCP handshake over stdio.
