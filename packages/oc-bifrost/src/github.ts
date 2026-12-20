import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { ArchiveError, readTarGz, type ArchiveFile, type ArchiveContents } from "./archive.js"
import { provisionTree, type ProvisionAction, type ProvisionReport } from "./provision.js"

export interface GithubSpec {
  owner: string
  repo: string
  ref?: string
  path?: string
}

export interface GithubMeta {
  source: string
  owner: string
  repo: string
  ref: string
  resolvedCommit: string
  path: string
  sha256: string
  bytes: number
  fetchedAt: string
  layout: "snapshot" | "single-file"
  tarballSha256?: string
  tarballBytes?: number
  files?: number
  treeBytes?: number
  snapshotFallback?: string
}

export interface GithubSnapshotLimits {
  tarballBytes: number
  treeBytes: number
  files: number
}

export interface GithubResolveOptions {
  cacheRoot: string
  trusted?: boolean
  provision?: ProvisionMode
  strict?: boolean
  hostStores?: readonly string[]
  fetchImpl?: FetchLike
  timeoutMs?: number
  now?: () => Date
  limits?: Partial<GithubSnapshotLimits>
}

export interface GithubResolveResult {
  url: string
  cacheDir: string
  meta: GithubMeta
  fetched: boolean
  warnings?: string[]
  provision?: string[]
}

export interface BodyReaderLike {
  read(): Promise<{ done: boolean; value?: Uint8Array }>
  cancel(): Promise<void>
}

export interface BodyLike {
  getReader(): BodyReaderLike
}

export interface FetchResponseLike {
  ok: boolean
  status: number
  url?: string
  body?: BodyLike | null
  headers?: { get(name: string): string | null } | Record<string, string>
  arrayBuffer?(): Promise<ArrayBuffer>
  text(): Promise<string>
  json(): Promise<unknown>
}

export type FetchLike = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal; redirect?: "error" },
) => Promise<FetchResponseLike>

const GITHUB_SPEC_PATTERN =
  /^github:([^/@#\s]+)\/([^/@#\s]+)(?:@([^#\s]+))?(?:#(\S+))?$/

const inflightFetches = new Map<string, Promise<GithubResolveResult>>()
const inflightWarm = new Map<string, Promise<GithubResolveResult>>()

const GITHUB_PLUGIN_FILENAME = "plugin.ts"
const META_FILENAME = "meta.json"
const TREE_DIRNAME = "tree"
const GITHUB_CACHE_LAYOUT = "v2"
const RAW_ORIGIN = "https://raw.githubusercontent.com"
const API_ORIGIN = "https://api.github.com"
const CODELOAD_ORIGIN = "https://codeload.github.com"
const USER_AGENT = "oc-bifrost-github"
const TIMEOUT_MS = 10_000
const MAX_RESPONSE_BYTES = 1024 * 1024
export const MAX_TARBALL_BYTES = 16 * 1024 * 1024
export const MAX_TREE_BYTES = 64 * 1024 * 1024
export const MAX_TREE_FILES = 5000
const MAX_OWNER = 39
const MAX_REPO = 100
const MAX_REF = 200
const MAX_PATH = 400

const OWNER_PATTERN = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/
const REPO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const COMMIT_PATTERN = /^[0-9a-fA-F]{40}$/

function fail(message: string): never {
  throw new Error(`[oc-bifrost] ${message}`)
}

export function safe(value: string, max = 200): string {
  const escaped = String(value).replace(/[\u0000-\u001f\u007f\u0080-\u009f]/g, (c) =>
    `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  )
  return escaped.length > max ? `${escaped.slice(0, max)}…(truncated)` : escaped
}

export function githubLabel(spec: GithubSpec): string {
  let label = `github:${spec.owner}/${spec.repo}`
  if (spec.ref !== undefined) label += `@${spec.ref}`
  if (spec.path !== undefined) label += `#${spec.path}`
  return label
}

export function isValidRef(ref: string): boolean {
  if (ref === "") return false
  if (ref.startsWith("-")) return false
  if (!/^[A-Za-z0-9._/-]+$/.test(ref)) return false
  if (ref.includes("..")) return false
  return true
}

export function candidatePaths(spec: GithubSpec): readonly string[] {
  if (spec.path !== undefined) return [spec.path]
  return [`hooks/opencode/${spec.repo}.ts`, "hooks/opencode/index.ts", "plugin.ts", "index.ts"]
}

export function sha256Hex(content: string): string {
  return createHash("sha256").update(Buffer.from(content, "utf8")).digest("hex")
}

function sha256BytesHex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}

export function parseGithubSpec(spec: string): GithubSpec {
  const match = GITHUB_SPEC_PATTERN.exec(spec)
  if (!match) {
    fail(`invalid specifier "${safe(spec)}": expected "github:<owner>/<repo>[@<ref>][#<path>]"`)
  }
  const owner = match[1] as string
  const repo = match[2] as string
  const ref = match[3]
  const rawPath = match[4]
  const parsed: GithubSpec = { owner: "", repo: "" }
  if (!OWNER_PATTERN.test(owner) || owner.length > MAX_OWNER) {
    fail(`invalid specifier "${safe(spec)}": the owner must be 1-${MAX_OWNER} GitHub-charset characters (letters, digits, single hyphens between them)`)
  }
  if (!REPO_PATTERN.test(repo) || repo === "." || repo === ".." || repo.length > MAX_REPO) {
    fail(`invalid specifier "${safe(spec)}": the repo must be 1-${MAX_REPO} GitHub-charset characters (letters, digits, ".", "_", "-") and must not be "." or ".."`)
  }
  parsed.owner = owner
  parsed.repo = repo
  if (ref !== undefined) {
    if (!isValidRef(ref) || ref.length > MAX_REF) {
      fail(
        `invalid specifier "${safe(spec)}": refs must match [A-Za-z0-9._/-] (max ${MAX_REF}), not start with "-", ` +
          `and contain no "..", "%", or control characters`,
      )
    }
    parsed.ref = ref
  }
  if (rawPath !== undefined) parsed.path = normalizeRepoPath(rawPath, spec)
  return parsed
}

function normalizeRepoPath(raw: string, spec: string): string {
  if (raw.startsWith("/")) {
    fail(`invalid specifier "${safe(spec)}": the #<path> must be relative to the repository root, not "/${safe(raw)}"`)
  }
  const cleaned = raw.replace(/^\.?\//, "")
  if (cleaned === "") fail(`invalid specifier "${safe(spec)}": the #<path> must name a file in the repository`)
  if (cleaned.includes("\\")) fail(`invalid specifier "${safe(spec)}": paths use "/" separators, never backslashes`)
  if (cleaned.includes("%")) fail(`invalid specifier "${safe(spec)}": "%"/percent-encodings are not accepted in #<path> (nothing here may smuggle an encoded separator)`)
  for (const ch of cleaned) {
    const code = ch.charCodeAt(0)
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      fail(`invalid specifier "${safe(spec)}": control characters are not accepted in #<path>`)
    }
  }
  for (const segment of cleaned.split("/")) {
    if (segment === "" || segment === "." || segment === "..") {
      fail(`invalid specifier "${safe(spec)}": path segments must be non-empty and may not be "." or ".."`)
    }
  }
  if (cleaned.length > MAX_PATH) fail(`invalid specifier "${safe(spec)}": the #<path> exceeds ${MAX_PATH} characters`)
  return cleaned
}

function sanitizeSegment(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[-.]+|[-.]+$/g, "")
  return (cleaned === "" ? "x" : cleaned).slice(0, 64)
}

export function githubCacheId(spec: GithubSpec): string {
  const parts = [spec.owner, spec.repo, spec.ref ?? "default", spec.path ?? "default"]
  const readable = parts.map(sanitizeSegment).join("--").slice(0, 96)
  const digest = createHash("sha256").update(parts.join("\u0000"), "utf8").digest("hex").slice(0, 16)
  return `${readable}-${digest}`
}

export function githubCacheRepoPrefix(spec: Pick<GithubSpec, "owner" | "repo">): string {
  return `${sanitizeSegment(spec.owner)}--${sanitizeSegment(spec.repo)}--`
}

export function githubPluginKey(spec: Pick<GithubSpec, "owner" | "repo" | "path">): string {
  return createHash("sha256")
    .update([spec.owner, spec.repo, spec.path ?? ""].join("\u0000"), "utf8")
    .digest("hex")
    .slice(0, 16)
}

export function githubCacheLayoutRoot(cacheRoot: string): string {
  return path.join(cacheRoot, GITHUB_CACHE_LAYOUT)
}

function validateCacheLevels(cacheRoot: string, layoutRoot: string, cacheDir: string): void {
  assertInsideRoot(cacheRoot, layoutRoot)
  assertInsideRoot(layoutRoot, cacheDir)
  validateCachePath(cacheRoot, layoutRoot)
  validateCachePath(layoutRoot, cacheDir)
}

export function assertInsideRoot(cacheRoot: string, dir: string): void {
  const rel = path.relative(cacheRoot, dir)
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    fail(`internal guard tripped: the cache path ${safe(dir)} does not stay inside the cache root ${safe(cacheRoot)}; refusing (fail closed)`)
  }
}

