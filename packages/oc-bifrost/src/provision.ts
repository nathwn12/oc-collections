import { spawnSync } from "node:child_process"
import fs from "node:fs"
import { isBuiltin } from "node:module"
import os from "node:os"
import path from "node:path"

export interface ProvisionAction {
  package: string
  source: "host" | "npm" | "skip"
  target: string
  bytes?: number
}

export const NPM_INSTALL_TIMEOUT_MS = 300_000

export const NPM_INSTALL_MAX_BUFFER = 10 * 1024 * 1024

export interface ProvisionReport {
  actions: ProvisionAction[]
  refused: string[]
  npmError?: string
}

interface Manifest {
  declared: string[]
  entry?: string
}

function depDestination(treeDir: string, name: string): string {
  return path.join(treeDir, "node_modules", ...name.split("/"))
}

const PACKAGE_NAME_PATTERN = /^(@[A-Za-z0-9._-]+\/)?[A-Za-z0-9._-]+$/

function isValidPackageName(name: string): boolean {
  return PACKAGE_NAME_PATTERN.test(name)
}

function sanitizeName(name: string): string {
  const escaped = name.replace(/[\u0000-\u001f\u007f\u0080-\u009f]/g, (c) =>
    `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  )
  return escaped.length > 200 ? `${escaped.slice(0, 200)}...(truncated)` : escaped
}

function nodeModulesRoot(treeDir: string): string {
  return path.join(treeDir, "node_modules")
}

function safeDestination(treeDir: string, name: string): string | null {
  const dest = depDestination(treeDir, name)
  const rel = path.relative(nodeModulesRoot(treeDir), dest)
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return null
  return dest
}

function pathExists(p: string): boolean {
  try {
    fs.lstatSync(p)
    return true
  } catch {
    return false
  }
}

function isRealDirectory(p: string): boolean {
  let stats: fs.Stats
  try {
    stats = fs.lstatSync(p)
  } catch {
    return false
  }
  if (stats.isSymbolicLink()) return false
  return stats.isDirectory()
}

function isRegularFile(p: string): boolean {
  let stats: fs.Stats
  try {
    stats = fs.lstatSync(p)
  } catch {
    return false
  }
  return stats.isFile()
}

function stripDotSlash(p: string): string {
  return p.startsWith("./") ? p.slice(2) : p
}

function entryField(record: Record<string, unknown>): string | undefined {
  const exportsValue = record.exports
  if (typeof exportsValue === "string") return stripDotSlash(exportsValue)
  if (exportsValue !== null && typeof exportsValue === "object") {
    const exp = exportsValue as Record<string, unknown>
    const dot = exp["."]
    if (typeof dot === "string") return stripDotSlash(dot)
    if (dot !== null && typeof dot === "object") {
      const d = dot as Record<string, unknown>
      for (const key of ["import", "default", "require"]) {
        const value = d[key]
        if (typeof value === "string") return stripDotSlash(value)
      }
    }
  }
  if (typeof record.module === "string") return stripDotSlash(record.module)
  if (typeof record.main === "string") return stripDotSlash(record.main)
  return undefined
}

function readManifest(treeDir: string): Manifest | null {
  const manifestPath = path.join(treeDir, "package.json")
  let raw: string
  try {
    raw = fs.readFileSync(manifestPath, "utf8")
  } catch {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== "object") return null
  const record = parsed as Record<string, unknown>
  const declared: string[] = []
  for (const field of ["dependencies", "peerDependencies"] as const) {
    const value = record[field]
    if (value !== null && typeof value === "object") {
      for (const key of Object.keys(value as Record<string, unknown>)) {
        if (!declared.includes(key)) declared.push(key)
      }
    }
  }
  return { declared, entry: entryField(record) }
}

function findEntryFile(treeDir: string): string | null {
  const candidates: string[] = []
  try {
    const raw = fs.readFileSync(path.join(treeDir, "package.json"), "utf8")
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const entry = entryField(parsed)
    if (entry !== undefined) candidates.push(entry)
  } catch {
  }
  candidates.push("index.ts", "index.tsx", "index.mjs", "index.js", "plugin.ts", "plugin.js")
  for (const candidate of candidates) {
    const resolved = path.resolve(treeDir, candidate)
    const rel = path.relative(treeDir, resolved)
    if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) continue
    if (isRegularFile(resolved)) return resolved
  }
  return null
}

const STATIC_IMPORT_PATTERN = /(?:\bimport\b|\bexport\b)\s*(?:[^"'\n]*?\s+from\s+)?["']([^"']+)["']/g

function isBareSpecifier(spec: string): boolean {
  if (spec === "") return false
  if (spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("\\")) return false
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(spec)) return false
  return true
}

function packageRoot(spec: string): string {
  const parts = spec.split("/")
  if (spec.startsWith("@") && parts.length >= 2) return `${parts[0]}/${parts[1]}`
  return parts[0] ?? spec
}

function staticBareImports(filePath: string): string[] {
  let content: string
  try {
    content = fs.readFileSync(filePath, "utf8")
  } catch {
    return []
  }
  const result: string[] = []
  for (const match of content.matchAll(STATIC_IMPORT_PATTERN)) {
    const spec = match[1]
    if (spec !== undefined && isBareSpecifier(spec) && !result.includes(spec)) result.push(spec)
  }
  return result
}

function resolvableInTree(treeDir: string, spec: string): boolean {
  const root = packageRoot(spec)
  if (isBuiltin(root) || isBuiltin(root.replace(/^node:/, ""))) return true
  return fs.existsSync(path.join(treeDir, "node_modules", root))
}

interface NpmCacheOwner {
  root: string
  version: string
}

function resolveFromHostStores(stores: readonly string[], name: string): string | null {
  for (const store of stores) {
    const found = resolveFromStore(store, name)
    if (found !== null) return found
  }
  return null
}

function resolveFromStore(store: string, name: string): string | null {
  for (const candidate of [path.join(store, name), path.join(store, "node_modules", name)]) {
    if (isRealDirectory(candidate)) return candidate
  }
  return resolveFromNpmCache(store, name)
}

function npmCacheOwners(store: string): NpmCacheOwner[] {
  const owners: NpmCacheOwner[] = []
  const consider = (root: string, dirName: string): void => {
    const at = dirName.indexOf("@")
    if (at <= 0) return
    owners.push({ root, version: dirName.slice(at + 1) })
  }
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(store, { withFileTypes: true })
  } catch {
    return owners
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const entryPath = path.join(store, entry.name)
    if (entry.name.startsWith("@")) {
      let children: fs.Dirent[]
      try {
        children = fs.readdirSync(entryPath, { withFileTypes: true })
      } catch {
        continue
      }
      for (const child of children) {
        if (child.isDirectory()) consider(path.join(entryPath, child.name), child.name)
      }
    } else {
      consider(entryPath, entry.name)
    }
  }
  return owners.sort(compareOwnersDesc)
}

function compareOwnersDesc(a: NpmCacheOwner, b: NpmCacheOwner): number {
  const aNumeric = isNumericVersion(a.version)
  const bNumeric = isNumericVersion(b.version)
  if (aNumeric && bNumeric) return compareVersionsDesc(a.version, b.version)
  if (aNumeric !== bNumeric) return aNumeric ? -1 : 1
  if (a.version === b.version) return 0
  return a.version < b.version ? -1 : 1
}

function resolveFromNpmCache(store: string, name: string): string | null {
  const segments = name.split("/")
  for (const owner of npmCacheOwners(store)) {
    let cacheIds: fs.Dirent[]
    try {
      cacheIds = fs.readdirSync(owner.root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const cacheId of cacheIds) {
      if (!cacheId.isDirectory()) continue
      const candidate = path.join(owner.root, cacheId.name, "node_modules", ...segments)
      if (isRealDirectory(candidate)) return candidate
    }
  }
  return null
}

function isNumericVersion(version: string): boolean {
  return /^[0-9]/.test(version)
}

function compareVersionsDesc(a: string, b: string): number {
  const pa = a.split(".")
  const pb = b.split(".")
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const as = pa[i] ?? ""
    const bs = pb[i] ?? ""
    const an = Number(as)
    const bn = Number(bs)
    if (as !== "" && bs !== "" && Number.isFinite(an) && Number.isFinite(bn) && an !== bn) {
      return bn - an
    }
    if (as !== bs) return bs < as ? -1 : 1
  }
  return 0
}

function linkIntoTree(source: string, dest: string): boolean {
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.symlinkSync(source, dest, "junction")
    return true
  } catch {
    return false
  }
}

function npmCliEntry(): string | undefined {
  const candidates: string[] = []
  if (process.env.npm_execpath) candidates.push(process.env.npm_execpath)
  const exeDir = path.dirname(process.execPath)
  candidates.push(
    path.join(exeDir, "node_modules", "npm", "bin", "npm-cli.js"),
    path.join(exeDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
  )
  for (const candidate of candidates) {
    try {
      if (fs.lstatSync(candidate).isFile()) return candidate
    } catch {
    }
  }
  return undefined
}

function boundedPositiveNumber(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback
}

function runNpmInstall(
  treeDir: string,
  opts: { timeoutMs?: number; maxBuffer?: number } = {},
): { installed: boolean; error?: string } {
  const cli = npmCliEntry()
  let command: string
  let args: string[]
  if (cli !== undefined) {
    command = process.execPath
    args = [cli, "install", "--no-save", "--legacy-peer-deps", "--prefix", treeDir]
  } else if (process.platform !== "win32") {
    command = "npm"
    args = ["install", "--no-save", "--legacy-peer-deps", "--prefix", treeDir]
  } else {
    return { installed: false }
  }
  const timeoutMs = boundedPositiveNumber(opts.timeoutMs, NPM_INSTALL_TIMEOUT_MS)
  const maxBuffer = boundedPositiveNumber(opts.maxBuffer, NPM_INSTALL_MAX_BUFFER)
  const commandLabel = `npm install --no-save --legacy-peer-deps --prefix ${sanitizeName(treeDir)}`
  const result = spawnSync(command, args, {
    encoding: "utf8",
    windowsHide: true,
    cwd: os.tmpdir(),
    shell: false,
    timeout: timeoutMs,
    maxBuffer,
  })
  const spawnError = result.error as NodeJS.ErrnoException | undefined
  if (spawnError !== undefined) {
    const cause =
      spawnError.code === "ETIMEDOUT"
        ? `timed out after ${timeoutMs}ms (ETIMEDOUT)`
        : spawnError.code === "ENOBUFS"
          ? `output exceeded maxBuffer of ${maxBuffer} bytes (ENOBUFS)`
          : `${spawnError.code !== undefined ? `${spawnError.code}: ` : ""}${spawnError.message}`
    return { installed: false, error: `${commandLabel} failed: ${cause}` }
  }
  if (result.status !== 0) {
    const detail = `exited ${String(result.status)}${result.signal !== null ? ` (signal ${result.signal})` : ""}`
    return { installed: false, error: `${commandLabel} failed: ${detail}` }
  }
  return { installed: true }
}

export async function provisionTree(
  treeDir: string,
  opts: {
    hostStores?: readonly string[]
    npm?: boolean
    dryRun?: boolean
    npmTimeoutMs?: number
    npmMaxBuffer?: number
  },
): Promise<ProvisionReport> {
  const manifest = readManifest(treeDir)
  const declared = manifest?.declared ?? []
  const report: ProvisionReport = { actions: [], refused: [] }
  const npmPending: string[] = []
  for (const name of declared) {
    if (!isValidPackageName(name)) {
      report.refused.push(sanitizeName(name))
      continue
    }
    const dest = safeDestination(treeDir, name)
    if (dest === null) {
      report.refused.push(sanitizeName(name))
      continue
    }
    if (pathExists(dest)) {
      report.actions.push({ package: name, source: "skip", target: dest })
      continue
    }
    const source = resolveFromHostStores(opts.hostStores ?? [], name)
    if (source !== null) {
      if (opts.dryRun === true) {
        report.actions.push({ package: name, source: "host", target: source })
        continue
      }
      if (linkIntoTree(source, dest)) {
        report.actions.push({ package: name, source: "host", target: source })
      } else {
        report.refused.push(name)
      }
      continue
    }
    npmPending.push(name)
  }
  if (npmPending.length > 0) {
    const npmEnabled = opts.npm === true
    let installed: boolean
    if (opts.dryRun === true) {
      installed = npmEnabled
    } else if (npmEnabled) {
      const npmResult = runNpmInstall(treeDir, { timeoutMs: opts.npmTimeoutMs, maxBuffer: opts.npmMaxBuffer })
      installed = npmResult.installed
      if (npmResult.error !== undefined) report.npmError = npmResult.error
    } else {
      installed = false
    }
    for (const name of npmPending) {
      if (installed) {
        report.actions.push({ package: name, source: "npm", target: depDestination(treeDir, name) })
      } else {
        report.refused.push(name)
      }
    }
  }
  return report
}

export function missingDeps(treeDir: string): string[] {
  const manifest = readManifest(treeDir)
  const candidates: string[] = []
  for (const name of manifest?.declared ?? []) {
    if (isValidPackageName(name) && !candidates.includes(name)) candidates.push(name)
  }
  const entryFile = findEntryFile(treeDir)
  if (entryFile !== null) {
    for (const spec of staticBareImports(entryFile)) {
      if (!candidates.includes(spec)) candidates.push(spec)
    }
  }
  const missing: string[] = []
  for (const spec of candidates) {
    if (resolvableInTree(treeDir, spec)) continue
    if (!missing.includes(spec)) missing.push(spec)
  }
  return missing
}
