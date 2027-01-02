#!/usr/bin/env node
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { PLAN, ROOT, checkPlan, workspaceDirs } from "./workspace-plan.mjs"

const SELF = fileURLToPath(import.meta.url)
const ROOT_PREFIX = "oc-collections-test-"
const USAGE = "usage: node scripts/test-isolated.mjs [--serial] [--package <name>]"
const DEFAULT_CONCURRENCY = 4
const APP_ENV_PREFIXES = ["OC_", "OPENCODE_", "JANUA_", "REA_SHIM_"]
const MANAGED_KEYS = new Set([
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
  "TMP",
  "TEMP",
  "TMPDIR",
  "HOMEDRIVE",
  "HOMEPATH",
  "JANUA_HOME",
  "OC_PHONE_LINK_DATA_DIR",
  "OPENCODE_CONFIG_DIR",
  "NPM_CONFIG_CACHE",
  "NPM_CONFIG_USERCONFIG",
  "BUN_INSTALL_CACHE_DIR",
  "REA_SHIM_HOME",
  "OC_TALK_STATE_FILE",
  "OC_FLIGHT_DECK_OWNED_CACHE_DIR",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_NOSYSTEM",
  "GIT_CONFIG_COUNT",
  "GIT_TERMINAL_PROMPT",
  "GCM_INTERACTIVE",
  "GIT_INDEX_FILE",
  "NODE_TEST_CONTEXT",
  "NODE_TEST_WORKER_ID",
])

function safeName(name) {
  return String(name).replace(/[^A-Za-z0-9._-]/g, "_")
}

function mkdirp(dir) {
  fs.mkdirSync(dir, { recursive: true })
}

export function workspaceLayout(root, name) {
  const ws = path.join(root, "workspaces", safeName(name))
  return {
    root: ws,
    home: path.join(ws, "home"),
    config: path.join(ws, "config"),
    data: path.join(ws, "data"),
    cache: path.join(ws, "cache"),
    state: path.join(ws, "state"),
    tmp: path.join(ws, "tmp"),
    appData: path.join(ws, "appdata", "Roaming"),
    localAppData: path.join(ws, "appdata", "Local"),
    phoneLink: path.join(ws, "app", "OCPhoneLink"),
    janua: path.join(ws, "app", "janua"),
    npmCache: path.join(ws, "app", "npm-cache"),
    reaShim: path.join(ws, "app", "rea-shim"),
    opencodeConfig: path.join(ws, "config", "opencode"),
    talkState: path.join(ws, "state", "opencode", "service.json"),
    ownedCache: path.join(ws, "cache", "flight-deck-owned"),
    bunCache: path.join(ws, "cache", "bun"),
    gitConfig: path.join(ws, "config", "gitconfig"),
  }
}

function ensureRootLayout(root) {
  for (const dir of [
    "home",
    "config",
    "data",
    "cache",
    "state",
    "tmp",
    path.join("app", "OCPhoneLink"),
    path.join("app", "janua"),
    path.join("app", "npm-cache"),
    path.join("app", "rea-shim"),
    "workspaces",
  ]) {
    mkdirp(path.join(root, dir))
  }
}

function ensureWorkspaceLayout(layout) {
  for (const dir of [
    layout.root,
    layout.home,
    layout.config,
    layout.data,
    layout.cache,
    layout.state,
    layout.tmp,
    layout.appData,
    layout.localAppData,
    layout.phoneLink,
    layout.janua,
    layout.npmCache,
    layout.reaShim,
    layout.opencodeConfig,
    path.dirname(layout.talkState),
    layout.ownedCache,
    layout.bunCache,
  ]) {
    mkdirp(dir)
  }
  fs.writeFileSync(layout.gitConfig, "[credential]\n\thelper =\n[core]\n\taskPass =\n")
}

