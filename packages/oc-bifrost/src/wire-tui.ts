import { readFile, rename, stat, unlink, writeFile } from "node:fs/promises"
import { readFileSync, statSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

export const WRAPPER_MARKER = "// oc-bifrost: managed TUI entry"

const LEGACY_WRAPPER_CONTENT = 'export { default } from "./src/tui/index.tsx";\n'

export function wrapperContent(target: string): string {
  return `${WRAPPER_MARKER}\n` + `export { default } from "./${target.replace(/^\.\//, "")}";\n`
}

function isManagedWrapper(content: string): boolean {
  return content.startsWith(`${WRAPPER_MARKER}\n`) || content === LEGACY_WRAPPER_CONTENT
}

export const SERVER_WRAPPER_MARKER = "// oc-bifrost: managed server entry"

export function serverWrapperContent(target: string): string {
  return `${SERVER_WRAPPER_MARKER}\n` + `export { default } from "./${target.replace(/^\.\//, "")}";\n`
}

function isManagedServerWrapper(content: string): boolean {
  return content.startsWith(`${SERVER_WRAPPER_MARKER}\n`)
}

const USER_SERVER_ENTRIES = [
  "index.tsx",
  "index.js",
  "index.mjs",
  "index.cjs",
  "plugin.ts",
  "plugin.tsx",
  "plugin.js",
  "plugin.mjs",
  "plugin.cjs",
] as const

function treeHasFile(dir: string, name: string): boolean {
  try {
    return statSync(join(dir, name)).isFile()
  } catch {
    return false
  }
}

export const CREATED_KEY_MARKER = "// oc-bifrost: managed TUI entry (key auto-created; safe to remove with it)"

export const ENTRY_MARKER = "// oc-bifrost: managed TUI entry"

const MAX_ATTEMPTS = 3
const FALLBACK_INDENT = "  "

export interface WireTuiSeam {
  beforeWrite?: () => void | Promise<void>
  beforeRename?: () => void | Promise<void>
}

let testSeam: WireTuiSeam | null = null

export function __setWireTuiSeamForTests(seam: WireTuiSeam | null): void {
  testSeam = seam
}

function refuse(path: string, why: string): never {
  throw new Error(`[oc-bifrost] refusing to touch ${path}: ${why}`)
}

function isMissing(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as NodeJS.ErrnoException).code === "ENOENT"
}


interface Tok {
  kind: "ws" | "comment" | "string" | "comma" | "bracket" | "other"
  start: number
  end: number
  text: string
}

function tokenize(text: string, path: string): Tok[] {
  const toks: Tok[] = []
  let i = 0
  while (i < text.length) {
    const c = text[i]!
    if (c === " " || c === "\t" || c === "\r" || c === "\n") {
      let j = i + 1
      while (j < text.length && (text[j] === " " || text[j] === "\t" || text[j] === "\r" || text[j] === "\n")) j++
      toks.push({ kind: "ws", start: i, end: j, text: text.slice(i, j) })
      i = j
    } else if (c === "/" && text[i + 1] === "/") {
      let j = i + 2
      while (j < text.length && text[j] !== "\n") j++
      if (j < text.length) j++
      toks.push({ kind: "comment", start: i, end: j, text: text.slice(i, j) })
      i = j
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2)
      if (end === -1) refuse(path, "unterminated /* block comment")
      const j = end + 2
      toks.push({ kind: "comment", start: i, end: j, text: text.slice(i, j) })
      i = j
    } else if (c === '"' || c === "'") {
      const quote = c
      let j = i + 1
      let closed = false
      while (j < text.length) {
        const ch = text[j]!
        if (ch === "\\") {
          j += 2
          continue
        }
        if (ch === quote) {
          closed = true
          j++
          break
        }
        j++
      }
      if (!closed) refuse(path, "unterminated string")
      toks.push({ kind: "string", start: i, end: j, text: text.slice(i, j) })
      i = j
    } else if (c === ",") {
      toks.push({ kind: "comma", start: i, end: i + 1, text: "," })
      i++
    } else if (c === "{" || c === "}" || c === "[" || c === "]") {
      toks.push({ kind: "bracket", start: i, end: i + 1, text: c })
      i++
    } else {
      toks.push({ kind: "other", start: i, end: i + 1, text: c })
      i++
    }
  }
  return toks
}