export function validateCachePath(cacheRoot: string, cacheDir: string): void {
  for (const [target, what] of [
    [cacheRoot, "root"],
    [cacheDir, "entry"],
  ] as const) {
    let stats: fs.Stats
    try {
      stats = fs.lstatSync(target)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue
      fail(`refusing to use the cache ${what} at ${safe(target)}: ${safe((error as Error).message)}`)
    }
    if (stats.isSymbolicLink()) {
      fail(`refusing to use the cache ${what} at ${safe(target)}: it is a symlink, and cache writes must never follow one`)
    }
    if (!stats.isDirectory()) {
      fail(`refusing to use the cache ${what} at ${safe(target)}: it is not a directory`)
    }
  }
  let realRoot: string
  let realDir: string
  try {
    realRoot = fs.realpathSync(cacheRoot)
    realDir = fs.realpathSync(cacheDir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return
    fail(`refusing to use the cache: ${safe((error as Error).message)}`)
  }
  if (realDir !== path.join(realRoot, path.basename(cacheDir))) {
    fail(
      `refusing to use the cache entry at ${safe(cacheDir)}: its real location (${safe(realDir)}) ` +
        `escapes the cache root (${safe(realRoot)})`,
    )
  }
}

function isEntryFile(target: string): boolean {
  try {
    const stats = fs.lstatSync(target)
    return stats.isFile() || stats.isSymbolicLink()
  } catch {
    return false
  }
}

export function remoteTrustEnabled(option: boolean | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (option !== undefined) return option
  return String(env?.OC_BIFROST_TRUST ?? "").trim().toLowerCase() === "github"
}

export type ProvisionMode = "host" | "npm" | "off"

export function provisionMode(option: ProvisionMode | undefined, env: NodeJS.ProcessEnv = process.env): ProvisionMode {
  const raw = option !== undefined ? String(option) : env?.OC_BIFROST_PROVISION
  const value = String(raw ?? "").trim().toLowerCase()
  if (value === "host" || value === "npm" || value === "off") return value
  if (value === "") return "host"
  fail(
    `invalid provision mode "${safe(raw ?? "")}": expected "host", "npm", or "off" ` +
      `(options.provision, or the OC_BIFROST_PROVISION environment variable)`,
  )
}

export function defaultHostStoreRoot(
  homeDirectory = os.homedir(),
  env: NodeJS.ProcessEnv = process.env,
): string {
  const cacheHome = env.XDG_CACHE_HOME || path.join(homeDirectory, ".cache")
  return path.join(cacheHome, "opencode", "npm")
}

function readDeclaredDeps(treeDir: string): string[] | null {
  let raw: string
  try {
    raw = fs.readFileSync(path.join(treeDir, "package.json"), "utf8")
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
  return declared
}

interface ProvisionMarker {
  version: 1
  deps: string[]
  actions: ProvisionAction[]
}

const PROVISION_MARKER_FILENAME = ".bifrost-provision.json"

function readMarker(treeDir: string): ProvisionMarker | null {
  let raw: string
  try {
    raw = fs.readFileSync(path.join(treeDir, "node_modules", PROVISION_MARKER_FILENAME), "utf8")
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
  if (record.version !== 1) return null
  const deps = record.deps
  const actions = record.actions
  if (!Array.isArray(deps) || !deps.every((dep) => typeof dep === "string")) return null
  if (!Array.isArray(actions)) return null
  for (const entry of actions) {
    if (entry === null || typeof entry !== "object") return null
    const action = entry as Record<string, unknown>
    if (typeof action.package !== "string" || typeof action.target !== "string") return null
    if (action.source !== "host" && action.source !== "npm" && action.source !== "skip") return null
  }
  return { version: 1, deps: deps as string[], actions: actions as ProvisionAction[] }
}

function isLink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink()
  } catch {
    return false
  }
}

function removeLink(p: string): boolean {
  try {
    fs.rmdirSync(p)
    return true
  } catch {
  }
  try {
    fs.unlinkSync(p)
    return true
  } catch {
    return false
  }
}

function markerDestination(treeDir: string, action: ProvisionAction): string | null {
  const dest = path.join(treeDir, "node_modules", ...action.package.split("/"))
  const rel = path.relative(path.join(treeDir, "node_modules"), dest)
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return null
  return dest
}

function canonicalRealpath(p: string): string | null {
  try {
    const real = fs.realpathSync(p)
    return process.platform === "win32" ? real.toLowerCase() : real
  } catch {
    return null
  }
}

function markerActionCoherent(treeDir: string, action: ProvisionAction): boolean {
  const dest = markerDestination(treeDir, action)
  if (dest === null) return false
  const destReal = canonicalRealpath(dest)
  if (destReal === null) return false
  const targetReal = canonicalRealpath(action.target)
  return targetReal !== null && destReal === targetReal
}

function writeMarker(treeDir: string, report: ProvisionReport): string | null {
  const marker: ProvisionMarker = {
    version: 1,
    deps: report.actions.map((action) => action.package),
    actions: report.actions.map((action) => ({ package: action.package, source: action.source, target: action.target })),
  }
  const markerFile = path.join(treeDir, "node_modules", PROVISION_MARKER_FILENAME)
  try {
    fs.mkdirSync(path.dirname(markerFile), { recursive: true })
    atomicWrite(markerFile, `${JSON.stringify(marker, null, 2)}\n`)
    return null
  } catch (error) {
    return `could not write the provision marker at ${safe(markerFile)}: ${safe((error as Error).message, 200)}`
  }
}

function provisionRefusalReason(mode: ProvisionMode): string {
  return mode === "npm"
    ? "no host-store hit and npm install --no-save failed"
    : 'no host-store hit (npm fallback is off; to enable it set provision: "npm")'
}

function provisionRow(name: string, mode: ProvisionMode): string {
  return `provision refused ${name} - ${provisionRefusalReason(mode)}`
}

function provisionRows(report: ProvisionReport, mode: ProvisionMode): string[] {
  const rows: string[] = []
  let npmRowEmitted = false
  for (const action of report.actions) {
    if (action.source === "host") rows.push(`provision ${action.package} - host:${safe(action.target)}`)
    else if (action.source === "npm") {
      if (!npmRowEmitted) {
        rows.push("npm install --no-save")
        npmRowEmitted = true
      }
    }
  }
  for (const name of report.refused) rows.push(provisionRow(name, mode))
  return rows
}

async function verifyProvisionedTree(treeDir: string, opts: GithubResolveOptions): Promise<string[]> {
  const mode = provisionMode(opts.provision, process.env)
  if (mode === "off") return []
  const declared = readDeclaredDeps(treeDir)
  if (declared === null) return []
  const marker = readMarker(treeDir)
  const rows: string[] = []
  if (marker !== null && !declared.some((dep) => !marker.deps.includes(dep))) {
    if (!marker.actions.some((action) => !markerActionCoherent(treeDir, action))) return []
  }
  if (marker !== null) {
    for (const action of marker.actions) {
      const dest = markerDestination(treeDir, action)
      if (dest === null) {
        rows.push(
          `provision refused ${safe(action.package)} - a marker entry names a path outside the tree's node_modules`,
        )
        continue
      }
      if (markerActionCoherent(treeDir, action)) continue
      if (isLink(dest) && !removeLink(dest)) {
        rows.push(`provision refused ${safe(action.package)} - a stale junction could not be replaced (locked or write-protected)`)
      }
    }
  }
  const report = await provisionTree(treeDir, {
    hostStores: opts.hostStores ?? [defaultHostStoreRoot()],
    npm: mode === "npm",
  })
  rows.push(...provisionRows(report, mode))
  if (report.actions.length > 0) {
    const markerFailure = writeMarker(treeDir, report)
    if (markerFailure !== null) rows.push(`provision refused - ${markerFailure}`)
  }
  if (opts.strict === true && report.refused.length > 0) fail(provisionRow(report.refused[0] as string, mode))
  return rows
}

export function consentMessage(spec: GithubSpec): string {
  const target =
    spec.path !== undefined
      ? `the repository snapshot at the resolved commit (up to ${MAX_TARBALL_BYTES} compressed bytes), including the entry file "${safe(spec.path)}"`
      : `the repository snapshot at the resolved commit (up to ${MAX_TARBALL_BYTES} compressed bytes), including one of, in order: ${candidatePaths(spec).join(", ")}`
  const refPart = spec.ref !== undefined ? `ref "${safe(spec.ref)}"` : `the repository's default branch (resolved at fetch time)`
  return (
    `[oc-bifrost] refusing to fetch "${safe(githubLabel(spec))}" (cold cache, first use): the first fetch would download ${target} ` +
    `from https://github.com/${spec.owner}/${spec.repo} at ${refPart} and EXECUTE its entry file with this host process's full user rights. ` +
    `That same fetch also resolves and provisions the entry's declared dependencies before the entry is imported: with options.provision: "host" (the default) each dependency is linked in from the host's own plugin store, with options.provision: "npm" anything the host lacks is downloaded and installed by npm inside the verified cache tree, and with options.provision: "off" provisioning is skipped entirely (1.3.x behavior). ` +
    `Provisioning runs with the same host rights, under this one opt-in - no second consent. ` +
    `First-use fetching is opt-in, per oc-bifrost entry: set options.trustRemote: true, or set the environment variable OC_BIFROST_TRUST=github. ` +
    `Nothing was fetched and nothing was executed. A warm (hash-verified) cache never needs this consent.`
  )
}

function offlineMessage(what: string, error: unknown): string {
  return (
    `[oc-bifrost] ${what} (${safe(error instanceof Error ? error.message : String(error))}). ` +
    `Cold-cache fetching is fail-closed — oc-bifrost never falls back to another source. ` +
    `If this machine is offline or air-gapped, pre-warm the shared cache on a networked machine (run oc-bifrost once with opt-in) ` +
    `and copy its oc-bifrost/github cache directory across.`
  )
}

export function mountNote(meta: GithubMeta, fetched: boolean): string {
  const short = `${meta.sha256.slice(0, 12)}…`
  const where = `${safe(meta.source)}:${safe(meta.owner)}/${safe(meta.repo)}@${safe(meta.ref)}#${safe(meta.path)}`
  const snapshot = meta.layout === "snapshot"
  const snapshotDetail = snapshot
    ? ` as a repository snapshot (${meta.files ?? 0} files, ${meta.treeBytes ?? 0} bytes materialized; tarball sha256 ${String(meta.tarballSha256 ?? "").slice(0, 12)}…)`
    : ` as a SINGLE FILE — the repository snapshot was not used${meta.snapshotFallback !== undefined ? ` (${safe(meta.snapshotFallback)})` : ""}; sibling files are NOT available, and a plugin that reads them by relative path is inert`
  const head = fetched
    ? `fetched ${where} at commit ${safe(meta.resolvedCommit)}${snapshotDetail} (entry sha256 ${short}, ${meta.bytes} bytes; trust-on-first-use)`
    : snapshot
      ? `loaded from cache (commit ${safe(meta.resolvedCommit)}, repository snapshot ${meta.files ?? 0} files; entry sha256 ${short} verified; fetched ${safe(meta.fetchedAt)})`
      : `loaded from cache (commit ${safe(meta.resolvedCommit)}, SINGLE FILE — sibling files are NOT available and a plugin that reads them by relative path is inert; sha256 ${short} verified; fetched ${safe(meta.fetchedAt)})`
  return `${head}; executes with the host process's full user rights`
}

function rawUrl(owner: string, repo: string, ref: string, filePath: string): string {
  const encodedPath = filePath.split("/").map(encodeURIComponent).join("/")
  return `${RAW_ORIGIN}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${ref}/${encodedPath}`
}

function apiRepoUrl(owner: string, repo: string): string {
  return `${API_ORIGIN}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
}

function apiCommitUrl(owner: string, repo: string, ref: string): string {
  return `${apiRepoUrl(owner, repo)}/commits/${encodeURIComponent(ref)}`
}

function assertSameOrigin(requested: string, response: FetchResponseLike): void {
  if (response.url === undefined) return
  const originOf = (value: string): string | undefined => {
    try {
      return new URL(value).origin
    } catch {
      return undefined
    }
  }
  const from = originOf(requested)
  const to = originOf(response.url)
  if (from === undefined || to === undefined) {
    fail(`refusing to fetch: the response URL could not be parsed (${safe(response.url)}); redirects outside the fixed origins are never followed`)
  }
  if (to !== from) {
    fail(`refusing to fetch: the fetch left the allowed origin ${safe(from)} (landed on ${safe(to)}); redirects outside it are never followed`)
  }
}

function apiHeaders(): Record<string, string> {
  return { accept: "application/vnd.github+json", "user-agent": USER_AGENT }
}

function readProvenance(cacheDir: string): GithubMeta {
  const missing =
    `the cached copy at ${safe(cacheDir)} has no readable provenance record (meta.json). ` +
    `Never loading unverified bytes; delete the cache directory to re-fetch`
  let raw: string
  try {
    raw = fs.readFileSync(path.join(cacheDir, META_FILENAME), "utf8")
  } catch (error) {
    fail(`${missing} (${safe((error as Error).message)})`)
  }
  let parsed: Partial<GithubMeta>
  try {
    parsed = JSON.parse(raw) as Partial<GithubMeta>
  } catch (error) {
    fail(`${missing} (invalid JSON: ${safe((error as Error).message)})`)
  }
  const complete =
    typeof parsed.source === "string" && parsed.source !== "" &&
    typeof parsed.owner === "string" && parsed.owner !== "" &&
    typeof parsed.repo === "string" && parsed.repo !== "" &&
    typeof parsed.ref === "string" && parsed.ref !== "" &&
    typeof parsed.resolvedCommit === "string" && COMMIT_PATTERN.test(parsed.resolvedCommit) &&
    typeof parsed.path === "string" && parsed.path !== "" &&
    typeof parsed.sha256 === "string" && /^[0-9a-fA-F]{64}$/.test(parsed.sha256) &&
    typeof parsed.bytes === "number" && Number.isFinite(parsed.bytes) &&
    typeof parsed.fetchedAt === "string" &&
    (parsed.layout === "snapshot" || parsed.layout === "single-file")
  const snapshotComplete =
    parsed.layout !== "snapshot" ||
    (typeof parsed.tarballSha256 === "string" && /^[0-9a-fA-F]{64}$/.test(parsed.tarballSha256) &&
      typeof parsed.tarballBytes === "number" && Number.isFinite(parsed.tarballBytes) &&
      typeof parsed.files === "number" && Number.isFinite(parsed.files) &&
      typeof parsed.treeBytes === "number" && Number.isFinite(parsed.treeBytes))
  if (!complete || !snapshotComplete) {
    fail(
      `${missing} (the record it holds is incomplete — it predates the snapshot layout or is damaged; ` +
        `delete the cache directory to re-fetch)`,
    )
  }
  return parsed as GithubMeta
}

function checkCacheFile(file: string, what: string): void {
  let stats: fs.Stats
  try {
    stats = fs.lstatSync(file)
  } catch (error) {
    fail(`refusing to load: the cached ${what} at ${safe(file)} is unreadable (${safe((error as Error).message)}); delete the cache directory to re-fetch`)
  }
  if (stats.isSymbolicLink()) {
    fail(`refusing to load: the cached ${what} at ${safe(file)} is a symlink; delete the cache directory to re-fetch`)
  }
  if (!stats.isFile()) {
    fail(`refusing to load: the cached ${what} at ${safe(file)} is not a regular file; delete the cache directory to re-fetch`)
  }
}

function assertSafeRelativePath(relative: string): void {
  if (relative === "" || relative.startsWith("/") || relative.includes("\\") || relative.includes("\0")) {
    fail(`refusing to load: the recorded entry path (${safe(relative)}) is not a plain relative path; delete the cache directory to re-fetch`)
  }
  for (const segment of relative.split("/")) {
    if (segment === "" || segment === "." || segment === ".." || segment.includes(":")) {
      fail(`refusing to load: the recorded entry path (${safe(relative)}) contains an unsafe segment; delete the cache directory to re-fetch`)
    }
  }
}

function checkRealDirectory(directory: string, what: string): void {
  let stats: fs.Stats
  try {
    stats = fs.lstatSync(directory)
  } catch (error) {
    fail(`refusing to load: the cached ${what} at ${safe(directory)} is unreadable (${safe((error as Error).message)}); delete the cache directory to re-fetch`)
  }
  if (stats.isSymbolicLink()) {
    fail(`refusing to load: the cached ${what} at ${safe(directory)} is a symlink; delete the cache directory to re-fetch`)
  }
  if (!stats.isDirectory()) {
    fail(`refusing to load: the cached ${what} at ${safe(directory)} is not a directory; delete the cache directory to re-fetch`)
  }
}

function snapshotEntryFile(cacheDir: string, relative: string): string {
  assertSafeRelativePath(relative)
  const treeDir = path.join(cacheDir, TREE_DIRNAME)
  checkRealDirectory(treeDir, "snapshot tree")
  const segments = relative.split("/")
  let current = treeDir
  for (let index = 0; index < segments.length - 1; index++) {
    current = path.join(current, segments[index] as string)
    checkRealDirectory(current, "snapshot directory")
  }
  const entry = path.join(current, segments[segments.length - 1] as string)
  assertInsideRoot(cacheDir, entry)
  return entry
}

function entryFileFor(cacheDir: string, meta: GithubMeta): string {
  if (meta.layout === "snapshot") return snapshotEntryFile(cacheDir, meta.path)
  const pluginFile = path.join(cacheDir, GITHUB_PLUGIN_FILENAME)
  checkCacheFile(pluginFile, "plugin file")
  return pluginFile
}

async function loadVerified(spec: GithubSpec, cacheDir: string, opts: GithubResolveOptions): Promise<GithubResolveResult> {
  const existing = inflightWarm.get(cacheDir)
  if (existing !== undefined) return existing
  const promise = loadVerifiedInner(spec, cacheDir, opts).finally(() => {
    inflightWarm.delete(cacheDir)
  })
  inflightWarm.set(cacheDir, promise)
  return promise
}

async function loadVerifiedInner(spec: GithubSpec, cacheDir: string, opts: GithubResolveOptions): Promise<GithubResolveResult> {
  const metaFile = path.join(cacheDir, META_FILENAME)
  checkCacheFile(metaFile, "provenance record")
  const meta = readProvenance(cacheDir)
  if (meta.owner !== spec.owner || meta.repo !== spec.repo) {
    fail(
      `refusing to load "${safe(githubLabel(spec))}": the cache at ${safe(cacheDir)} records ` +
        `${safe(meta.owner)}/${safe(meta.repo)}, not ${safe(spec.owner)}/${safe(spec.repo)}. ` +
        `Never loading unverified bytes; delete the cache directory to re-fetch`,
    )
  }
  const entryFile = entryFileFor(cacheDir, meta)
  let cached: Buffer
  try {
    cached = fs.readFileSync(entryFile)
  } catch (error) {
    fail(
      `refusing to load "${safe(githubLabel(spec))}": the cache at ${safe(cacheDir)} holds a provenance record ` +
        `but its entry file is unreadable (${safe((error as Error).message)}). ` +
        `Delete the cache directory to re-fetch — a broken cache is never silently re-fetched`,
    )
  }
  const actual = sha256BytesHex(cached)
  if (actual !== meta.sha256.toLowerCase()) {
    fail(
      `refusing to load "${safe(githubLabel(spec))}": the cached bytes at ${safe(entryFile)} do not match the ` +
        `recorded sha256 (recorded ${safe(meta.sha256)}, computed ${actual}). The cache may be corrupt. ` +
        `Never loading unverified bytes and never re-fetching over a mismatch; ` +
        `inspect and delete the cache directory to re-fetch`,
    )
  }
  const provision: string[] = []
  if (meta.layout === "snapshot") {
    provision.push(...(await verifyProvisionedTree(path.join(cacheDir, TREE_DIRNAME), opts)))
  }
  return {
    url: pathToFileURL(entryFile).href,
    cacheDir,
    meta,
    fetched: false,
    ...(provision.length > 0 ? { provision } : {}),
  }
}

async function resolveDefaultBranch(doFetch: FetchLike, spec: GithubSpec, signal: AbortSignal): Promise<string> {
  const hint = `pass an explicit ref: github:${spec.owner}/${spec.repo}@<ref>`
  const url = apiRepoUrl(spec.owner, spec.repo)
  let response: FetchResponseLike
  try {
    response = await doFetch(url, { headers: apiHeaders(), signal, redirect: "error" })
  } catch (error) {
    fail(offlineMessage(`could not resolve the default branch of ${safe(spec.owner)}/${safe(spec.repo)}`, error) + ` Alternatively, ${hint}.`)
  }
  assertSameOrigin(url, response)
  if (!response.ok) {
    fail(`could not resolve the default branch of ${safe(spec.owner)}/${safe(spec.repo)}: HTTP ${response.status}; ${hint}`)
  }
  let data: unknown
  try {
    data = await response.json()
  } catch (error) {
    fail(`could not resolve the default branch of ${safe(spec.owner)}/${safe(spec.repo)}: the response was not JSON (${safe((error as Error).message)}); ${hint}`)
  }
  const branch =
    data !== null && typeof data === "object" && typeof (data as Record<string, unknown>)["default_branch"] === "string"
      ? ((data as Record<string, unknown>)["default_branch"] as string).trim()
      : ""
  if (branch === "" || !isValidRef(branch) || branch.length > MAX_REF) {
    fail(
      `could not resolve the default branch of ${safe(spec.owner)}/${safe(spec.repo)}: the API returned no usable ` +
        `default_branch (${safe(branch, 80)}); ${hint}`,
    )
  }
  return branch
}

async function resolveCommit(
  doFetch: FetchLike,
  spec: GithubSpec,
  ref: string,
  signal: AbortSignal,
): Promise<string> {
  if (COMMIT_PATTERN.test(ref)) {
    return ref.toLowerCase()
  }
  const url = apiCommitUrl(spec.owner, spec.repo, ref)
  let response: FetchResponseLike
  try {
    response = await doFetch(url, { headers: apiHeaders(), signal, redirect: "error" })
  } catch (error) {
    fail(offlineMessage(`could not resolve ${safe(ref)} to a commit for ${safe(spec.owner)}/${safe(spec.repo)}`, error))
  }
  assertSameOrigin(url, response)
  if (!response.ok) {
    fail(`could not resolve ref "${safe(ref)}" to a commit for ${safe(spec.owner)}/${safe(spec.repo)}: HTTP ${response.status}`)
  }
  let data: unknown
  try {
    data = await response.json()
  } catch (error) {
    fail(`could not resolve ref "${safe(ref)}" to a commit: the response was not JSON (${safe((error as Error).message)})`)
  }
  const sha =
    data !== null && typeof data === "object" && typeof (data as Record<string, unknown>)["sha"] === "string"
      ? ((data as Record<string, unknown>)["sha"] as string).trim()
      : ""
  if (!COMMIT_PATTERN.test(sha)) {
    fail(`could not resolve ref "${safe(ref)}" to a commit: the API returned no usable commit sha (${safe(sha, 80)})`)
  }
  return sha.toLowerCase()
}

function atomicWrite(file: string, content: string): void {
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`
  try {
    fs.writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 })
    fs.renameSync(tmp, file)
  } catch (error) {
    try {
      fs.unlinkSync(tmp)
    } catch {
    }
    throw error
  }
}