export function buildIsolatedEnv(layout, baseEnv = process.env) {
  const env = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue
    const upper = key.toUpperCase()
    if (MANAGED_KEYS.has(upper)) continue
    if (upper.startsWith("GIT_CONFIG_KEY_") || upper.startsWith("GIT_CONFIG_VALUE_")) continue
    if (APP_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))) continue
    env[key] = value
  }
  Object.assign(env, {
    HOME: layout.home,
    USERPROFILE: layout.home,
    APPDATA: layout.appData,
    LOCALAPPDATA: layout.localAppData,
    XDG_CONFIG_HOME: layout.config,
    XDG_DATA_HOME: layout.data,
    XDG_CACHE_HOME: layout.cache,
    XDG_STATE_HOME: layout.state,
    TMP: layout.tmp,
    TEMP: layout.tmp,
    TMPDIR: layout.tmp,
    JANUA_HOME: layout.janua,
    OC_PHONE_LINK_DATA_DIR: layout.phoneLink,
    OPENCODE_CONFIG_DIR: layout.opencodeConfig,
    npm_config_cache: layout.npmCache,
    NPM_CONFIG_USERCONFIG: path.join(layout.home, ".npmrc"),
    BUN_INSTALL_CACHE_DIR: layout.bunCache,
    REA_SHIM_HOME: layout.reaShim,
    OC_TALK_STATE_FILE: layout.talkState,
    OC_FLIGHT_DECK_OWNED_CACHE_DIR: layout.ownedCache,
    GIT_CONFIG_GLOBAL: layout.gitConfig,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
  })
  if (process.platform === "win32") {
    const parsed = path.parse(layout.home)
    env.HOMEDRIVE = parsed.root.replace(/[\\/]+$/, "")
    env.HOMEPATH = "\\" + layout.home.slice(parsed.root.length)
  }
  return env
}