function skipWsAndComments(toks: Tok[], i: number): number {
  while (i < toks.length && (toks[i]!.kind === "ws" || toks[i]!.kind === "comment")) i++
  return i
}

function skipWsCommentsText(text: string, i: number, path: string): number {
  while (i < text.length) {
    const c = text[i]!
    if (c === " " || c === "\t" || c === "\r" || c === "\n") {
      i++
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2)
      if (end === -1) refuse(path, "unterminated /* block comment")
      i = end + 2
    } else {
      break
    }
  }
  return i
}

function validateTopObject(text: string, toks: Tok[], path: string): void {
  const first = skipWsAndComments(toks, 0)
  const f = toks[first]
  if (!f || f.kind !== "bracket" || f.text !== "{") refuse(path, "the file is not a JSONC object")
  let depth = 0
  let sealed = false
  for (const t of toks) {
    if (sealed) {
      if (t.kind !== "ws" && t.kind !== "comment") refuse(path, "unexpected content after the top-level object")
      continue
    }
    if (t.kind !== "bracket") continue
    if (t.text === "{" || t.text === "[") depth++
    else {
      depth--
      if (depth < 0) refuse(path, "unbalanced brackets")
      if (depth === 0) sealed = true
    }
  }
  if (!sealed) refuse(path, "unbalanced brackets (no top-level close)")
}

interface PluginsSegment {
  keyTok: Tok
  openTok: Tok
  closeTok: Tok
}

function locatePlugins(toks: Tok[], path: string): PluginsSegment | null {
  let depth = 0
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!
    if (t.kind === "bracket") {
      depth += t.text === "{" || t.text === "[" ? 1 : -1
      continue
    }
    if (t.kind !== "string" || depth !== 1) continue
    const name = t.text
    if (name !== '"plugins"' && name !== "'plugins'") continue
    const nxt = skipWsAndComments(toks, i + 1)
    const colon = toks[nxt]
    if (!colon || colon.kind !== "other" || colon.text !== ":") continue
    const openIdx = skipWsAndComments(toks, nxt + 1)
    const open = toks[openIdx]
    if (!open || open.kind !== "bracket" || open.text !== "[") refuse(path, `"plugins" must be an array`)
    let d = 1
    let closeIdx = -1
    for (let j = openIdx + 1; j < toks.length; j++) {
      const b = toks[j]!
      if (b.kind !== "bracket") continue
      if (b.text === "{" || b.text === "[") d++
      else if (--d === 0) {
        closeIdx = j
        break
      }
    }
    if (closeIdx === -1) refuse(path, `the "plugins" array is unbalanced`)
    return { keyTok: t, openTok: open, closeTok: toks[closeIdx]! }
  }
  return null
}

function locateSchema(toks: Tok[], path: string): { valueEnd: number } | null {
  let depth = 0
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!
    if (t.kind === "bracket") {
      depth += t.text === "{" || t.text === "[" ? 1 : -1
      continue
    }
    if (t.kind !== "string" || depth !== 1) continue
    if (t.text !== '"$schema"' && t.text !== "'$schema'") continue
    const nxt = skipWsAndComments(toks, i + 1)
    const colon = toks[nxt]
    if (!colon || colon.kind !== "other" || colon.text !== ":") continue
    const valIdx = skipWsAndComments(toks, nxt + 1)
    const val = toks[valIdx]
    if (!val || val.kind !== "string") return null
    return { valueEnd: val.end }
  }
  return null
}

function detectIndent(text: string, afterBrace: number): string {
  const nl = text.indexOf("\n", afterBrace)
  if (nl === -1) return FALLBACK_INDENT
  let j = nl + 1
  let indent = ""
  while (j < text.length && (text[j] === " " || text[j] === "\t")) {
    indent += text[j]!
    j++
  }
  if (indent.length === 0 || indent.length > 8) return FALLBACK_INDENT
  return indent
}