async function readBodyCapped(response: FetchResponseLike, what: string): Promise<string> {
  const body = response.body
  if (body === null || body === undefined || typeof body.getReader !== "function") {
    const text = await response.text()
    const bytes = Buffer.byteLength(text, "utf8")
    if (bytes > MAX_RESPONSE_BYTES) {
      fail(
        `refusing the response for ${what}: it is ${bytes} bytes, larger than the ${MAX_RESPONSE_BYTES}-byte cap. ` +
          `Nothing was cached and nothing was executed.`,
      )
    }
    return text
  }
  const reader = body.getReader()
  const decoder = new TextDecoder("utf-8")
  let total = 0
  let text = ""
  for (;;) {
    let chunk: { done: boolean; value?: Uint8Array }
    try {
      chunk = await reader.read()
    } catch (error) {
      fail(offlineMessage(`could not read the response body for ${what}`, error))
    }
    if (chunk.done) break
    const value = chunk.value
    if (value !== undefined) {
      total += value.byteLength
      if (total > MAX_RESPONSE_BYTES) {
        try {
          await reader.cancel()
        } catch {
        }
        fail(
          `refusing the response for ${what}: it exceeded the ${MAX_RESPONSE_BYTES}-byte cap after ${total} bytes ` +
            `and reading was stopped mid-body. Nothing was cached and nothing was executed.`,
        )
      }
      text += decoder.decode(value, { stream: true })
    }
  }
  return text + decoder.decode()
}