export function defaultLeakTargets(baseEnv = process.env) {
  const home = baseEnv.USERPROFILE || os.homedir()
  const appData = baseEnv.APPDATA || path.join(home, "AppData", "Roaming")
  const localAppData = baseEnv.LOCALAPPDATA || path.join(home, "AppData", "Local")
  const targets = [
    { label: "opencode config", path: path.join(home, ".config", "opencode"), maxDepth: 2 },
    { label: "opencode appdata", path: path.join(appData, "opencode") },
    { label: "phone-link appdata roaming", path: path.join(appData, "OCPhoneLink") },
    { label: "phone-link appdata local", path: path.join(localAppData, "OCPhoneLink") },
    { label: "janua local appdata", path: path.join(localAppData, "janua") },
    { label: "opencode cache", path: path.join(home, ".cache", "opencode"), maxDepth: 2 },
    { label: "user temp opencode dir", path: path.join(os.tmpdir(), "opencode"), maxDepth: 2 },
  ]
  if (baseEnv.XDG_CONFIG_HOME) {
    targets.push({ label: "xdg opencode config", path: path.join(baseEnv.XDG_CONFIG_HOME, "opencode"), maxDepth: 2 })
  }
  const seen = new Set()
  return targets.filter((target) => {
    const key = path.resolve(target.path).toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function fingerprint(targetPath, spec = {}) {
  let rootStat
  try {
    rootStat = fs.lstatSync(targetPath)
  } catch (err) {
    if (err && err.code === "ENOENT") return { exists: false, entries: [], hash: "missing", truncated: false }
    return { exists: true, error: String(err?.code ?? err?.message ?? err), entries: [], hash: "error", truncated: false }
  }
  const maxDepth = spec.maxDepth ?? 3
  const maxEntries = spec.maxEntries ?? 4000
  const entries = []
  let truncated = false
  function add(rel, stat) {
    if (entries.length >= maxEntries) {
      truncated = true
      return false
    }
    const type = stat.isSymbolicLink() ? "l" : stat.isDirectory() ? "d" : stat.isFile() ? "f" : "o"
    const meta = type === "f" ? `${stat.size}:${Math.trunc(stat.mtimeMs)}` : String(Math.trunc(stat.mtimeMs))
    entries.push(`${rel}|${type}|${meta}`)
    return true
  }
  if (spec.topLevelOnly) {
    let names
    try {
      names = fs.readdirSync(targetPath)
    } catch (err) {
      return { exists: true, error: String(err?.code ?? err?.message ?? err), entries: [], hash: "error", truncated: false }
    }
    names.sort()
    for (const name of names) {
      if (spec.filter && !spec.filter(name)) continue
      let stat
      try {
        stat = fs.lstatSync(path.join(targetPath, name))
      } catch {
        continue
      }
      if (!add(name, stat)) break
    }
  } else {
    add(".", rootStat)
    const skip = new Set(spec.skipNames ?? ["node_modules", ".git"])
    const walk = (abs, rel, depth) => {
      if (depth > maxDepth || truncated) return
      let names
      try {
        names = fs.readdirSync(abs)
      } catch {
        return
      }
      names.sort()
      for (const name of names) {
        if (skip.has(name)) continue
        const childAbs = path.join(abs, name)
        const childRel = rel ? `${rel}/${name}` : name
        let stat
        try {
          stat = fs.lstatSync(childAbs)
        } catch {
          continue
        }
        if (!add(childRel, stat)) return
        if (stat.isDirectory() && !stat.isSymbolicLink()) walk(childAbs, childRel, depth + 1)
      }
    }
    if (rootStat.isDirectory()) walk(targetPath, "", 1)
  }
  entries.sort()
  const hash = crypto.createHash("sha256").update(entries.join("\n")).digest("hex")
  return { exists: true, entries, hash, truncated }
}

export function diffFingerprints(before, after) {
  if (!before.exists && !after.exists) return null
  if (!before.exists && after.exists) return { total: 1, changes: [{ kind: "appeared", path: "." }], truncated: Boolean(after.truncated) }
  if (before.exists && !after.exists) return { total: 1, changes: [{ kind: "disappeared", path: "." }], truncated: false }
  if (before.error || after.error) {
    if (before.error === after.error) return null
    return {
      total: 1,
      changes: [{ kind: "error", path: `${before.error ?? "ok"} -> ${after.error ?? "ok"}` }],
      truncated: false,
    }
  }
  if (before.hash === after.hash) return null
  const split = (entry) => {
    const index = entry.indexOf("|")
    return [entry.slice(0, index), entry]
  }
  const beforeMap = new Map(before.entries.map((entry) => split(entry)))
  const afterMap = new Map(after.entries.map((entry) => split(entry)))
  const changes = []
  for (const [key, entry] of afterMap) {
    const previous = beforeMap.get(key)
    if (previous === undefined) changes.push({ kind: "added", path: key })
    else if (previous !== entry) changes.push({ kind: "changed", path: key })
  }
  for (const key of beforeMap.keys()) {
    if (!afterMap.has(key)) changes.push({ kind: "removed", path: key })
  }
  if (changes.length === 0) changes.push({ kind: "changed", path: "(fingerprint)" })
  return { total: changes.length, changes: changes.slice(0, 20), truncated: Boolean(before.truncated || after.truncated) }
}

function npmCommand(args) {
  const exec = process.env.npm_execpath
  if (exec && /\.[cm]?js$/i.test(exec) && fs.existsSync(exec)) {
    return { cmd: process.execPath, args: [exec, ...args], shell: false }
  }
  if (process.platform === "win32") {
    const cli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js")
    if (fs.existsSync(cli)) return { cmd: process.execPath, args: [cli, ...args], shell: false }
  }
  return { cmd: process.platform === "win32" ? "npm.cmd" : "npm", args, shell: process.platform === "win32" }
}

function runProcess(cmd, args, opts) {
  const { timeoutMs, ...spawnOpts } = opts
  return new Promise((resolve) => {
    let output = ""
    let settled = false
    let timer = null
    const finish = (status) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve({ status: status ?? 1, output })
    }
    let child
    try {
      child = spawn(cmd, args, spawnOpts)
    } catch (err) {
      resolve({ status: 1, output: String(err?.message ?? err) + "\n" })
      return
    }
    if (timeoutMs) {
      timer = setTimeout(() => {
        try {
          child.kill()
        } catch {
        }
        output += `timed out after ${timeoutMs}ms\n`
        finish(1)
      }, timeoutMs)
    }
    if (child.stdout) child.stdout.on("data", (chunk) => { output += chunk.toString("utf8") })
    if (child.stderr) child.stderr.on("data", (chunk) => { output += chunk.toString("utf8") })
    child.on("error", (err) => {
      output += String(err?.message ?? err) + "\n"
      finish(1)
    })
    child.on("close", (status) => finish(status))
  })
}

async function runStep(pkg, step, env) {
  const [kind, ...rest] = step
  if (kind === "script") {
    if (!pkg.workspacePath) throw new Error(`workspacePath is required for script step in ${pkg.name}`)
    const command = npmCommand(["run", rest[0], "-w", pkg.workspacePath])
    return runProcess(command.cmd, command.args, { cwd: ROOT, env, shell: command.shell })
  }
  if (kind === "node") {
    return runProcess(process.execPath, rest, { cwd: pkg.dir, env, shell: false })
  }
  throw new Error(`unknown step kind: ${kind}`)
}

function allocatePort() {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.unref()
    server.on("error", () => resolve(null))
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      const port = address && typeof address === "object" ? address.port : null
      server.close(() => resolve(port))
    })
  })
}

