<p align="center"><img src="assets/icon.svg" width="120" alt="janua icon" /></p>
<h1 align="center">@nathwn12/janua</h1>
<p align="center"><strong>Persistent interactive terminals for agents: spawn once, then write and read across calls.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@nathwn12/janua"><img src="https://img.shields.io/npm/v/@nathwn12%2Fjanua" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/platform-windows--macos--linux-2b3137" alt="Windows, macOS, Linux" />
  <img src="https://img.shields.io/badge/tools-10-brightgreen" alt="10 tools" />
  <a href="https://github.com/nathwn12/oc-collections/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT licence" /></a>
</p>

## Install

Add the MCP server with the official OpenCode command, then restart your client:

```sh
opencode mcp add janua -- npx -y @nathwn12/janua
```

Add `--global` to write the server into your global config instead of the project config. For a remote server, use `--url <url>` instead of a command.

### Wire it yourself

Add the server block to `~/.config/opencode/opencode.jsonc` yourself:

```json
{"mcp":{"servers":{"janua":{"type":"local","command":["npx","-y","@nathwn12/janua"]}}}}
```

### Offline or pinned

For the `janua run` CLI without an MCP client, install the package with `npm i @nathwn12/janua`. Pass a version to `janua upgrade` to pin one.

## Use it

Start a session, write to it, and read the answer in later calls:

1. `pty_spawn` with `{"command":"node","args":["--interactive"],"name":"scratch-repl","title":"scratch-repl"}` returns `{"sessionId":"c91d...","pid":3312,"reused":false}`.
2. `pty_write` with `{"sessionId":"scratch-repl","data":"const answer = 42"}` sends the line.
3. `pty_read` with `{"sessionId":"scratch-repl","cursor":0,"waitMs":1000}` returns the new output.
4. `pty_kill` with `{"sessionId":"scratch-repl"}` ends it.

A shipped MCP skill (`skills/terminals/SKILL.md`) teaches the same flow when your client loads skills.

For one-shot work, use `janua run -- node -v`, `janua run --json --match "FAIL|failing" -- npm test`, `janua run --timeout 30000 -- node slow.js` or `janua run --tty -- node --interactive`. `run` writes stdout with no added newline and exits with the child's code. A match or timeout kills the process tree; `--tty` uses a real PTY and pipes are the default.

There is no config file; the client block above is the whole setup. These environment variables change the defaults:

| Variable | Default | Effect |
| --- | --- | --- |
| `JANUA_HOME` | per-user data dir | Where installed versions and `current.json` live. |
| `JANUA_MAX_SESSIONS` | 32 | Concurrent session cap. |
| `JANUA_MAX_BUFFER_BYTES` | 1 MiB | Retained output per session. |

`janua upgrade` installs a new version beside the running one, verifies it, then moves the pointer. Automated tests cover the package; the [guide](https://github.com/nathwn12/oc-collections/blob/main/packages/janua/docs/GUIDE.md) has the full command set.

## Tools

The ten tools are the six terminal tools `pty_spawn`, `pty_write`, `pty_read`, `pty_resize`, `pty_kill` and `pty_list`, plus the MCP gateway tools `mcp_start`, `mcp_list`, `mcp_call` and `mcp_stop`, which mount any stdio MCP server at runtime under a name and forward tool calls to it. Pass a session id or a chosen name to any terminal tool. A spawn that reuses a live name returns that session with `reused: true` instead of starting a second copy.

## Requirements

- Node `^22.23.4 || ^24.22.1 || >=26.12.1`.
- An MCP client that speaks stdio, or a shell for the `janua run` CLI.
- Windows, Linux or macOS. Windows uses ConPTY; a bare command name is resolved through `PATH` x `PATHEXT`.

## Status

**Active** — maintained, issues welcome.

## Links

- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Releases](https://github.com/nathwn12/oc-collections/releases)
- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/janua/docs/GUIDE.md)
- [Licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)