function declaredContentLength(response: FetchResponseLike): number | null {
  const headers = response.headers
  if (headers === undefined || headers === null) return null
  let raw: unknown
  const get = (headers as { get?: unknown }).get
  if (typeof get === "function") {
    try {
      raw = (get as (name: string) => unknown).call(headers, "content-length")
    } catch {
      return null
    }
  } else {
    for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
      if (key.toLowerCase() === "content-length") {
        raw = value
        break
      }
    }
  }
  if (raw === undefined || raw === null) return null
  const text = String(raw).trim()
  if (!/^\d+$/.test(text)) return null
  const declared = Number(text)
  return Number.isSafeInteger(declared) ? declared : null
}

async function readBodyCappedBytes(response: FetchResponseLike, what: string, cap: number): Promise<Uint8Array> {
  const body = response.body
  if (body === null || body === undefined || typeof body.getReader !== "function") {
    const declared = declaredContentLength(response)
    if (declared !== null && declared > cap) {
      throw new ArchiveError("limit", `the response for ${what} declares ${declared} bytes (content-length), larger than the ${cap}-byte cap`)
    }
    if (typeof response.arrayBuffer !== "function") {
      fail(`could not read the binary response for ${what}: the fetch implementation exposed neither a streaming body nor arrayBuffer()`)
    }
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.byteLength > cap) {
      throw new ArchiveError("limit", `the response for ${what} is ${buffer.byteLength} bytes, larger than the ${cap}-byte cap`)
    }
    return buffer
  }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    let chunk: { done: boolean; value?: Uint8Array }
    try {
      chunk = await reader.read()
    } catch (error) {
      fail(offlineMessage(`could not read the response body for ${what}`, error))
    }
    if (chunk.done) break
    const value = chunk.value
    if (value !== undefined) {
      total += value.byteLength
      if (total > cap) {
        try {
          await reader.cancel()
        } catch {
        }
        throw new ArchiveError("limit", `the response for ${what} exceeded the ${cap}-byte cap after ${total} bytes; reading was stopped mid-body`)
      }
      chunks.push(value)
    }
  }
  return Buffer.concat(chunks)
}