function seedOpencodeService(layout, port) {
  if (!port) return
  fs.writeFileSync(path.join(layout.opencodeConfig, "service.json"), JSON.stringify({ port }, null, 2) + "\n")
}

async function stopWorkspaceServices(root, packages, baseEnv) {
  for (const pkg of packages) {
    const layout = workspaceLayout(root, pkg.name)
    const log = path.join(layout.data, "opencode", "log", "opencode.log")
    if (!fs.existsSync(log)) continue
    const env = buildIsolatedEnv(layout, baseEnv)
    const opts = { cwd: layout.home, env, shell: false, timeoutMs: 10000 }
    try {
      let result = await runProcess("opencode", ["service", "stop"], opts)
      if (result.status !== 0 && process.platform === "win32") {
        const comspec = baseEnv.ComSpec || "cmd.exe"
        result = await runProcess(comspec, ["/d", "/s", "/c", "opencode service stop"], opts)
      }
    } catch {
    }
  }
}

async function runPackage(pkg, root, baseEnv) {
  const layout = workspaceLayout(root, pkg.name)
  ensureWorkspaceLayout(layout)
  seedOpencodeService(layout, await allocatePort())
  const env = buildIsolatedEnv(layout, baseEnv)
  const started = Date.now()
  const steps = pkg.steps ?? []
  if (steps.length === 0) {
    return { name: pkg.name, code: 0, skipped: true, durationMs: 0, output: "", layout }
  }
  let code = 0
  let output = ""
  for (const step of steps) {
    output += `> ${step.join(" ")}\n`
    let result
    try {
      result = await runStep(pkg, step, env)
    } catch (err) {
      result = { status: 1, output: String(err?.message ?? err) + "\n" }
    }
    output += result.output
    if (!output.endsWith("\n")) output += "\n"
    if (result.status !== 0) {
      code = result.status || 1
      break
    }
  }
  return { name: pkg.name, code, skipped: false, durationMs: Date.now() - started, output, layout }
}

export async function runIsolated(options = {}) {
  const started = Date.now()
  const log = options.log ?? ((line) => console.log(line))
  const baseEnv = options.env ?? process.env
  const cleanup = options.cleanup !== false
  const packages = options.packages ?? []
  const root = options.root ?? fs.mkdtempSync(path.join(os.tmpdir(), ROOT_PREFIX))
  const leakTargets = options.leakTargets ?? defaultLeakTargets(baseEnv)
  const concurrency = options.serial
    ? 1
    : Math.max(1, Math.min(options.concurrency ?? DEFAULT_CONCURRENCY, packages.length || 1))
  let results = []
  let leaks = []
  try {
    ensureRootLayout(root)
    log(`[isolated] root: ${root}`)
    const before = leakTargets.map((target) => ({ target, snapshot: fingerprint(target.path, target) }))
    results = new Array(packages.length)
    let next = 0
    async function worker() {
      while (next < packages.length) {
        const index = next++
        results[index] = await runPackage(packages[index], root, baseEnv)
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, packages.length)) }, worker))
    for (const item of before) {
      const after = fingerprint(item.target.path, item.target)
      const diff = diffFingerprints(item.snapshot, after)
      if (diff) leaks.push({ label: item.target.label, path: item.target.path, ...diff })
    }
    const worst = results.reduce((value, result) => (result.code ? Math.max(value, result.code) : value), 0)
    const ok = worst === 0 && leaks.length === 0
    return {
      ok,
      exitCode: ok ? 0 : worst || 1,
      root,
      results,
      leaks,
      leakTargetCount: leakTargets.length,
      durationMs: Date.now() - started,
    }
  } finally {
    if (packages.length > 0) await stopWorkspaceServices(root, packages, baseEnv)
    if (cleanup) {
      try {
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
      } catch {
      }
    }
  }
}

