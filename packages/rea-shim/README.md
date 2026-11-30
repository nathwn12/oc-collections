<p align="center"><img src="https://raw.githubusercontent.com/nathwn12/oc-collections/main/packages/rea-shim/assets/icon.svg" width="120" height="120" alt="rea-shim icon" /></p>
<h1 align="center">rea-shim</h1>

<p align="center"><strong>Unofficial one-line MCP launcher for REA ([morluto/rea](https://github.com/morluto/rea)). No upstream code and no install hook: the official pinned agent is resolved by npx at run time.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/rea-shim"><img src="https://img.shields.io/npm/v/rea-shim" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/platform-windows%20%7C%20macOS%20%7C%20linux-2b3137" alt="Windows, macOS, Linux" />
  <a href="https://github.com/nathwn12/oc-collections/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT licence" /></a>
</p>

## Run

`npx -y rea-shim@latest`

With no argument the launcher resolves `rea-agents@7.0.0` with npx and serves it as a stdio JSON-RPC server. `--mcp` is accepted as an alias for the same entry. `--doctor` prints a read-only diagnostic; `--version` and `--help` print the version and usage.

## MCP client

Add the server with the official OpenCode command, then restart your client:

`opencode mcp add rea -- npx -y rea-shim@latest`

Add `--global` to write the server into your global config instead of the project config. Or add the block yourself:

```json
{
  "mcp": {
    "servers": {
      "rea": {
        "type": "local",
        "command": ["npx", "-y", "rea-shim@latest"]
      }
    }
  }
}
```

Config file: `%USERPROFILE%\.config\opencode\opencode.jsonc` on Windows or `~/.config/opencode/opencode.jsonc` on macOS/Linux. OpenCode also substitutes `{env:USERPROFILE}` (Windows) and `{env:HOME}` (macOS/Linux) in config strings.

## What it does

- Resolves the official pinned `rea-agents@7.0.0` with npx at run time. The pin was verified against the npm registry and the `mcp.json` shipped by morluto/rea; no archive hash or vendor download lives in this package.
- Starts `cmd.exe /d /c npx -y rea-agents@7.0.0 mcp` on Windows and `npx -y rea-agents@7.0.0 mcp` elsewhere. The child owns stdout, which carries JSON-RPC frames only; shim diagnostics go to stderr, and the child's exit code or signal is forwarded.
- Does not install or configure a native analysis engine. Ghidra, Hopper, IDA and Kuna are upstream's own provider setup (`npx rea-agents setup`); static JavaScript and .NET inspection need no engine.

## Boundaries

No upstream code in the tarball, no install-time script, no dependency, no download or persistence by the shim, no settings file, no `PATH` edit, no service, no shortcut and no background updater. Upgrades are tied to a shim release that moves the pin.

## Requirements

- Node matching the range in the package manifest (the same range upstream declares).
- Windows, macOS or Linux, as supported by REA. No local Ghidra or JDK is needed just to start the MCP server. Deep native analysis needs a provider configured in REA.

## Diagnostics

`npx -y rea-shim@latest --doctor` prints the Node version, the pinned upstream, the exact child command and the transport contract. It is read-only: it creates no directory and downloads nothing.

## Status

Restored to the original morluto/rea stdio entry; the release lane derives the next version from this commit.

## History

Versions 0.3.0 through 0.4.2 installed Craft Anything instead of serving REA. This restore returns the package to its original morluto/rea purpose; the released changelog entries are kept intact, including the Craft Anything ones.

## Links

- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Releases](https://github.com/nathwn12/oc-collections/releases)
- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/rea-shim/docs/GUIDE.md)
- [REA upstream](https://github.com/morluto/rea)
- [MIT licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)