function codeloadUrl(owner: string, repo: string, commit: string): string {
  return `${CODELOAD_ORIGIN}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tar.gz/${commit}`
}

interface SnapshotOutcome {
  ok: boolean
  reason?: string
  files?: ArchiveFile[]
  entryPath?: string
  entryBytes?: Uint8Array
  tarballSha256?: string
  tarballBytes?: number
  treeBytes?: number
}

async function tryFetchSnapshot(
  spec: GithubSpec,
  resolvedCommit: string,
  doFetch: FetchLike,
  signal: AbortSignal,
  limits: GithubSnapshotLimits,
): Promise<SnapshotOutcome> {
  const where = `${safe(spec.owner)}/${safe(spec.repo)} at commit ${safe(resolvedCommit)}`
  const url = codeloadUrl(spec.owner, spec.repo, resolvedCommit)
  let response: FetchResponseLike
  try {
    response = await doFetch(url, {
      headers: { accept: "application/gzip", "user-agent": USER_AGENT },
      signal,
      redirect: "error",
    })
  } catch (error) {
    return { ok: false, reason: `the tarball download of ${where} failed (${safe(error instanceof Error ? error.message : String(error), 120)})` }
  }
  assertSameOrigin(url, response)
  if (!response.ok) {
    return { ok: false, reason: `the tarball of ${where} answered HTTP ${response.status}` }
  }
  let compressed: Uint8Array
  try {
    compressed = await readBodyCappedBytes(response, `the repository tarball of ${where}`, limits.tarballBytes)
  } catch (error) {
    if (error instanceof ArchiveError && error.kind === "limit") {
      return { ok: false, reason: `the tarball of ${where} exceeded the ${limits.tarballBytes}-byte download cap` }
    }
    return { ok: false, reason: `the tarball of ${where} could not be read (${safe(error instanceof Error ? error.message : String(error), 120)})` }
  }
  let contents: ArchiveContents
  try {
    contents = readTarGz(compressed, `${spec.repo}-${resolvedCommit}`, {
      maxBytes: limits.treeBytes,
      maxFiles: limits.files,
    })
  } catch (error) {
    if (!(error instanceof ArchiveError)) throw error
    if (error.kind === "unsafe") {
      fail(
        `refusing the repository snapshot of ${where}: ${safe(error.message)}. ` +
          `An archive that tries to escape its materialization root is never used — nothing was cached and nothing was executed`,
      )
    }
    return { ok: false, reason: `the snapshot of ${where} was refused (${safe(error.message)})` }
  }
  const byPath = new Map(contents.files.map((file) => [file.path, file]))
  const entryPath = candidatePaths(spec).find((candidate) => byPath.has(candidate))
  if (entryPath === undefined) {
    return {
      ok: false,
      reason: `none of the candidate plugin paths is present in the snapshot of ${where}`,
    }
  }
  const entry = byPath.get(entryPath) as ArchiveFile
  return {
    ok: true,
    files: contents.files,
    entryPath,
    entryBytes: entry.bytes,
    tarballSha256: sha256BytesHex(compressed),
    tarballBytes: compressed.byteLength,
    treeBytes: contents.totalBytes,
  }
}