function indexOfTok(toks: Tok[], target: Tok): number {
  for (let i = 0; i < toks.length; i++) if (toks[i] === target) return i
  return -1
}

function cleanComment(raw: string): string {
  return raw.replace(/^\/\//, "").trim()
}

function markerKind(commentText: string): "created" | "entry" | null {
  const c = cleanComment(commentText)
  if (c === cleanComment(CREATED_KEY_MARKER)) return "created"
  const entry = cleanComment(ENTRY_MARKER)
  if (c === entry || c.startsWith(`${entry} [`)) return "entry"
  return null
}

function markerKey(commentText: string): string | null {
  const c = cleanComment(commentText)
  const prefix = `${cleanComment(ENTRY_MARKER)} [`
  if (!c.startsWith(prefix) || !c.endsWith("]")) return null
  const key = c.slice(prefix.length, c.length - 1)
  return key === "" ? null : key
}

function stringValue(text: string): string | null {
  const quote = text[0]
  if ((quote !== '"' && quote !== "'") || text.length < 2 || text[text.length - 1] !== quote) return null
  const simple: Record<string, string> = { '"': '"', "'": "'", "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" }
  let out = ""
  for (let i = 1; i < text.length - 1; i++) {
    const c = text[i]!
    if (c !== "\\") {
      out += c
      continue
    }
    i++
    const e = text[i]
    if (e === undefined) return null
    if (e === "u") {
      const hex = text.slice(i + 1, i + 5)
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) return null
      out += String.fromCharCode(parseInt(hex, 16))
      i += 4
      continue
    }
    const decoded = simple[e]
    if (decoded === undefined) return null
    out += decoded
  }
  return out
}

function mergePluginsEntry(text: string, entry: string, path: string, key?: string): string | null {
  const toks = tokenize(text, path)
  validateTopObject(text, toks, path)
  const seg = locatePlugins(toks, path)
  const quoted = JSON.stringify(entry)
  const marker = key === undefined ? ENTRY_MARKER : `${ENTRY_MARKER} [${key}]`
  const braceTok = toks[skipWsAndComments(toks, 0)]!
  const ind2 = detectIndent(text, braceTok.end) + FALLBACK_INDENT

  if (seg) {
    const startIdx = indexOfTok(toks, seg.openTok)
    const endIdx = indexOfTok(toks, seg.closeTok)
    let lastSig: Tok | null = null
    let depth = 1
    for (let i = startIdx + 1; i < endIdx; i++) {
      const t = toks[i]!
      if (t.kind === "bracket") {
        depth += t.text === "{" || t.text === "[" ? 1 : -1
        continue
      }
      if (depth !== 1) continue
      if (t.kind === "string" && stringValue(t.text) === entry) return null
      if (t.kind !== "ws" && t.kind !== "comment") lastSig = t
    }
    let unit: string
    if (!lastSig) {
      unit = `${marker}\n${quoted}`
    } else if (lastSig.kind === "comma") {
      unit = `\n${ind2}${marker}\n${ind2}${quoted}`
    } else {
      unit = `,\n${ind2}${marker}\n${ind2}${quoted}`
    }
    return text.slice(0, seg.closeTok.start) + unit + text.slice(seg.closeTok.start)
  }

  const ind = detectIndent(text, braceTok.end)
  const entryLine = key === undefined ? quoted : `${marker}\n${ind}${FALLBACK_INDENT}${quoted}`
  const unitBody = `\n${ind}"plugins": [\n${ind}${FALLBACK_INDENT}${CREATED_KEY_MARKER}\n${ind}${FALLBACK_INDENT}${entryLine}\n${ind}]`
  const schema = locateSchema(toks, path)
  let at: number
  let sep = ""
  if (schema) {
    const nxt = skipWsCommentsText(text, schema.valueEnd, path)
    if (nxt < text.length && text[nxt] === ",") {
      at = nxt + 1
      const after = skipWsCommentsText(text, at, path)
      if (after < text.length && text[after] !== "}") sep = ","
    } else if (nxt >= text.length || text[nxt] === "}") {
      at = schema.valueEnd
    } else {
      refuse(path, `cannot find a safe place to insert the "plugins" key after "$schema"`)
    }
  } else {
    at = braceTok.end
    const nxt = skipWsCommentsText(text, at, path)
    if (nxt >= text.length || text[nxt] === "}") sep = ""
    else sep = ","
  }
  return text.slice(0, at) + unitBody + sep + text.slice(at)
}

