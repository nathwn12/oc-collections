import { hostShell, createShell, type Shell } from "./shell.js"

export interface PresetRequires {
  binary: string
  minimumVersion: string
  hint: string
}

export interface Preset {
  id: string
  source: string
  version: string
  license: string
  entry: URL
  requires: PresetRequires
}

export interface PrerequisiteCheck {
  ok: boolean
  version?: string
  message: string
}

const RTK_HINT = [
  "install the rtk binary (>= 0.23.0):",
  "  winget install rtk-ai.rtk",
  "  brew install rtk",
  "  or download the GitHub release zip for your platform",
  'NOTE: the crates.io crate named "rtk" is a DIFFERENT project — do not `cargo install rtk`.',
].join("\n")

export const PRESETS: Record<string, Preset> = {
  rtk: {
    id: "rtk",
    source: "rtk-ai/rtk",
    version: "v0.50.0",
    license: "Apache-2.0",
    entry: new URL("../vendor/rtk.ts", import.meta.url),
    requires: {
      binary: "rtk",
      minimumVersion: "0.23.0",
      hint: RTK_HINT,
    },
  },
}

export function missingBinaryMessage(spec: Preset): string {
  return (
    `preset "${spec.id}" requires the "${spec.requires.binary}" binary ` +
    `(>= ${spec.requires.minimumVersion}), which was not found in PATH — ` +
    `the plugin will self-disable and rewrite nothing.` +
    `\n${spec.requires.hint}`
  )
}

export async function checkPrerequisite(
  spec: Preset,
  shell: Shell = hostShell() ?? createShell(),
): Promise<PrerequisiteCheck> {
  const binary = spec.requires.binary

  let preflightOk = true
  try {
    await shell`which ${binary}`.quiet()
  } catch {
    preflightOk = false
  }

  if (!preflightOk) {
    if (process.platform === "win32") {
      try {
        await shell`where ${binary}`.quiet()
        return {
          ok: false,
          message:
            `preset "${spec.id}" found "${binary}" on PATH, but the plugin's own preflight ` +
            `(\`which ${binary}\`) does not resolve here — the plugin will still self-disable. ` +
            `Put a POSIX \`which\` on PATH (Git for Windows ships one) or the plugin cannot run.`,
        }
      } catch {
      }
    }
    return { ok: false, message: missingBinaryMessage(spec) }
  }

  let version: string | undefined
  try {
    const result = await shell`${binary} --version`.quiet().nothrow()
    const text = result.stdout.trim()
    if (text) version = text
  } catch {
  }

  return {
    ok: true,
    version,
    message: `"${spec.requires.binary}" found in PATH${version ? ` (${version})` : ""}`,
  }
}