function materializeSnapshot(cacheDir: string, files: ArchiveFile[]): void {
  const treeDir = path.join(cacheDir, TREE_DIRNAME)
  if (fs.existsSync(treeDir)) {
    fail(
      `refusing to write the snapshot cache at ${safe(cacheDir)}: a "${TREE_DIRNAME}" directory is already present ` +
        `without a provenance record; delete the cache directory to re-fetch (an incomplete cache is never overwritten)`,
    )
  }
  const staging = path.join(cacheDir, `${TREE_DIRNAME}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`)
  fs.mkdirSync(staging, { recursive: true, mode: 0o700 })
  try {
    for (const file of files) {
      const target = path.join(staging, ...file.path.split("/"))
      assertInsideRoot(staging, target)
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
      fs.writeFileSync(target, file.bytes, { mode: 0o600 })
    }
    fs.renameSync(staging, treeDir)
  } catch (error) {
    try {
      fs.rmSync(staging, { recursive: true, force: true })
    } catch {
    }
    throw error
  }
}

async function fetchSingleFile(
  spec: GithubSpec,
  ref: string,
  resolvedCommit: string,
  doFetch: FetchLike,
  signal: AbortSignal,
): Promise<{ content: string; contentPath: string }> {
  const tried: string[] = []
  for (const candidate of candidatePaths(spec)) {
    const url = rawUrl(spec.owner, spec.repo, resolvedCommit, candidate)
    let response: FetchResponseLike
    try {
      response = await doFetch(url, {
        headers: { accept: "text/plain", "user-agent": USER_AGENT },
        signal,
        redirect: "error",
      })
    } catch (error) {
      fail(offlineMessage(`could not download ${safe(candidate)} from ${safe(spec.owner)}/${safe(spec.repo)} at commit ${safe(resolvedCommit)}`, error))
    }
    assertSameOrigin(url, response)
    if (response.status === 404) {
      tried.push(`${safe(candidate)} (HTTP 404)`)
      continue
    }
    if (!response.ok) {
      fail(
        `could not download ${safe(candidate)} from ${safe(spec.owner)}/${safe(spec.repo)} at commit ${safe(resolvedCommit)}: HTTP ${response.status}. ` +
          `Cold-cache fetching is fail-closed — oc-bifrost never falls back to another source.`,
      )
    }
    const text = await readBodyCapped(response, `${safe(candidate)} from ${safe(spec.owner)}/${safe(spec.repo)} at commit ${safe(resolvedCommit)}`)
    if (text.trim() === "") {
      tried.push(`${safe(candidate)} (empty response)`)
      continue
    }
    return { content: text, contentPath: candidate }
  }
  if (spec.path !== undefined) {
    fail(
      `plugin file "${safe(spec.path)}" not found in ${safe(spec.owner)}/${safe(spec.repo)} at ref ${safe(ref)}` +
        `${tried.length > 0 ? `: ${tried[0] as string}` : ""}`,
    )
  }
  fail(
    `no plugin file found for ${safe(spec.owner)}/${safe(spec.repo)} at ref ${safe(ref)}. Tried, in order: ${tried.join("; ")}. ` +
      `Pass an explicit path: github:${safe(spec.owner)}/${safe(spec.repo)}#<path>`,
  )
}

