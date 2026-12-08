import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { looksLikeV1Plugin, scanStrandedV1 } from "../dist/scan.js"

const V1 = `import type { Plugin } from "@opencode-ai/plugin"\nexport const RtkOpenCodePlugin: Plugin = async ({ $ }) => ({})\n`
const V2 = `export default { id: "modern", setup() {} }\n`
const RANDOM = `export const util = (x) => x + 1\n`

function mkTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

test("scan: flags a V1-looking .ts and nothing else", () => {
  const root = mkTemp("oc-bifrost-scan-")
  const discovery = path.join(root, ".opencode", "plugin")
  fs.mkdirSync(discovery, { recursive: true })
  fs.writeFileSync(path.join(discovery, "legacy.ts"), V1)
  fs.writeFileSync(path.join(discovery, "modern.ts"), V2)
  fs.writeFileSync(path.join(discovery, "util.ts"), RANDOM)

  const isolatedGlobal = mkTemp("oc-bifrost-global-")
  const findings = scanStrandedV1({ directory: root, env: { XDG_CONFIG_HOME: isolatedGlobal } }).files

  assert.equal(findings.length, 1)
  assert.match(findings[0].path, /legacy\.ts$/)
  assert.equal(findings[0].root, "project")
})

test("scan: finds a stranded V1 file in the global root", () => {
  const globalConfig = mkTemp("oc-bifrost-global-")
  const globalPlugins = path.join(globalConfig, "opencode", "plugins")
  fs.mkdirSync(globalPlugins, { recursive: true })
  fs.writeFileSync(path.join(globalPlugins, "old.js"), "module.exports = async () => ({})\n")

  const project = mkTemp("oc-bifrost-proj-")
  const findings = scanStrandedV1({ directory: project, env: { XDG_CONFIG_HOME: globalConfig } }).files

  assert.equal(findings.length, 1)
  assert.equal(findings[0].root, "global")
})

test("scan: a missing discovery directory does not throw", () => {
  const root = mkTemp("oc-bifrost-empty-")
  const findings = scanStrandedV1({ directory: root, env: { XDG_CONFIG_HOME: root } }).files
  assert.deepEqual(findings, [])
})

test("scan: an unreadable path does not throw", () => {
  const root = mkTemp("oc-bifrost-unreadable-")
  fs.mkdirSync(path.join(root, ".opencode"), { recursive: true })
  // `.opencode/plugin` is a FILE, not a directory -> readdirSync throws ENOTDIR.
  fs.writeFileSync(path.join(root, ".opencode", "plugin"), "not a directory")

  const findings = scanStrandedV1({ directory: root, env: { XDG_CONFIG_HOME: root } }).files
  assert.deepEqual(findings, [])
})

test("scan: an oversized plugin file is skipped by the size cap, counted, and not read as stranded", () => {
  const root = mkTemp("oc-bifrost-scan-huge-")
  const discovery = path.join(root, ".opencode", "plugin")
  fs.mkdirSync(discovery, { recursive: true })
  const huge = path.join(discovery, "huge.ts")
  fs.writeFileSync(huge, Buffer.concat([Buffer.from(V1, "utf8"), Buffer.alloc(1024 * 1024)]))
  fs.writeFileSync(path.join(discovery, "legacy.ts"), V1)

  const isolatedGlobal = mkTemp("oc-bifrost-global-")
  const result = scanStrandedV1({ directory: root, env: { XDG_CONFIG_HOME: isolatedGlobal } })

  assert.equal(result.files.length, 1, "the small V1 file is still flagged")
  assert.match(result.files[0].path, /legacy\.ts$/)
  assert.equal(result.skippedOversized.length, 1, "the file over the 1 MiB cap is counted as skipped, not read")
  assert.match(result.skippedOversized[0].path, /huge\.ts$/)
})

