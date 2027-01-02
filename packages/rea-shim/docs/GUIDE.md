<h1 align="center">rea-shim guide</h1>

## One command

`npx -y rea-shim@latest`

With no argument the launcher runs in bare mode: it resolves the pinned upstream with npx and hands stdio to it. `--mcp` is an alias for the same path. The mode words `pin` and `bare` (and the legacy alias `@pin`) are accepted anywhere in the argument list and stripped before the child (see [Modes](#modes) and [Pinned mode](#pinned-mode)). `--version` prints the shim version, `--help` prints the short usage, and `--doctor` prints a read-only diagnostic.

## Modes

Mode tokens are exact, case-sensitive, and stripped from argv before the child process. Repeats are idempotent (`pin pin`); `pin` with `bare` is a hard error: exit 1, stderr `rea-shim: conflicting mode tokens: pin and bare`. Prefix and suffix forms (`--pin`, `@PIN`, `x@pin`, `pinner`) are not mode tokens and stay unknown arguments.

| Token | Mode | Behaviour | Stderr |
| --- | --- | --- | --- |
| `bare` (default) | bare | Resolve the pinned `rea-agents@7.2.0` with npx, every launch. | `rea-shim: bare: rea-agents@7.2.0 (registry checked at launch)` |
| `pin`, `@pin` | pin | Soft lock: pause the update checker, run the exact pinned version already installed. | `rea-shim: pinned: rea-agents@<version> (update check skipped)` |

## What it does

- Resolves the official pinned `rea-agents@7.2.0` with npx at run time. The pin was verified against the npm registry and the `mcp.json` shipped by morluto/rea; no archive hash or vendor download lives in this package.
- Starts `cmd.exe /d /c npx -y rea-agents@7.2.0 mcp` on Windows and `npx -y rea-agents@7.2.0 mcp` elsewhere. The child owns stdout, which carries JSON-RPC frames only; shim diagnostics go to stderr, and the child's exit code is forwarded; if the child terminates by signal, the shim exits 1 and does not pass the raw signal on.
- Does not install or configure a native analysis engine. Ghidra, Hopper, IDA and Kuna are upstream's own provider setup (`npx rea-agents setup`); static JavaScript and .NET inspection need no engine.

## Why the shim

The shim is not a second MCP server. It is a version pin and a start diagnostic in front of the same upstream command you can run directly. What differs:

| Question | Direct: `npx -y rea-agents@7.2.0 mcp` in each client config | `rea-shim@latest` |
| --- | --- | --- |
| Upstream version | Whatever each client config says. Configs drift apart. | One pin (`7.2.0`) in `bin/rea-shim.js` for every install. |
| Moving upstream | Edit every client config by hand. | One reviewed shim release moves the pin. The weekly upstream-watch workflow opens a bump PR when npm moves; it publishes nothing. |
| Start failure | Only the client's error text. | Stderr trace names the child command. `--doctor` prints the exact child command, exits 0, downloads nothing. |
| Windows start | Depends on the client resolving `npx.cmd`. | The shim spawns the child through `ComSpec` (`cmd.exe /d /c ...`). |
| Exit status | Client sees the child exit directly. | Child exit code forwarded. If the child terminates by signal, the shim exits 1. |
| stdout | Upstream JSON-RPC frames only. | Same. The shim writes no stdout on the run path. |
| Native engines | Upstream's own setup. Nothing added. | Same. Nothing added. |
| Cost | No extra hop. | One extra builtins-only Node hop. No dependency, install hook or config file; `pin` mode reads the existing npx cache and writes nothing. |

## The stdio entry

| Host | Child command |
| --- | --- |
| Windows | `cmd.exe /d /c npx -y rea-agents@7.2.0 mcp` |
| macOS / Linux | `npx -y rea-agents@7.2.0 mcp` |

The child is the MCP endpoint. stdout belongs to its JSON-RPC frames, one per line: the shim writes no stdout on the run path. Progress and failures go to stderr. The child's exit code is forwarded; if the child terminates by signal, the shim exits 1. There is no shim-owned protocol parsing, no session state and no target analysis.

## What is pinned

| Fact | Value |
| --- | --- |
| Package | `rea-agents` (morluto/rea) |
| Version | `7.2.0` |
| Entry | `npx -y rea-agents@7.2.0 mcp` |
| Provenance | npm registry `rea-agents@7.2.0` and the `mcp.json` shipped at [morluto/rea](https://github.com/morluto/rea) |

The pin is a plain version constant in `bin/rea-shim.js`. Integrity comes from the published npm artifact under that exact version, not from a shim-held archive hash. The default bare path is resolved by npx; there is no shim-held cache, marker or version table. `pin` mode only reads an already-installed copy from the npx cache and writes nothing. `--doctor` prints the exact child command for inspection.

## Configure it

There is no config file and no settings key. The pin and the child command are constants in `bin/rea-shim.js`.

## Dependencies

The shim resolves the pinned upstream with npx when the command runs; it ships no runtime dependency and no install hook. A controlled run against upstream 7.1.0 on 2026-12-11 returned `serverInfo {"name":"rea","version":"7.1.0"}`, protocol `2025-06-18`, 285 tools and exit 0; the pin has since moved to 7.2.0 by registry metadata and the upstream watch, so re-run the live handshake before claiming 7.2.0 runtime results. Native analysis providers are configured through upstream `npx rea-agents setup`, and static JavaScript/.NET inspection needs no engine. The legacy `--mcp` flag was accepted by upstream 7.1.0; `mcp` is the documented entry. Upstream 7.1.0 declares the same Node range (`^22.23.4 || ^24.22.1 || >=26.12.1`) as this package (npm registry, checked 2026-12-11).

## Pinned mode

Pass `pin` or its alias `@pin` anywhere in the argument list to stop resolving through npx:

```sh
npx -y rea-shim@latest pin
```

Pinned mode makes no network request. It looks for the exact pinned `rea-agents@7.2.0` already installed under, in order:

1. `REA_SHIM_NPX_CACHE` — delimiter-separated cache roots (a test seam; when set these roots are the only ones searched),
2. `%LOCALAPPDATA%\npm-cache` (the root itself or its `_npx` child),
3. `%USERPROFILE%/.npm` (likewise),
4. the root reported by `npm config get cache`, a local command with no network access, run only when the earlier roots find nothing.

Each `<root>` and `<root>/_npx` entry's `node_modules/rea-agents/package.json` is parsed; entries named `rea-agents` with a valid version string and an existing `bin` file are candidates, and only an entry whose version is exactly `7.2.0` qualifies — a cached newer or older version misses against the pin. The chosen install is run directly as `node <bin> mcp` with no npx and no mode token in the child arguments, and one stderr line names it:

```text
rea-shim: pinned: rea-agents@<version> (update check skipped)
```

If the exact pin is not installed locally, the launcher retries the normal npx path exactly once with `npm_config_offline=true`, so it fails fast instead of downloading:

```text
rea-shim: pinned: no cached rea-agents; retrying once with npm_config_offline=true (no download)
rea-shim: pinned: rea-agents@7.2.0 (installed on first use; update check skipped)
```

`pin` and `@pin` are stripped and never reach the child. `--help`, `-h`, `--version` and `--doctor` behave as before and simply ignore them; `--doctor` still reports the npx child and adds read-only lines describing the cached pin and pin mode.

## Multi-client configs

Every client below starts the same stdio server. Only the file and the top-level key differ. Each block is complete; copy it as-is.

### Claude Code

Project `.mcp.json`, or `~/.claude.json`:

```json
{
  "mcpServers": {
    "rea": {
      "command": "npx",
      "args": ["-y", "rea-shim@latest"]
    }
  }
}
```

### Claude Desktop

`claude_desktop_config.json`: the same block:

```json
{
  "mcpServers": {
    "rea": {
      "command": "npx",
      "args": ["-y", "rea-shim@latest"]
    }
  }
}
```

### Cursor

`~/.cursor/mcp.json`: the same block:

```json
{
  "mcpServers": {
    "rea": {
      "command": "npx",
      "args": ["-y", "rea-shim@latest"]
    }
  }
}
```

### VS Code

`.vscode/mcp.json`. VS Code uses `servers`, not `mcpServers`:

```json
{
  "servers": {
    "rea": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "rea-shim@latest"]
    }
  }
}
```

Windows note: a GUI client that cannot resolve `npx.cmd` needs the `cmd` wrapper. Use `"command": "cmd"` with `"args": ["/c", "npx", "-y", "rea-shim@latest"]` (VS Code keeps `"type": "stdio"`).

## First investigation, worked example

Static JavaScript needs no engine. Set the target path and paste this prompt into your client:

```text
Use the rea MCP server for a first static pass over C:\targets\widget.bundle.js. Do not install or start any analysis engine.
1. Run analyze_web_bundle on the file. List entry modules, outbound endpoints (URL and method), and embedded secrets by type and location. Redact secret values.
2. Find the function that sends the sign-in request. Run trace_javascript_semantics on it. Report inputs, outputs, and branch conditions in plain words.
3. Run inspect_api_contract on each endpoint from step 1.
Report file and offset evidence for each claim. Stop after the inventory; do not rebuild or patch the bundle.
```

For a .NET assembly, use the managed inspectors (`inspect_managed_artifact`, then `inspect_managed_members`) and keep the same prompt shape. Both paths are static; neither needs Ghidra, Hopper, IDA or Kuna.

## Diagnostics

`npx -y rea-shim@latest --doctor` prints the Node version, the pinned upstream, the exact child command and the transport contract, plus read-only lines for the cached pin and pin mode. It is read-only: it creates no directory and downloads nothing.

The report includes:

- the Node version,
- the pinned upstream and its provenance,
- the resolved child command,
- the transport contract,
- the cached pinned candidate, when the exact pin is already installed locally,
- the mode line (`bare` default, `pin` available).

It writes only to stdout, exits 0, creates no directory and downloads nothing. A start failure is different: it writes `rea-shim: cannot start child: ...` to stderr, leaves stdout empty and exits 1.

## Recovery

A missing or broken npx, an unsupported Node release or an upstream start failure is reported on stderr with status 1 or the child's own status; stdout stays a clean JSON-RPC channel. Correct the runtime, then rerun the same command. Upstream setup and provider configuration are documented at morluto/rea; this shim does not repair them.

## Boundaries

No upstream code in the tarball, no install-time script, no dependency, no download or persistence by the shim, no settings file, no `PATH` edit, no service, no shortcut and no background updater. Upgrades are tied to a shim release that moves the pin.

No administrator prompt, no scheduled task, no Start Menu or registry entry and no client configuration. The shim does not install a target, an analysis engine or a package. Upgrades move the pin in a reviewed shim release.

## Verification

`npm test` is an offline contract suite: a stub npx first on `PATH` drives the real CLI through `initialize` and tools/list and asserts stdout purity, byte-identical passthrough, exit-code forwarding, a read-only doctor and the absence of Craft Anything behavior. `npm run check` syntax-checks the shipped source. A historical controlled real-upstream handshake through the shim on 2026-12-11 (then pinned `rea-agents@7.1.0`) returned `serverInfo {"name":"rea","version":"7.1.0"}`, protocol `2025-06-18`, 285 tools and exit 0; the token-free transcript is kept with the release evidence. The independent gate is recorded outside the package; a contract-suite pass is not a claim about any analysis target.

## History

Versions 0.3.0 through 0.4.2 installed Craft Anything instead of serving REA. This restore returns the package to its original morluto/rea purpose; the released changelog entries are kept intact, including the Craft Anything ones. Version 0.5.1 aligned the package with OpenCode v2 conventions and 0.5.2 refreshed the npm-facing README; the release lane derived both versions from tags (see the changelog root-cause note).

## Links

- [npm](https://www.npmjs.com/package/rea-shim)
- [Package source](https://github.com/nathwn12/oc-collections/tree/main/packages/rea-shim)
- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/rea-shim/docs/GUIDE.md)
- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Releases](https://github.com/nathwn12/oc-collections/releases)
- [REA upstream](https://github.com/morluto/rea)
- [MIT licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)
