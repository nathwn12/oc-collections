# janua guide

Four worked examples of a persistent terminal: restarting a dev server, answering an interactive
prompt, driving a REPL, and naming a session. The MCP server is these tools only; a command whose
output you want once belongs to the shell, or to the CLI `janua run` for a script. Tool calls are
shown as the arguments you pass and the result you get back; long outputs are abbreviated.

---

## 1. Restarting a dev server

The first spawn starts the server. Later calls do not start a second one: they write `Ctrl+C` into
the same session and start the command again inside the same shell, so the port is reused and the
environment is identical.

```jsonc
// pty_spawn - a shell, so the session survives the server dying
{
  "command": "cmd.exe",
  "args": ["/d", "/k"],
  "cwd": "<checkout>",
  "title": "site-dev",
  "description": "shell for the site dev server"
}
// -> {"sessionId":"6f1c...","pid":9032,"title":"site-dev"}
```

```jsonc
// pty_write - start it
{"sessionId":"6f1c...","data":"npm run dev"}
// -> {"ok":true}

// ...or write and read the first request log in one call
{"sessionId":"6f1c...","data":"npm run dev","waitMs":10000,"match":"Local:"}
// -> {"ok":true,"data":"\r\n> site@1.0.0 dev\r\n> vite\r\n\r\n  VITE v6.0.0  ready in 214 ms\r\n  ->  Local: http://localhost:5173/\r\n",
//     "cursor":118,"exited":false,"exitCode":null,"dropped":0,"matched":true}

// pty_read - the same wait on its own
{"sessionId":"6f1c...","cursor":0,"waitMs":10000}
// -> {"data":"\r\n> site@1.0.0 dev\r\n> vite\r\n\r\n  VITE v6.0.0  ready in 214 ms\r\n  ->  Local: http://localhost:5173/\r\n",
//     "cursor":118,"exited":false,"exitCode":null,"dropped":0,"matched":true}
```

Restart on the same session - `\u0003` is Ctrl+C, then the same command line:

```jsonc
{"sessionId":"6f1c...","data":"\u0003","newline":false}
{"sessionId":"6f1c...","data":"npm run dev"}

// pty_read from the last cursor shows only what happened since
{"sessionId":"6f1c...","cursor":118,"waitMs":10000}
// -> {"data":"^C\r\n> site@1.0.0 dev\r\n> vite\r\n\r\n  VITE v6.0.0  ready in 187 ms\r\n",
//     "cursor":231,"exited":false,"exitCode":null}
```

Kill it when the work is done. `cmd.exe /k` keeps the shell, so killing the session ends the shell
and the tree under it:

```jsonc
{"sessionId":"6f1c...","signal":"SIGTERM"}
// -> {"ok":true,"exited":true,"exitCode":null,"pid":9032}
```

`exited` is the state janua confirmed after the kill, not the request: a process that survives the
termination attempt comes back as `{"ok":false,"exited":false,"pid":9032,"error":"pty_kill_failed: ..."}`
with the fallback command to run.

**Why a shell here.** A session running `npm` directly dies when the server exits and cannot be
restarted in place. A shell session outlives its child, which is what a restart is.

**Running `npm` without a shell.** `pty_spawn` with `"command": "npm"` works too, for a one-shot
command rather than a server you restart: on Windows a bare name is resolved through `PATH` x
`PATHEXT`, and the `npm.cmd` batch shim it finds is started through `cmd /d /s /c`. The arguments
are quoted for that line, so `{"command":"npm","args":["run","build","--","--outDir","my dir"]}`
arrives as five arguments with the space intact.

