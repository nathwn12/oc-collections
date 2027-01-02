import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { assertInsideRoot, safe, validateCachePath } from "./github.js"

export type RegistryManager = "npm" | "pnpm" | "bun"

export interface RegistrySpec {
  manager: RegistryManager
  bare: string
  name: string
  range?: string
}

export interface RegistryMeta {
  source: "registry"
  bare: string
  name: string
  range: string
  version: string
  entry: string
  installedBy: string
  fetchedAt: string
  sha256?: string
}

export interface RegistryResolveOptions {
  cacheRoot: string
  install?: (dir: string, bare: string) => string | Promise<string>
  now?: () => Date
}

export interface RegistryResolveResult {
  url: string
  cacheDir: string
  meta: RegistryMeta
  fetched: boolean
  manager: RegistryManager
}

export const REGISTRY_INSTALL_TIMEOUT_MS = 120_000

export const REGISTRY_INSTALL_MAX_BUFFER = 10 * 1024 * 1024

export interface DefaultRegistryInstallOptions {
  timeoutMs?: number
  maxBuffer?: number
}

function boundedPositiveNumber(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback
}

function fail(message: string): never {
  throw new Error(`[oc-bifrost] ${message}`)
}

const MANAGER_PREFIXES = ["npm:", "pnpm:", "bun:"] as const