function unmergePlugins(
  text: string,
  path: string,
  claim?: (value: string, key: string | null) => boolean,
): string | null {
  const toks = tokenize(text, path)
  validateTopObject(text, toks, path)
  const seg = locatePlugins(toks, path)
  if (!seg) return null

  const startIdx = indexOfTok(toks, seg.openTok)
  const endIdx = indexOfTok(toks, seg.closeTok)

  const spans: Array<[number, number]> = []
  let createdSeen = false
  let removedAny = false
  let depth = 1
  for (let i = startIdx + 1; i < endIdx; i++) {
    const t = toks[i]!
    if (t.kind === "bracket") {
      depth += t.text === "{" || t.text === "[" ? 1 : -1
      continue
    }
    if (depth !== 1 || t.kind !== "comment") continue
    const kind = markerKind(t.text)
    if (!kind) continue
    let j = i + 1
    while (j < endIdx && toks[j]!.kind === "ws") j++
    const candidate = toks[j]
    if (claim !== undefined) {
      const value = candidate && candidate.kind === "string" ? stringValue(candidate.text) : null
      if (value === null || !claim(value, markerKey(t.text))) continue
    }
    if (kind === "created") createdSeen = true
    let p = i - 1
    while (p >= 0 && toks[p]!.kind === "ws") p--
    const prev = toks[p]
    let spanStart = t.start
    const ownsLeading = prev !== undefined && prev.kind === "comma"
    if (ownsLeading) spanStart = prev.start
    else if (prev) spanStart = prev.end
    let spanEnd = t.end
    if (candidate && candidate.kind === "string") {
      spanEnd = candidate.end
      let k = j + 1
      while (k < endIdx && toks[k]!.kind === "ws") k++
      const after = toks[k]
      if (after && after.kind === "comma" && !ownsLeading) spanEnd = after.end
      j = k
    }
    spans.push([spanStart, spanEnd])
    removedAny = true
    i = candidate && candidate.kind === "string" ? j : j - 1
  }
  if (!removedAny) return null

  const covered = (pos: number): boolean => spans.some(([a, b]) => pos >= a && pos < b)
  let residualSignificant = false
  for (let i = startIdx + 1; i < endIdx && !residualSignificant; i++) {
    const t = toks[i]!
    if (covered(t.start)) continue
    if (t.kind !== "ws" && t.kind !== "comment") residualSignificant = true
  }

  if (!residualSignificant && createdSeen) {
    const keyStart = seg.keyTok.start
    const nl = text.lastIndexOf("\n", keyStart - 1)
    if (nl === -1) refuse(path, `cannot confidently locate the start of the auto-created "plugins" key`)
    const between = text.slice(nl + 1, keyStart)
    if (between.trim() !== "") refuse(path, `cannot confidently unwire: other content shares the line with the auto-created "plugins" key`)
    const closeEnd = seg.closeTok.end
    let end = closeEnd
    if (text[closeEnd] === ",") end = closeEnd + 1
    else {
      const nxt = skipWsCommentsText(text, closeEnd, path)
      if (nxt < text.length && text[nxt] !== "}") refuse(path, `cannot confidently unwire: unexpected content after the auto-created "plugins" key`)
    }
    return text.slice(0, nl) + text.slice(end)
  }

  spans.sort((a, b) => a[0] - b[0])
  const merged: Array<[number, number]> = []
  for (const span of spans) {
    const last = merged[merged.length - 1]
    if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1])
    else merged.push([span[0], span[1]])
  }
  let out = ""
  let cursor = 0
  for (const [a, b] of merged) {
    out += text.slice(cursor, a)
    cursor = b
  }
  return out + text.slice(cursor)
}