**Too small for a full-screen program.** A TUI (a dashboard, a test runner's watch mode, `vim`)
draws at whatever size the terminal was when it started, and 80x24 is usually not it. Resize the
session instead of spawning a replacement, which would lose its state:

```jsonc
// pty_resize - the running program is told, not just janua's bookkeeping
{"sessionId":"6f1c...","cols":160,"rows":48}
// -> {"ok":true,"cols":160,"rows":48}

// One dimension is enough: rows stays where it was, and the reply says so
{"sessionId":"6f1c...","cols":120}
// -> {"ok":true,"cols":120,"rows":48}
```

`pty_list` reports the new geometry from then on, so a later call can recall it. Values are
integers 1-1000; a resize naming neither dimension is `invalid_args`, and one aimed at a program
that has already exited is `pty_resize_failed` — there is no terminal left to resize.

---

## 2. Answering an interactive prompt

An installer asks a question and exits if nobody answers. `pty_read` shows the question; `pty_write`
answers it. The newline default appends the carriage return the prompt is waiting for.

```jsonc
{"command":"npx","args":["-y","create-something@latest","my-app"],"cwd":"<projects>","description":"scaffold a new project"}
// -> {"sessionId":"b2a8...","pid":7744,"title":"npx"}

// On Windows npx is a .cmd shim: janua resolves it through PATH x PATHEXT and runs it through
// cmd /d /s /c, so the spawn above works without wrapping it in a shell yourself.

{"sessionId":"b2a8...","cursor":0,"waitMs":5000}
// -> {"data":"
//       Need to install the following packages:
//       create-something@1.4.0
//       Ok to proceed? (y) ",
//     "cursor":84,"exited":false,"exitCode":null,"dropped":0,"matched":true}

// Answer it and read what it prints next, in one call
{"sessionId":"b2a8...","data":"y","waitMs":10000,"match":"created"}
// -> {"ok":true,"data":"\r\n✔ Project created in <projects>\\my-app\r\n","cursor":137,
//     "exited":false,"exitCode":null,"dropped":0,"matched":true}

{"sessionId":"b2a8...","data":"","newline":true}  // bare Enter, when a default is offered
```

**Reading the menu.** Options separated by `(y/n)` or `[1] [2]` are answered by one keystroke, but
the program only sees it once Enter arrives - which is why `newline` defaults to true. For a
keystroke that must arrive alone (arrow keys, a TUI), pass `"newline": false`.

**If the answer was wrong,** the session is still alive: answer again rather than spawning another.
Use `pty_kill` only when the program is stuck in a state no input can leave.

---

## 3. Driving a REPL

A REPL keeps state between commands, which is exactly what a one-shot `node -e` cannot do. Keep the
cursor moving so each read shows only the new result.

```jsonc
{"command":"node","args":["--interactive"],"cwd":"<scratch>","title":"node-repl","description":"scratch REPL for quick checks"}
// -> {"sessionId":"c91d...","pid":3312,"title":"node-repl"}

{"sessionId":"c91d...","cursor":0,"waitMs":5000}
// -> {"data":"> ","cursor":2,"exited":false,"exitCode":null}

{"sessionId":"c91d...","data":"const xs = [1,2,3].map(n => n * 7)"}
{"sessionId":"c91d...","cursor":2,"waitMs":5000}
// -> {"data":"const xs = [1,2,3].map(n => n * 7)\r\nundefined\r\n> ","cursor":52,...}

{"sessionId":"c91d...","data":"xs"}
{"sessionId":"c91d...","cursor":52,"waitMs":5000}
// -> {"data":"xs\r\n[ 7, 14, 21 ]\r\n> ","cursor":76,...}
```

Note that `xs` still exists in the second command: that is the point of a session. A multi-line
construct (a `function`, an object literal, an `if` block) is entered one line at a time; the REPL
prints `... ` until it is complete.

End it with Ctrl+D (end of input) or kill the session:

```jsonc
{"sessionId":"c91d...","data":"\u0004","newline":false}
{"sessionId":"c91d...","cursor":76,"waitMs":5000}
// -> {"data":"","cursor":76,"exited":true,"exitCode":0}
```

---

## 4. Named sessions

Not every program needs a conversation. When a command is one-shot - it prints, exits, and nobody
answers it - run it in the shell. When a script needs to wait for a pattern, bound the time, or take
the result as JSON, use the CLI, which is not an MCP tool:

```bash
janua run -- npm test                              # output on stdout, exit code is the child's
janua run --json --match "failing" -- npm test     # the whole result, stopping at the first failure
janua run --timeout 30000 -- node slow.js          # 124 when the timeout wins
janua run --tty -- node --interactive              # a real terminal for a program that prompts
```

- `--json` prints `{data, exitCode, timedOut, matched, sessionId, name, cursor, dropped, bytes,
  truncated, durationMs}`. `--max-bytes` caps `data` only: the run keeps draining, so `bytes` counts
  everything produced and `truncated: true` says the reply was cut.
- A match or a timeout ends the run and kills the process tree, since a one-shot call has nobody left
  to answer a prompt. The CLI is one-shot end to end: nothing it started outlives the process.
- `--shell` hands the whole `command` string to `cmd.exe /d /s /c` (Windows) or `/bin/sh -c` (POSIX),
  so quote it: `janua run --shell -- "npm run build | tail -5"`.

Where a session will be talked to more than once, give it a name. Every `sessionId` input accepts the
name, and a spawn with a name that is already live returns that session instead of starting a second
copy:

```jsonc
{"command":"node","args":["--interactive"],"name":"scratch-repl","title":"scratch-repl","description":"scratch REPL for quick checks"}
// -> {"sessionId":"c91d...","pid":3312,"title":"scratch-repl","name":"scratch-repl","reused":false}

{"sessionId":"scratch-repl","data":"const answer = 42"}
{"sessionId":"scratch-repl","data":"answer"}
// -> ...the REPL answers by name, exactly as it would by id...
```

A second spawn with `"name":"scratch-repl"` returns `reused: true` and the same id and pid.
`"reuse": false` makes it `invalid_args` with `name_taken` instead. When the program exits the name
is free for the next spawn; the old session stays readable under its id with `name: null` in
`pty_list`. The CLI `run` never reuses a live name, because a one-shot call that attached itself to
someone else's terminal would be a surprise.

The CLI is one-shot: the session it starts ends with its process, so a name it reports in `--json`
cannot be addressed again afterwards. The MCP server is where a session outlives one call.

---

## Configure it

No config file. `JANUA_HOME`, `JANUA_MAX_SESSIONS` and `JANUA_MAX_BUFFER_BYTES` change the defaults. The README Configure it table lists each default and effect.

## Upgrade

`janua upgrade` replaces the command layer without replacing a running one:

```bash
janua upgrade            # newest published version
janua upgrade 0.3.1      # one specific version
```

It runs `npm install --prefix <home>/versions/<version> @nathwn12/janua@<version>` into a fresh
directory, then asks that copy to prove itself: `--version` must answer with the version that was
installed, and `janua run -- node -e "process.stdout.write('UPGRADE_OK')"` from that copy must come
back with the marker. Only then is `current.json` replaced, by writing a temp file and renaming it, so
a failure at any earlier point leaves the old pointer byte-identical. The receipt says what happened:

```text
janua upgrade: 0.3.1 -> 0.4.0
  home:     <JANUA_HOME>
  staged:   versions/0.4.0
  verified: --version 0.4.0, run UPGRADE_OK
  switched: current.json -> 0.4.0
  kept:     versions/0.3.1
restart the MCP client to load 0.4.0
```

`JANUA_HOME` decides where `versions/` and `current.json` live: `%LOCALAPPDATA%\janua` on Windows,
`${XDG_DATA_HOME:-~/.local/share}/janua` elsewhere. Each `versions/<version>` is a complete npm
prefix, with the package under `node_modules/@nathwn12/janua` and its dependencies beside it, moved
into place in one rename after the candidate answers from the staged copy and again from its final
path. One directory per version means the old one is kept, and a failed candidate is a directory you
can throw away.

An upgrade never touches a process that is already running. The client you have open keeps talking to
the version it started; the new one takes effect on its next start, so restart the client. To go back,
run `janua upgrade 0.3.1` (or edit `current.json` to name `0.3.1`); the kept directory answers for
itself again, so a rollback needs no download.

Two upgrades at once would race on the same pointer, so one takes the `upgrade.lock` directory and any
other is refused with `upgrade_in_progress` instead of waiting. Only the upgrade that took the lock
removes it, so a killed upgrade leaves the lock behind, and what is current depends on how far it got:
a kill before the pointer write leaves the old version current, and a kill after the pointer write
leaves the new version current, since it is verified before the pointer moves. In both cases the next
attempt refuses and says to delete the lock once you have confirmed no `janua upgrade` is running.

---

## Rules of thumb

- One session per long-lived thing. Spawn once, talk many times, kill once. A command whose output
  you want once is the shell, or the CLI `janua run`, not a spawn and a read.
- Give a session a `name` when you expect to address it again; every `sessionId` input takes it, and
  a repeated spawn with that name returns the same session instead of a second program.
- Always pass the `cursor` a read returned. Reading from 0 again re-delivers everything still
  buffered, which is useful for a full dump and wasteful for a diff.
- `maxBytes` bounds the returned `data`. A read may exceed it by the bytes needed to finish the one
  UTF-8 character or escape sequence that straddles the end, and it stops widening at `maxBytes` +
  65536 bytes: if an escape sequence is still unfinished there, the whole 65536-byte overage is
  returned as literal text and the cursor advances. The overage is never more than 65536 bytes.
- `incomplete: true` means the bytes at the returned `cursor` end inside a UTF-8 character still in
  flight: wait for more output and read again from that cursor. `truncated: true` means the child
  exited inside a character or escape sequence, so the rest can never arrive.
- `waitMs` beats sleeping between reads: it returns the moment output arrives.
- Keep `description` meaningful (5-10 words is a good length; it is optional and defaults to the
  title). `pty_list` returns it with `args`, `cwd`, `cols` and `rows`, so a list of sessions reads
  as a list of jobs rather than a list of pids.
- A full-screen program keeps the geometry it was spawned with: `pty_resize` changes the size of a
  running session, and `pty_list` reports it afterwards. Resize the session rather than respawning
  it and losing its state.
- Kill what you started. A session lives until it exits or the server does.
- 32 sessions is the default cap; `too_many_sessions` means kill one first.

## Troubleshooting

No separate troubleshooting applies. The Rules of thumb above cover the common failures.

## Limitations

The operative limits are the session cap and buffer limits in Rules of thumb above.

## Links

- [npm](https://www.npmjs.com/package/@nathwn12/janua)
- [Package source](https://github.com/nathwn12/oc-collections/tree/main/packages/janua)
- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/janua/docs/GUIDE.md)
- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Releases](https://github.com/nathwn12/oc-collections/releases)
- [MIT licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)