export function parseArgs(argv) {
  const options = { packages: [], serial: false, help: false }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === "--serial") {
      options.serial = true
    } else if (arg === "--package") {
      const name = argv[index + 1]
      if (!name || name.startsWith("-")) return { error: "missing value for --package" }
      options.packages.push(name)
      index++
    } else if (arg === "--help" || arg === "-h") {
      options.help = true
    } else {
      return { error: `unknown argument: ${arg}` }
    }
  }
  return options
}

function tailOutput(text, maxLines = 120) {
  const lines = text.replace(/\r\n/g, "\n").split("\n")
  if (lines.length && lines[lines.length - 1] === "") lines.pop()
  if (lines.length <= maxLines) return lines.join("\n")
  return `... ${lines.length - maxLines} lines omitted ...\n` + lines.slice(-maxLines).join("\n")
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2))
  if (parsed.error) {
    console.error(`[isolated] ${parsed.error}`)
    console.error(USAGE)
    process.exitCode = 2
    return
  }
  if (parsed.help) {
    console.log(USAGE)
    return
  }
  const dirs = workspaceDirs(ROOT)
  if (!checkPlan(PLAN.test, dirs, "isolated")) {
    process.exitCode = 1
    return
  }
  const entries = dirs.map((dir) => {
    const name = path.basename(dir)
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"))
    return {
      name,
      manifestName: manifest.name,
      dir,
      workspacePath: path.relative(ROOT, dir).replace(/\\/g, "/"),
      steps: PLAN.test[name],
    }
  })
  const selected = []
  for (const requested of parsed.packages) {
    const match = entries.find((entry) => entry.name === requested || entry.manifestName === requested)
    if (!match) {
      console.error(`[isolated] no workspace package "${requested}"`)
      process.exitCode = 2
      return
    }
    if (!selected.includes(match)) selected.push(match)
  }
  const packages = (selected.length > 0 ? selected : entries).map((entry) => ({
    name: entry.name,
    dir: entry.dir,
    workspacePath: entry.workspacePath,
    steps: entry.steps,
  }))
  const result = await runIsolated({ packages, serial: parsed.serial })
  for (const item of result.results) {
    const seconds = (item.durationMs / 1000).toFixed(1)
    if (item.skipped) console.log(`[isolated] ${item.name}: skip (no test step)`)
    else if (item.code === 0) console.log(`[isolated] ${item.name}: ok (${seconds}s)`)
    else console.error(`[isolated] ${item.name}: FAIL (${seconds}s, exit ${item.code})`)
  }
  for (const item of result.results) {
    if (item.code !== 0) {
      console.error(`[isolated] --- ${item.name} output (tail) ---`)
      console.error(tailOutput(item.output))
    }
  }
  if (result.leaks.length === 0) {
    console.log(`[isolated] leak check: ok (${result.leakTargetCount} paths unchanged)`)
  } else {
    for (const leak of result.leaks) {
      console.error(`[isolated] leak check: FAILED ${leak.label} (${leak.path})`)
      for (const change of leak.changes) console.error(`[isolated]   ${change.kind}: ${change.path}`)
      if (leak.truncated) console.error("[isolated]   scan was truncated; treat the diff as partial")
    }
  }
  const passed = result.results.filter((item) => item.code === 0).length
  const total = result.results.length
  const seconds = (result.durationMs / 1000).toFixed(1)
  if (result.ok) console.log(`[isolated] ${passed}/${total} packages passed in ${seconds}s`)
  else console.error(`[isolated] FAILED: ${passed}/${total} packages passed, ${result.leaks.length} leak target(s) changed, ${seconds}s total`)
  process.exitCode = result.exitCode
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SELF)) {
  main()
}