function validateSpliced(text: string, path: string): void {
  const toks = tokenize(text, path)
  validateTopObject(text, toks, path)
  const seg = locatePlugins(toks, path)
  if (!seg) return
  const startIdx = indexOfTok(toks, seg.openTok)
  const endIdx = indexOfTok(toks, seg.closeTok)
  let expectValue = true
  for (let i = startIdx + 1; i < endIdx; i++) {
    const t = toks[i]!
    if (t.kind === "ws" || t.kind === "comment") continue
    if (t.kind === "comma") {
      if (expectValue) refuse(path, `the spliced "plugins" array has a stray or doubled comma`)
      expectValue = true
      continue
    }
    if (!expectValue) refuse(path, `the spliced "plugins" array is missing a comma between entries`)
    if (t.kind === "bracket") {
      const open = t.text === "{" || t.text === "["
      if (!open) refuse(path, `the spliced "plugins" array is unbalanced`)
      let d = 1
      while (i + 1 < endIdx) {
        i++
        const b = toks[i]!
        if (b.kind === "bracket") d += b.text === "{" || b.text === "[" ? 1 : -1
        if (d === 0) break
      }
      if (d !== 0) refuse(path, `the spliced "plugins" array is unbalanced`)
    }
    expectValue = false
  }
}

async function readMergeWriteStable(
  cliJsonPath: string,
  missing: "refuse" | "noop",
  transform: (text: string) => string | null,
): Promise<boolean> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let before
    try {
      before = await stat(cliJsonPath)
    } catch (e) {
      if (isMissing(e) && missing === "noop") return false
      refuse(cliJsonPath, `cannot stat the file: ${e instanceof Error ? e.message : String(e)}`)
    }
    let text: string
    try {
      text = await readFile(cliJsonPath, "utf8")
    } catch (e) {
      refuse(cliJsonPath, `cannot read the file: ${e instanceof Error ? e.message : String(e)}`)
    }
    const next = transform(text)
    if (next === null) return false
    validateSpliced(next, cliJsonPath)
    if (testSeam?.beforeWrite) await testSeam.beforeWrite()
    const tmp = join(dirname(cliJsonPath), `.${basename(cliJsonPath)}.oc-bifrost-${process.pid}-${attempt}-${Date.now()}.tmp`)
    try {
      await writeFile(tmp, next, "utf8")
    } catch (e) {
      await unlink(tmp).catch(() => {})
      refuse(cliJsonPath, `cannot write the file: ${e instanceof Error ? e.message : String(e)}`)
    }
    try {
      if (testSeam?.beforeRename) await testSeam.beforeRename()
    } catch (e) {
      await unlink(tmp).catch(() => {})
      throw e
    }
    const after = await stat(cliJsonPath).catch(() => null)
    if (after === null) {
      await unlink(tmp).catch(() => {})
      refuse(cliJsonPath, "the file disappeared between read and write")
    }
    if (before.mtimeMs !== after.mtimeMs || before.size !== after.size) {
      await unlink(tmp).catch(() => {})
      if (attempt === MAX_ATTEMPTS) {
        refuse(
          cliJsonPath,
          `the file changed concurrently on all ${MAX_ATTEMPTS} attempts (mtime moved between read and write); nothing was written - re-run to retry`,
        )
      }
      continue
    }
    try {
      await rename(tmp, cliJsonPath)
    } catch (e) {
      await unlink(tmp).catch(() => {})
      refuse(cliJsonPath, `cannot write the file: ${e instanceof Error ? e.message : String(e)}`)
    }
    return true
  }
  return false
}

function stripDotSlash(p: string): string {
  return p.startsWith("./") ? p.slice(2) : p
}

