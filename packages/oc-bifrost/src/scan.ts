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

export const MAX_SCAN_FILE_BYTES = 1024 * 1024

export interface ScanOptions {
  directory: string
  home?: string
  env?: Record<string, string | undefined>
}

const V1_SIGNATURES: readonly RegExp[] = [
  /export\s+(?:const|let|var)\s+[\w$]*[Pp]lugin\w*\s*(?::[^=]+)?=\s*(?:async\b|function\b|\()/,
  /export\s+(?:async\s+)?function\s+[\w$]*[Pp]lugin\b/,
  /export\s+default\s+async\s*(?:function\b|[(<])/,
  /module\.exports/,
]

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
    return { kind: "none" }
  }
  try {
    try {
      if (fs.fstatSync(fd).size > MAX_SCAN_FILE_BYTES) return { kind: "oversized" }
    } catch {
      return { kind: "none" }
    }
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
    return { kind: "none" }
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
    return { found: [], skippedOversized: [] }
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

export function strandedWarning(file: StrandedFile): string {
  const base = file.root === "project" ? "<project>/.opencode" : "<config>/opencode"
  return (
    `stranded V1 plugin file "${file.path}" will be hard-rejected by the V2 host before this bridge runs. ` +
    `Move it out of the discovery directory (e.g. ${base}/legacy/) and reference it from options.plugins instead.`
  )
}