test("scan: a file that grows after its size check is still bounded by the read itself and counted oversized", () => {
  // Simulates the stat-to-read TOCTOU deterministically: both statSync and
  // fstatSync report size 0, as if the file grew or was swapped after the
  // size check, while the bytes on disk are over the cap. Only a read that
  // is bounded by construction (not a stat check followed by a whole-file
  // read) can keep this file out of the findings.
  const root = mkTemp("oc-bifrost-scan-toctou-")
  const discovery = path.join(root, ".opencode", "plugin")
  fs.mkdirSync(discovery, { recursive: true })
  fs.writeFileSync(path.join(discovery, "grown.ts"), Buffer.concat([Buffer.from(V1, "utf8"), Buffer.alloc(1024 * 1024)]))

  const isolatedGlobal = mkTemp("oc-bifrost-global-")
  const realStatSync = fs.statSync
  const realFstatSync = fs.fstatSync
  fs.statSync = (...args) => ({ ...realStatSync(...args), size: 0 })
  fs.fstatSync = (...args) => ({ ...realFstatSync(...args), size: 0 })
  let result
  try {
    result = scanStrandedV1({ directory: root, env: { XDG_CONFIG_HOME: isolatedGlobal } })
  } finally {
    fs.statSync = realStatSync
    fs.fstatSync = realFstatSync
  }

  assert.equal(result.files.length, 0, "the grown file must not be read whole and flagged")
  assert.equal(result.skippedOversized.length, 1, "the grown file is counted as skipped oversized")
  assert.match(result.skippedOversized[0].path, /grown\.ts$/)
})

test("scan: exactly cap bytes is read and exactly cap+1 bytes is skipped", () => {
  const root = mkTemp("oc-bifrost-scan-boundary-")
  const discovery = path.join(root, ".opencode", "plugin")
  fs.mkdirSync(discovery, { recursive: true })
  const cap = 1024 * 1024
  const atCap = path.join(discovery, "atcap.ts")
  const overCap = path.join(discovery, "overcap.ts")
  fs.writeFileSync(atCap, Buffer.concat([Buffer.from(V1, "utf8"), Buffer.alloc(cap - Buffer.byteLength(V1))]))
  fs.writeFileSync(overCap, Buffer.concat([Buffer.from(V1, "utf8"), Buffer.alloc(cap + 1 - Buffer.byteLength(V1))]))
  assert.equal(fs.statSync(atCap).size, cap)
  assert.equal(fs.statSync(overCap).size, cap + 1)

  const isolatedGlobal = mkTemp("oc-bifrost-global-")
  const result = scanStrandedV1({ directory: root, env: { XDG_CONFIG_HOME: isolatedGlobal } })

  assert.equal(result.files.length, 1, "a file of exactly the cap is still checked")
  assert.match(result.files[0].path, /atcap\.ts$/)
  assert.equal(result.skippedOversized.length, 1, "cap+1 bytes is over the cap")
  assert.match(result.skippedOversized[0].path, /overcap\.ts$/)
})

test("scan: looksLikeV1Plugin is conservative", () => {
  assert.equal(looksLikeV1Plugin(V1), true)
  assert.equal(looksLikeV1Plugin("export default async (input) => ({})\n"), true)
  assert.equal(looksLikeV1Plugin("module.exports = {}\n"), true)
  assert.equal(looksLikeV1Plugin(V2), false)
  assert.equal(looksLikeV1Plugin(RANDOM), false)
})

test("scan: a V2 OBJECT export named *Plugin is not flagged", () => {
  // Regression: the first heuristic matched the identifier alone, so a legitimate
  // V2-style definition ending in "Plugin" was warned as stranded V1. The `= {`
  // tail is the discriminator — only a factory (`= async|function|(`) is V1-shaped.
  assert.equal(looksLikeV1Plugin(`export const FooPlugin = { id: "modern", setup() {} }\n`), false)
  assert.equal(looksLikeV1Plugin(`export const FooPlugin: Plugin = { id: "x", setup() {} }\n`), false)
  assert.equal(looksLikeV1Plugin(`export let BarPlugin\n`), false)
})

test("scan: the REAL vendored RTK file is still recognised", () => {
  // Ties the heuristic to the actual artifact it exists to catch, so tightening
  // the pattern cannot silently stop detecting the file we ship a preset for.
  const source = fs.readFileSync(new URL("../vendor/rtk.ts", import.meta.url), "utf8")
  assert.equal(looksLikeV1Plugin(source), true)
})