function runnableExportPath(value: unknown): string | null {
  if (typeof value === "string") return stripDotSlash(value)
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  for (const key of ["import", "default", "require"]) {
    const candidate = record[key]
    if (typeof candidate === "string") return stripDotSlash(candidate)
  }
  return null
}

function realFileInsideTree(treeDir: string, candidate: string): string | null {
  const resolved = resolve(treeDir, candidate)
  const rel = relative(treeDir, resolved)
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null
  try {
    if (!statSync(resolved).isFile()) return null
  } catch {
    return null
  }
  return rel.split(sep).join("/")
}

const DISCOVERED_TUI = "src/tui/index.tsx"

type TuiTarget =
  | { kind: "found"; target: string }
  | { kind: "declared-missing"; declared: string }
  | { kind: "none" }

function tuiTarget(treeDir: string): TuiTarget {
  const declarations: string[] = []
  let manifest: Record<string, unknown> | null = null
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(treeDir, "package.json"), "utf8"))
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      manifest = parsed as Record<string, unknown>
    }
  } catch {
  }
  if (manifest !== null) {
    const exportsValue = manifest.exports
    if (exportsValue !== null && typeof exportsValue === "object" && !Array.isArray(exportsValue)) {
      const fromExport = runnableExportPath((exportsValue as Record<string, unknown>)!["./tui"])
      if (fromExport !== null) declarations.push(fromExport)
    }
    if (typeof manifest.tui === "string") declarations.push(stripDotSlash(manifest.tui))
  }
  for (const declared of declarations) {
    const target = realFileInsideTree(treeDir, declared)
    if (target !== null) return { kind: "found", target }
  }
  const discovered = realFileInsideTree(treeDir, DISCOVERED_TUI)
  if (discovered !== null) return { kind: "found", target: discovered }
  if (declarations.length > 0) return { kind: "declared-missing", declared: declarations[0]! }
  return { kind: "none" }
}

type WrapperStep =
  | { kind: "wrapped"; wrapper: string }
  | { kind: "present" }
  | { kind: "absent" }
  | { kind: "stale-removed" }

async function removeManagedWrapper(wrapperPath: string): Promise<void> {
  try {
    await unlink(wrapperPath)
  } catch (e) {
    throw new Error(
      `[oc-bifrost] refusing to remove the stale managed TUI wrapper ${wrapperPath}: ${e instanceof Error ? e.message : String(e)}`,
    )
  }
}

async function ensureWrapper(treeDir: string): Promise<WrapperStep> {
  const wrapperPath = join(treeDir, "tui.tsx")

  const target = tuiTarget(treeDir)

  let wrapperIsFile = false
  let existingWrapper: string | null = null
  try {
    wrapperIsFile = statSync(wrapperPath).isFile()
    if (wrapperIsFile) existingWrapper = readFileSync(wrapperPath, "utf8")
  } catch {
  }
  const managedWrapper = existingWrapper !== null && isManagedWrapper(existingWrapper)

  let userTs = false
  try {
    userTs = statSync(join(treeDir, "tui.ts")).isFile()
  } catch {
    userTs = false
  }
  if (userTs) {
    if (managedWrapper) await removeManagedWrapper(wrapperPath)
    return { kind: "present" }
  }

  if (managedWrapper) {
    if (target.kind === "none") {
      await removeManagedWrapper(wrapperPath)
      return { kind: "stale-removed" }
    }
    if (target.kind === "declared-missing") {
      throw new Error(
        `[oc-bifrost] refusing to rewrite TUI wrapper ${wrapperPath}: the tree declares "./tui" at ` +
          `"${target.declared}", which is not a real file inside ${treeDir}`,
      )
    }
    const desired = wrapperContent(target.target)
    if (existingWrapper === desired) return { kind: "present" }
    try {
      await writeFile(wrapperPath, desired, "utf8")
    } catch (e) {
      throw new Error(
        `[oc-bifrost] refusing to rewrite TUI wrapper ${wrapperPath}: ${e instanceof Error ? e.message : String(e)}`,
      )
    }
    return { kind: "wrapped", wrapper: wrapperPath }
  }
  if (wrapperIsFile) return { kind: "present" }

  let blockedByDirectory = false
  try {
    blockedByDirectory = statSync(wrapperPath).isDirectory()
  } catch {
    blockedByDirectory = false
  }
  if (blockedByDirectory) {
    throw new Error(`[oc-bifrost] refusing to create TUI wrapper ${wrapperPath}: a directory occupies that path`)
  }
  if (target.kind === "none") return { kind: "absent" }
  if (target.kind === "declared-missing") {
    throw new Error(
      `[oc-bifrost] refusing to create TUI wrapper ${wrapperPath}: the tree declares "./tui" at ` +
        `"${target.declared}", which is not a real file inside ${treeDir}`,
    )
  }
  try {
    await writeFile(wrapperPath, wrapperContent(target.target), "utf8")
  } catch (e) {
    throw new Error(
      `[oc-bifrost] refusing to create TUI wrapper ${wrapperPath}: ${e instanceof Error ? e.message : String(e)}`,
    )
  }
  return { kind: "wrapped", wrapper: wrapperPath }
}

