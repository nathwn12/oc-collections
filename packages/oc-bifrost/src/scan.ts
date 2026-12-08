/**
 * Stranded-V1-file detection.
 *
 * The single biggest trap in the wild: a V1 plugin file left in a plugin
 * *discovery* directory is hard-rejected by the V2 host BEFORE this bridge can
 * run, with a cryptic message. We cannot intercept the host's loader, so we
 * detect the shape and warn while there is still time to fix it.
 *
 * Discovery directory names are exactly `["plugin", "plugins"]` and the host
 * auto-loads bare `.ts`/`.js` FILES found there plus directories
 * (`packages/core/src/plugin/source-directory.ts:7,23-25`).
 *
 * The global config root is a MIRROR of the host's own XDG logic
 * (`packages/util/src/global-roots.ts:7`), not an advertised API. That is
 * acceptable for a WARNING and unacceptable for anything load-bearing: if the
 * host moves the root, the worst case is a missed warning, never a wrong mount.
 *
 * Detection is a cheap, conservative TEXT heuristic. We never import or execute
 * a scanned file, and we never throw or write: a false negative is fine, a
 * false positive is noise.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const DISCOVERY_DIR_NAMES = ["plugin", "plugins"] as const

export interface StrandedFile {
  path: string
  root: "project" | "global"
}

export interface ScanResult {
  files: StrandedFile[]
  skippedOversized: StrandedFile[]
}

// 1 MiB cap, enforced by the bounded read below: the V1 signatures live at
// a plugin's export, real plugin sources are KiB-scale, and this scan runs
// synchronously at setup over project-controlled directories, so one huge
// file must not stall startup. A missed warning on an oversized file is the
// acceptable false negative this module already tolerates.
export const MAX_SCAN_FILE_BYTES = 1024 * 1024

export interface ScanOptions {
  /** Project/session root (`ctx.location.directory`). */
  directory: string
  /** Home directory override; defaults to `os.homedir()`. */
  home?: string
  /** Environment override; defaults to `process.env`. */
  env?: Record<string, string | undefined>
}

/** Conservative V1-shaped source signatures. Deliberately narrow. */
const V1_SIGNATURES: readonly RegExp[] = [
  // `export const RtkOpenCodePlugin: Plugin = async ({ $ }) => {`
  // The `= async|function|(` tail is load-bearing: it separates a V1 *factory*
  // from a legitimate V2 object export, `export const FooPlugin = { id, setup }`,
  // which must NOT be flagged.
  /export\s+(?:const|let|var)\s+[\w$]*[Pp]lugin\w*\s*(?::[^=]+)?=\s*(?:async\b|function\b|\()/,
  // `export function FooPlugin(...)`
  /export\s+(?:async\s+)?function\s+[\w$]*[Pp]lugin\b/,
  // `export default async (input)` / `export default async ({ ... })`
  /export\s+default\s+async\s*(?:function\b|[(<])/,
  // CommonJS V1
  /module\.exports/,
]

/** True when the source looks like a V1-era plugin. */
export function looksLikeV1Plugin(source: string): boolean {
  return V1_SIGNATURES.some((pattern) => pattern.test(source))
}

type ReadOutcome =
  | { kind: "source"; source: string }
  | { kind: "oversized" }
  | { kind: "none" }

function readIfPluginSource(file: string): ReadOutcome {
  if (!file.endsWith(".ts") && !file.endsWith(".js")) return { kind: "none" }
  let fd: number
  try {
    fd = fs.openSync(file, "r")
  } catch {
    return { kind: "none" } // unreadable — report nothing, never throw
  }
  try {
    try {
      if (fs.fstatSync(fd).size > MAX_SCAN_FILE_BYTES) return { kind: "oversized" }
    } catch {
      return { kind: "none" } // unstatable — report nothing, never throw
    }
    // Bounded by construction, not by the fstat above: the loop never reads
    // past cap+1 bytes total, so a file that grows or is swapped after the
    // stat still cannot be read unboundedly into memory. (fs.readFileSync
    // maxLength was probed on Node v26 and silently ignored, so it cannot
    // carry this guarantee.)
    const buffer = Buffer.alloc(MAX_SCAN_FILE_BYTES + 1)
    let offset = 0
    while (offset < buffer.length) {
      const bytesRead = fs.readSync(fd, buffer, offset, buffer.length - offset, null)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    if (offset > MAX_SCAN_FILE_BYTES) return { kind: "oversized" }
    return { kind: "source", source: buffer.subarray(0, offset).toString("utf8") }
  } catch {
    return { kind: "none" } // unreadable — report nothing, never throw
  } finally {
    try {
      fs.closeSync(fd)
    } catch {}
  }
}

function scanDiscoveryDir(
  directory: string,
  rootName: "project" | "global",
): { found: StrandedFile[]; skippedOversized: StrandedFile[] } {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true })
  } catch {
    return { found: [], skippedOversized: [] } // missing or unreadable directory — nothing to report
  }

  const found: StrandedFile[] = []
  const skippedOversized: StrandedFile[] = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const file = path.join(directory, entry.name)
    const outcome = readIfPluginSource(file)
    if (outcome.kind === "oversized") skippedOversized.push({ path: file, root: rootName })
    else if (outcome.kind === "source" && looksLikeV1Plugin(outcome.source)) {
      found.push({ path: file, root: rootName })
    }
  }
  return { found, skippedOversized }
}

/** Scan the project and global discovery directories. Never throws. */
export function scanStrandedV1(options: ScanOptions): ScanResult {
  const env = options.env ?? process.env
  const home = options.home ?? os.homedir()
  const globalRoot = env.XDG_CONFIG_HOME
    ? path.join(env.XDG_CONFIG_HOME, "opencode")
    : path.join(home, ".config", "opencode")

  const bases: Array<{ base: string; root: "project" | "global" }> = [
    { base: path.join(options.directory, ".opencode"), root: "project" },
    { base: globalRoot, root: "global" },
  ]

  const scanned = bases.flatMap(({ base, root }) =>
    DISCOVERY_DIR_NAMES.flatMap((name) => scanDiscoveryDir(path.join(base, name), root)),
  )
  const byPath = (a: StrandedFile, b: StrandedFile): number =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0

  return {
    files: scanned.flatMap((s) => s.found).sort(byPath),
    skippedOversized: scanned.flatMap((s) => s.skippedOversized).sort(byPath),
  }
}

/** One actionable warning line for a stranded file. */
export function strandedWarning(file: StrandedFile): string {
  const base = file.root === "project" ? "<project>/.opencode" : "<config>/opencode"
  return (
    `stranded V1 plugin file "${file.path}" will be hard-rejected by the V2 host before this bridge runs. ` +
    `Move it out of the discovery directory (e.g. ${base}/legacy/) and reference it from options.plugins instead.`
  )
}