async function fetchAndRecord(
  spec: GithubSpec,
  cacheDir: string,
  opts: GithubResolveOptions,
): Promise<GithubResolveResult> {
  const doFetch: FetchLike = opts.fetchImpl ?? globalThis.fetch
  const signal = AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS)
  const limits: GithubSnapshotLimits = {
    tarballBytes: opts.limits?.tarballBytes ?? MAX_TARBALL_BYTES,
    treeBytes: opts.limits?.treeBytes ?? MAX_TREE_BYTES,
    files: opts.limits?.files ?? MAX_TREE_FILES,
  }

  const ref = spec.ref ?? (await resolveDefaultBranch(doFetch, spec, signal))
  const resolvedCommit = await resolveCommit(doFetch, spec, ref, signal)
  const warnings: string[] = []

  const legacyDir = path.join(opts.cacheRoot, githubCacheId(spec))
  if (isEntryFile(path.join(legacyDir, GITHUB_PLUGIN_FILENAME)) || isEntryFile(path.join(legacyDir, META_FILENAME))) {
    warnings.push(
      `a pre-snapshot single-file cache for this spec exists at ${safe(legacyDir)}; it cannot provide sibling files, ` +
        `so it is not used (delete it to reclaim the space)`,
    )
  }

  const fetchedAt = (opts.now ?? (() => new Date()))().toISOString()
  const snapshot = await tryFetchSnapshot(spec, resolvedCommit, doFetch, signal, limits)

  let meta: GithubMeta
  let entryFile: string
  let singleContent = ""
  if (snapshot.ok) {
    const entryBytes = snapshot.entryBytes as Uint8Array
    meta = {
      source: "github",
      owner: spec.owner,
      repo: spec.repo,
      ref,
      resolvedCommit,
      path: snapshot.entryPath as string,
      sha256: sha256BytesHex(entryBytes),
      bytes: entryBytes.byteLength,
      fetchedAt,
      layout: "snapshot",
      tarballSha256: snapshot.tarballSha256,
      tarballBytes: snapshot.tarballBytes,
      files: snapshot.files?.length ?? 0,
      treeBytes: snapshot.treeBytes,
    }
    entryFile = path.join(cacheDir, TREE_DIRNAME, ...(snapshot.entryPath as string).split("/"))
  } else {
    const single = await fetchSingleFile(spec, ref, resolvedCommit, doFetch, signal)
    singleContent = single.content
    meta = {
      source: "github",
      owner: spec.owner,
      repo: spec.repo,
      ref,
      resolvedCommit,
      path: single.contentPath,
      sha256: sha256Hex(single.content),
      bytes: Buffer.byteLength(single.content, "utf8"),
      fetchedAt,
      layout: "single-file",
      snapshotFallback: snapshot.reason,
    }
    entryFile = path.join(cacheDir, GITHUB_PLUGIN_FILENAME)
  }

  const metaFile = path.join(cacheDir, META_FILENAME)
  const provisionModeValue = provisionMode(opts.provision, process.env)
  const provisionRowsWritten: string[] = []
  let provisionRefused: string[] = []
  try {
    validateCacheLevels(opts.cacheRoot, githubCacheLayoutRoot(opts.cacheRoot), cacheDir)
    fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 })
    if (meta.layout === "snapshot") {
      materializeSnapshot(cacheDir, snapshot.files as ArchiveFile[])
    } else {
      atomicWrite(entryFile, singleContent)
    }
    atomicWrite(metaFile, `${JSON.stringify(meta, null, 2)}\n`)
    try {
      fs.chmodSync(entryFile, 0o600)
      fs.chmodSync(metaFile, 0o600)
      fs.chmodSync(cacheDir, 0o700)
    } catch {
    }
  } catch (error) {
    const treeDir = path.join(cacheDir, TREE_DIRNAME)
    for (const victim of [entryFile, metaFile, treeDir]) {
      try {
        fs.rmSync(victim, { recursive: true, force: true })
      } catch {
      }
    }
    try {
      for (const name of fs.readdirSync(cacheDir)) {
        if (
          name.startsWith(`${TREE_DIRNAME}.tmp-`) ||
          name.startsWith(`${GITHUB_PLUGIN_FILENAME}.tmp-`) ||
          name.startsWith(`${META_FILENAME}.tmp-`)
        ) {
          fs.rmSync(path.join(cacheDir, name), { recursive: true, force: true })
        }
      }
    } catch {
    }
    fail(
      `could not write the github: cache at ${safe(cacheDir)}: ${safe((error as Error).message, 400)}; ` +
        `partial state was removed — nothing will be executed from an incomplete cache`,
    )
  }
  if (provisionModeValue !== "off") {
    if (meta.layout !== "snapshot") {
      provisionRowsWritten.push("provision skipped: no package.json")
    } else {
      const treeDir = path.join(cacheDir, TREE_DIRNAME)
      const declared = readDeclaredDeps(treeDir)
      if (declared === null) {
        provisionRowsWritten.push("provision skipped: no package.json")
      } else {
        const report = await provisionTree(treeDir, {
          hostStores: opts.hostStores ?? [defaultHostStoreRoot()],
          npm: provisionModeValue === "npm",
        })
        provisionRowsWritten.push(...provisionRows(report, provisionModeValue))
        provisionRefused = report.refused
        if (report.actions.length > 0) {
          const markerFailure = writeMarker(treeDir, report)
          if (markerFailure !== null) provisionRowsWritten.push(`provision refused - ${markerFailure}`)
        }
      }
    }
  }
  if (opts.strict === true && provisionRefused.length > 0) fail(provisionRow(provisionRefused[0] as string, provisionModeValue))
  return {
    url: pathToFileURL(entryFile).href,
    cacheDir,
    meta,
    fetched: true,
    warnings,
    ...(provisionRowsWritten.length > 0 ? { provision: provisionRowsWritten } : {}),
  }
}

export async function resolveGithubPlugin(
  spec: GithubSpec,
  opts: GithubResolveOptions,
): Promise<GithubResolveResult> {
  const layoutRoot = githubCacheLayoutRoot(opts.cacheRoot)
  const cacheDir = path.join(layoutRoot, githubCacheId(spec))
  validateCacheLevels(opts.cacheRoot, layoutRoot, cacheDir)
  const pluginFile = path.join(cacheDir, GITHUB_PLUGIN_FILENAME)
  const metaFile = path.join(cacheDir, META_FILENAME)
  if (isEntryFile(pluginFile) || isEntryFile(metaFile)) return loadVerified(spec, cacheDir, opts)
  if (opts.trusted !== true) fail(consentMessage(spec))
  const existing = inflightFetches.get(cacheDir)
  if (existing !== undefined) return existing
  const promise = fetchAndRecord(spec, cacheDir, opts).finally(() => {
    inflightFetches.delete(cacheDir)
  })
  inflightFetches.set(cacheDir, promise)
  return promise
}