type ServerEntryStep = { kind: "wrapped"; wrapper: string } | { kind: "present" } | { kind: "removed" }

async function ensureServerEntry(treeDir: string, serverEntry: string): Promise<ServerEntryStep> {
  const declared = serverEntry.replace(/^\.\//, "")
  const target = !declared.includes("\\") ? realFileInsideTree(treeDir, declared) : null
  if (target === null) {
    throw new Error(
      `[oc-bifrost] refusing to create server-entry wrapper ${join(treeDir, "index.ts")}: ` +
        `the declared server entry "${declared}" is not a real file inside ${treeDir}`,
    )
  }
  const wrapperPath = join(treeDir, "index.ts")
  let existing: string | null = null
  let wrapperIsFile = false
  try {
    wrapperIsFile = statSync(wrapperPath).isFile()
    if (wrapperIsFile) existing = readFileSync(wrapperPath, "utf8")
  } catch {
  }
  const managed = existing !== null && isManagedServerWrapper(existing)
  const userSibling = USER_SERVER_ENTRIES.some((name) => treeHasFile(treeDir, name))
  if (wrapperIsFile && !managed) return { kind: "present" }
  if (userSibling) {
    if (managed) {
      try {
        await unlink(wrapperPath)
      } catch (e) {
        throw new Error(
          `[oc-bifrost] refusing to remove the stale managed server entry ${wrapperPath}: ${e instanceof Error ? e.message : String(e)}`,
        )
      }
      return { kind: "removed" }
    }
    return { kind: "present" }
  }
  if (managed) {
    const desired = serverWrapperContent(target)
    if (existing === desired) return { kind: "present" }
    try {
      await writeFile(wrapperPath, desired, "utf8")
    } catch (e) {
      throw new Error(
        `[oc-bifrost] refusing to rewrite server-entry wrapper ${wrapperPath}: ${e instanceof Error ? e.message : String(e)}`,
      )
    }
    return { kind: "wrapped", wrapper: wrapperPath }
  }
  if (wrapperIsFile) return { kind: "present" }
  let blockedByDirectory = false
  try {
    blockedByDirectory = statSync(wrapperPath).isDirectory()
  } catch {
    blockedByDirectory = false
  }
  if (blockedByDirectory) {
    throw new Error(`[oc-bifrost] refusing to create server-entry wrapper ${wrapperPath}: a directory occupies that path`)
  }
  try {
    await writeFile(wrapperPath, serverWrapperContent(target), "utf8")
  } catch (e) {
    throw new Error(
      `[oc-bifrost] refusing to create server-entry wrapper ${wrapperPath}: ${e instanceof Error ? e.message : String(e)}`,
    )
  }
  return { kind: "wrapped", wrapper: wrapperPath }
}

export type WireTuiOutcome =
  | { kind: "wired"; wrapper: string | null; entry: string; serverEntry: string | null }
  | { kind: "skipped"; reason: string }

async function treeIsRegistered(cliJsonPath: string, entry: string): Promise<boolean> {
  let text: string
  try {
    text = await readFile(cliJsonPath, "utf8")
  } catch {
    return false
  }
  try {
    const toks = tokenize(text, cliJsonPath)
    validateTopObject(text, toks, cliJsonPath)
    const seg = locatePlugins(toks, cliJsonPath)
    if (!seg) return false
    const startIdx = indexOfTok(toks, seg.openTok)
    const endIdx = indexOfTok(toks, seg.closeTok)
    let depth = 1
    for (let i = startIdx + 1; i < endIdx; i++) {
      const t = toks[i]!
      if (t.kind === "bracket") {
        depth += t.text === "{" || t.text === "[" ? 1 : -1
        continue
      }
      if (depth === 1 && t.kind === "string" && stringValue(t.text) === entry) return true
    }
    return false
  } catch {
    return false
  }
}

function cacheDirSegments(fileUrl: string): string[] | null {
  try {
    return basename(dirname(fileURLToPath(fileUrl))).split("--")
  } catch {
    return null
  }
}

function stripCacheDigest(segment: string): string {
  return segment.replace(/-[0-9a-f]{16}$/, "")
}

function prunePreviousManaged(
  text: string,
  path: string,
  entry: string,
  treeFamily: string | undefined,
  pluginKey: string | undefined,
): string {
  const family = treeFamily ?? ""
  const keyId = pluginKey ?? ""
  if (family === "" && keyId === "") return text
  const ours = cacheDirSegments(entry)
  const claim = (value: string, key: string | null): boolean => {
    if (key !== null) return keyId !== "" && key === keyId && value !== entry
    if (value === entry || !value.startsWith("file://")) return false
    if (family === "" || !value.includes(`/${family}`)) return false
    if (!ours || ours.length !== 4) return false
    const cand = cacheDirSegments(value)
    if (!cand || cand.length !== 4) return false
    if (cand[0] !== ours[0] || cand[1] !== ours[1]) return false
    return stripCacheDigest(cand[3]!) === stripCacheDigest(ours[3]!)
  }
  return unmergePlugins(text, path, claim) ?? text
}

export async function wireTui(
  treeDir: string,
  cliJsonPath: string,
  opts?: { treeFamily?: string; pluginKey?: string; serverEntry?: string },
): Promise<WireTuiOutcome> {
  const step = await ensureWrapper(treeDir)
  if (step.kind === "absent" || step.kind === "stale-removed") {
    const entry = pathToFileURL(treeDir).href
    const unwired = (await treeIsRegistered(cliJsonPath, entry)) && (await unwireTui(cliJsonPath, entry))
    return {
      kind: "skipped",
      reason:
        step.kind === "stale-removed"
          ? `no TUI entry found in ${treeDir}; removed the stale managed tui.tsx` +
            (unwired ? " and unwired the tree" : "; no managed cli.json entry was unwired")
          : `no TUI entry found in ${treeDir}; nothing to wire`,
    }
  }
  let serverWrapper: string | null = null
  if (opts?.serverEntry !== undefined) {
    const server = await ensureServerEntry(treeDir, opts.serverEntry)
    if (server.kind === "wrapped") serverWrapper = server.wrapper
  }
  const entry = pathToFileURL(treeDir).href
  await readMergeWriteStable(cliJsonPath, "refuse", (text) => {
    const pruned = prunePreviousManaged(text, cliJsonPath, entry, opts?.treeFamily, opts?.pluginKey)
    const merged = mergePluginsEntry(pruned, entry, cliJsonPath, opts?.pluginKey)
    if (merged !== null) return merged
    return pruned === text ? null : pruned
  })
  return { kind: "wired", wrapper: step.kind === "wrapped" ? step.wrapper : null, entry, serverEntry: serverWrapper }
}

export async function unwireTui(cliJsonPath: string, entry?: string): Promise<boolean> {
  return readMergeWriteStable(cliJsonPath, "noop", (text) =>
    unmergePlugins(text, cliJsonPath, entry === undefined ? undefined : (value) => value === entry),
  )
}