const PACKAGE_NAME_PATTERN = /^(@[A-Za-z0-9._~-]+\/[A-Za-z0-9._~-]+|[A-Za-z0-9._~-]+)$/
const RANGE_PATTERN = /^[A-Za-z0-9._~^+<>=*x -]+$/
const FORBIDDEN_SPECIFIER_CHARS = /[&|;`$"\'(){}\[\]\\\x00-\x1f\x7f]/

function assertNoShellMetacharacters(bare: string, spec: string): void {
  const hit = bare.match(FORBIDDEN_SPECIFIER_CHARS)
  if (hit !== null) {
    fail(
      `refusing to install: invalid registry specifier "${safe(spec)}": ` +
      `contains a forbidden shell metacharacter (${JSON.stringify(hit[0])}) ` +
      `that can never appear in a valid registry spec; nothing was installed`,
    )
  }
}

export function parseRegistrySpecifier(spec: string): RegistrySpec {
  let manager: RegistryManager = "npm"
  let bare = spec
  for (const prefix of MANAGER_PREFIXES) {
    if (spec.startsWith(prefix)) {
      manager = prefix.slice(0, -1) as RegistryManager
      bare = spec.slice(prefix.length)
      break
    }
  }
  if (bare === "") {
    fail(`invalid registry specifier "${safe(spec)}": expected "name[@version|range|tag]" or "@scope/name[@version|range|tag]" after the prefix`)
  }
  assertNoShellMetacharacters(bare, spec)
  if (bare.includes(":") || bare.includes("?") || bare.includes("#")) {
    fail(`invalid registry specifier "${safe(spec)}": names carry no ":/?#" characters`)
  }
  const at = bare.lastIndexOf("@")
  const name = at <= 0 ? bare : bare.slice(0, at)
  const range = at <= 0 ? undefined : bare.slice(at + 1)
  if (!PACKAGE_NAME_PATTERN.test(name) || name.length > 214) {
    fail(`invalid registry specifier "${safe(spec)}": "${safe(name)}" is not a package name ("name" or "@scope/name")`)
  }
  if (range !== undefined) {
    if (range === "" || range.length > 100 || !RANGE_PATTERN.test(range) || range.includes("..")) {
      fail(`invalid registry specifier "${safe(spec)}": "${safe(range)}" is not a version, range, or tag`)
    }
  }
  return range === undefined ? { manager, bare, name } : { manager, bare, name, range }
}

export function isBareRegistrySpecifier(spec: string): boolean {
  try {
    const parsed = parseRegistrySpecifier(spec)
    return parsed.manager === "npm" && parsed.bare === spec
  } catch {
    return false
  }
}

function sanitizeSegment(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[-.]+|[-.]+$/g, "")
  return (cleaned === "" ? "x" : cleaned).slice(0, 64)
}

export function registryCacheId(bare: string): string {
  const readable = sanitizeSegment(bare).slice(0, 96)
  const digest = createHash("sha256").update(bare, "utf8").digest("hex").slice(0, 16)
  return `${readable}-${digest}`
}

export function registryCacheRoot(
  homeDirectory = os.homedir(),
  env: NodeJS.ProcessEnv = process.env,
): string {
  const cacheHome = env.XDG_CACHE_HOME || path.join(homeDirectory, ".cache")
  return path.join(cacheHome, "opencode", "oc-bifrost", "registry")
}

const META_FILENAME = "meta.json"

function stripDotSlash(p: string): string {
  return p.startsWith("./") ? p.slice(2) : p
}

function manifestEntry(record: Record<string, unknown>): string | undefined {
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

export function resolveRegistryEntry(packageDir: string): string {
  const manifestPath = path.join(packageDir, "package.json")
  let raw: string
  try {
    raw = fs.readFileSync(manifestPath, "utf8")
  } catch (error) {
    fail(`could not install the registry plugin at ${safe(packageDir)}: no readable package.json (${safe((error as Error).message)}); delete the cache directory to retry`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw as string)
  } catch (error) {
    fail(`could not install the registry plugin at ${safe(packageDir)}: its package.json is not valid JSON (${safe((error as Error).message)}); delete the cache directory to retry`)
  }
  const candidates: string[] = []
  if (parsed !== null && typeof parsed === "object") {
    const entry = manifestEntry(parsed as Record<string, unknown>)
    if (entry !== undefined) candidates.push(entry)
  }
  candidates.push("index.mjs", "index.js", "index.cjs", "index.ts", "plugin.mjs", "plugin.js")
  for (const candidate of candidates) {
    const resolved = path.resolve(packageDir, candidate)
    const rel = path.relative(packageDir, resolved)
    if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) continue
    let stats: fs.Stats
    try {
      stats = fs.lstatSync(resolved)
    } catch {
      continue
    }
    if (stats.isFile()) return resolved
  }
  fail(`could not install the registry plugin at ${safe(packageDir)}: its package.json names no importable entry; delete the cache directory to retry`)
}

function readProvenance(cacheDir: string): RegistryMeta {
  const missing =
    `the cached copy at ${safe(cacheDir)} has no readable provenance record (meta.json). ` +
    `Never loading unverified bytes; delete the cache directory to re-install`
  let raw: string
  try {
    raw = fs.readFileSync(path.join(cacheDir, META_FILENAME), "utf8")
  } catch (error) {
    fail(`${missing} (${safe((error as Error).message)})`)
  }
  let parsed: Partial<RegistryMeta>
  try {
    parsed = JSON.parse(raw as string) as Partial<RegistryMeta>
  } catch (error) {
    fail(`${missing} (invalid JSON: ${safe((error as Error).message)})`)
  }
  const complete =
    parsed.source === "registry" &&
    typeof parsed.bare === "string" && parsed.bare !== "" &&
    typeof parsed.name === "string" && parsed.name !== "" &&
    typeof parsed.range === "string" &&
    typeof parsed.version === "string" && parsed.version !== "" &&
    typeof parsed.entry === "string" && parsed.entry !== "" &&
    typeof parsed.installedBy === "string" && parsed.installedBy !== "" &&
    typeof parsed.fetchedAt === "string"
  if (!complete) {
    fail(`${missing} (the record it holds is incomplete or damaged; delete the cache directory to re-install)`)
  }
  return parsed as RegistryMeta
}

function normalizeStoredEntry(relative: string): string {
  return relative.replace(/\\/g, "/")
}

function assertSafeRelativePath(relative: string): void {
  if (relative === "" || relative.startsWith("/") || relative.includes("\\") || relative.includes("\0")) {
    fail(`refusing to load: the recorded entry path (${safe(relative)}) is not a plain relative path; delete the cache directory to re-install`)
  }
  for (const segment of relative.split("/")) {
    if (segment === "" || segment === "." || segment === ".." || segment.includes(":")) {
      fail(`refusing to load: the recorded entry path (${safe(relative)}) contains an unsafe segment; delete the cache directory to re-install`)
    }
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

export function defaultRegistryInstall(
  dir: string,
  bare: string,
  opts: DefaultRegistryInstallOptions = {},
): string {
  const timeoutMs = boundedPositiveNumber(opts.timeoutMs, REGISTRY_INSTALL_TIMEOUT_MS)
  const maxBuffer = boundedPositiveNumber(opts.maxBuffer, REGISTRY_INSTALL_MAX_BUFFER)
  fs.mkdirSync(dir, { recursive: true })
  const manifestPath = path.join(dir, "package.json")
  try {
    fs.lstatSync(manifestPath)
  } catch {
    fs.writeFileSync(manifestPath, JSON.stringify({ name: "oc-bifrost-registry-cache", private: true }, null, 2))
  }
  const attempts: Array<{ label: string; command: string; args: string[] }> = [
    { label: "bun (`bun add --exact`)", command: "bun", args: ["add", "--exact", bare] },
  ]
  const cli = npmCliEntry()
  if (cli !== undefined) {
    attempts.push({
      label: "npm (`npm install --no-save --legacy-peer-deps` via npm-cli.js)",
      command: process.execPath,
      args: [cli, "install", "--no-save", "--legacy-peer-deps", bare],
    })
  } else if (process.platform !== "win32") {
    attempts.push({ label: "npm (`npm install --no-save --legacy-peer-deps`)", command: "npm", args: ["install", "--no-save", "--legacy-peer-deps", bare] })
  }
  const failures: string[] = []
  if (attempts.length === 1 && process.platform === "win32") {
    failures.push("npm fallback unavailable: no shell-free npm entry (npm-cli.js) found, and the npm.cmd shim is never run through a shell")
  }
  for (const attempt of attempts) {
    let status: number | null = null
    let signal: string | null = null
    try {
      const result = spawnSync(attempt.command, attempt.args, {
        encoding: "utf8",
        windowsHide: true,
        cwd: dir,
        shell: false,
        timeout: timeoutMs,
        maxBuffer,
      })
      status = result.status
      signal = result.signal
      const spawnError = result.error as NodeJS.ErrnoException | undefined
      if (spawnError !== undefined) {
        const cause =
          spawnError.code === "ETIMEDOUT"
            ? `timed out after ${timeoutMs}ms (ETIMEDOUT)`
            : spawnError.code === "ENOBUFS"
              ? `output exceeded maxBuffer of ${maxBuffer} bytes (ENOBUFS)`
              : safe(spawnError.message, 200)
        failures.push(`${attempt.label}: ${cause}`)
        continue
      }
    } catch (error) {
      failures.push(`${attempt.label}: ${safe((error as Error).message, 200)}`)
      continue
    }
    if (status === 0) return attempt.label
    failures.push(`${attempt.label}: exited ${String(status)}${signal !== null ? ` (signal ${signal})` : ""}`)
  }
  fail(`could not install "${safe(bare)}" from the npm registry (${failures.join("; ")}). Nothing was mounted; delete the cache directory to retry`)
}

export async function resolveRegistryPlugin(
  spec: RegistrySpec,
  opts: RegistryResolveOptions,
): Promise<RegistryResolveResult> {
  assertNoShellMetacharacters(spec.bare, spec.bare)
  const cacheDir = path.join(opts.cacheRoot, registryCacheId(spec.bare))
  assertInsideRoot(opts.cacheRoot, cacheDir)
  validateCachePath(opts.cacheRoot, cacheDir)

  let warm: RegistryMeta | null = null
  let hasProvenance = false
  try {
    fs.lstatSync(path.join(cacheDir, META_FILENAME))
    hasProvenance = true
  } catch {
    hasProvenance = false
  }
  if (hasProvenance) warm = readProvenance(cacheDir)
  if (warm !== null) {
    if (warm.bare !== spec.bare) {
      fail(
        `refusing to load the cached copy at ${safe(cacheDir)}: it records "${safe(warm.bare)}", not "${safe(spec.bare)}". ` +
        `A cached artifact is never silently replaced; delete the cache directory to re-install`,
      )
    }
    if (warm.name !== spec.name || !PACKAGE_NAME_PATTERN.test(warm.name)) {
      fail(
        `refusing to load the cached copy at ${safe(cacheDir)}: it records package "${safe(warm.name)}", not "${safe(spec.name)}". ` +
        `A cached artifact is never silently replaced; delete the cache directory to re-install`,
      )
    }
    const entry = normalizeStoredEntry(warm.entry)
    assertSafeRelativePath(entry)
    const packageDir = path.resolve(cacheDir, "node_modules", ...warm.name.split("/"))
    const relativePackage = path.relative(cacheDir, packageDir)
    if (relativePackage === "" || relativePackage.startsWith("..") || path.isAbsolute(relativePackage)) {
      fail(`refusing to load: the recorded package path escapes the cache directory; delete the cache directory to re-install`)
    }
    const entryFile = path.resolve(packageDir, entry)
    if (path.relative(packageDir, entryFile) === "" || path.relative(packageDir, entryFile).startsWith("..")) {
      fail(`refusing to load: the recorded entry path (${safe(warm.entry)}) escapes the installed package; delete the cache directory to re-install`)
    }
    let stats: fs.Stats
    try {
      stats = fs.lstatSync(entryFile)
    } catch (error) {
      fail(`refusing to load: the cached entry file at ${safe(entryFile)} is unreadable (${safe((error as Error).message)}); delete the cache directory to re-install`)
    }
    if (stats.isSymbolicLink() || !stats.isFile()) {
      fail(`refusing to load: the cached entry file at ${safe(entryFile)} is not a regular file; delete the cache directory to re-install`)
    }
    if (typeof warm.sha256 === "string" && warm.sha256 !== "") {
      let actual = ""
      try {
        actual = createHash("sha256").update(fs.readFileSync(entryFile)).digest("hex")
      } catch (error) {
        fail(`refusing to load: the cached entry file at ${safe(entryFile)} is unreadable (${safe((error as Error).message)}); delete the cache directory to re-install`)
      }
      if (actual !== warm.sha256) {
        fail(`refusing to load: the cached entry file at ${safe(entryFile)} fails its recorded sha256 check; delete the cache directory to re-install`)
      }
    }
    return { url: pathToFileURL(entryFile).href, cacheDir, meta: warm, fetched: false, manager: spec.manager }
  }

  const install = opts.install ?? defaultRegistryInstall
  let installedBy: string
  try {
    installedBy = await install(cacheDir, spec.bare)
  } catch (error) {
    fail(`could not install "${safe(spec.bare)}" from the npm registry (${safe((error as Error).message, 300)}). Nothing was mounted; delete the cache directory to retry`)
  }
  const packageDir = path.join(cacheDir, "node_modules", ...spec.name.split("/"))
  let entryFile: string
  try {
    entryFile = resolveRegistryEntry(packageDir)
  } catch (error) {
    fail(`could not install "${safe(spec.bare)}" from the npm registry (${safe((error as Error).message, 300)}). Nothing was mounted; delete the cache directory to retry`)
  }
  let version = "unknown"
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(packageDir, "package.json"), "utf8")) as Record<string, unknown>
    if (typeof manifest.version === "string" && manifest.version !== "") version = manifest.version
  } catch {
  }
  let entrySha256: string | undefined
  try {
    entrySha256 = createHash("sha256").update(fs.readFileSync(entryFile)).digest("hex")
  } catch {
    entrySha256 = undefined
  }
  const meta: RegistryMeta = {
    ...(entrySha256 !== undefined ? { sha256: entrySha256 } : {}),
    source: "registry",
    bare: spec.bare,
    name: spec.name,
    range: spec.range ?? "",
    version,
    entry: normalizeStoredEntry(path.relative(packageDir, entryFile as string)),
    installedBy: installedBy as string,
    fetchedAt: (opts.now ?? (() => new Date()))().toISOString(),
  }
  try {
    fs.mkdirSync(cacheDir, { recursive: true })
    const tmp = path.join(cacheDir, `.meta.json.${process.pid}.tmp`)
    fs.writeFileSync(tmp, `${JSON.stringify(meta, null, 2)}\n`, { mode: 0o600 })
    fs.renameSync(tmp, path.join(cacheDir, META_FILENAME))
  } catch (error) {
    fail(`could not write the registry cache at ${safe(cacheDir)} (${safe((error as Error).message)}); delete the cache directory to retry`)
  }
  return { url: pathToFileURL(entryFile as string).href, cacheDir, meta, fetched: true, manager: spec.manager }
}

export function registryMountNote(result: RegistryResolveResult): string {
  const meta = result.meta
  const what = `${safe(meta.name)}@${safe(meta.version)} (requested "${safe(meta.bare)}", entry ${safe(meta.entry)}; installed with ${safe(meta.installedBy)}${result.fetched ? "" : `, loaded from cache; fetched ${safe(meta.fetchedAt)}`})`
  const alias =
    result.manager === "npm"
      ? ""
      : `; requested via "${result.manager}:" - installed the same way, "${result.manager}:" is an alias, not a real ${result.manager} install`
  return `${what}${alias}; executes with the host process's full user rights`
}
