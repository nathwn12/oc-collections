#!/usr/bin/env node
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { buildIsolatedEnv, runIsolated, workspaceLayout } from "./test-isolated.mjs"

const SELF = fileURLToPath(import.meta.url)
const SCRIPT = path.join(path.dirname(SELF), "test-isolated.mjs")

function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      console.log(`[isolated] selftest ${name}: ok`)
    })
    .catch((err) => {
      console.error(`[isolated] selftest ${name}: FAIL`)
      console.error(err?.stack ?? String(err))
      throw err
    })
}

async function main() {
  const fixtureBase = fs.mkdtempSync(path.join(os.tmpdir(), "oc-isolated-selftest-"))
  const roots = []
  try {
    const homeDir = path.join(fixtureBase, "home-fixture")
    fs.mkdirSync(homeDir, { recursive: true })
    fs.writeFileSync(
      path.join(homeDir, "write-home.mjs"),
      [
        'import fs from "node:fs"',
        'import os from "node:os"',
        'import path from "node:path"',
        'fs.writeFileSync(path.join(process.env.HOME, "landed-home.txt"), "home\\n")',
        'fs.writeFileSync(path.join(process.env.LOCALAPPDATA, "landed-local.txt"), "local\\n")',
        'fs.writeFileSync(path.join(process.env.OC_PHONE_LINK_DATA_DIR, "landed-phone.txt"), "phone\\n")',
        'fs.writeFileSync(path.join(os.tmpdir(), "landed-tmp.txt"), "tmp\\n")',
        "",
      ].join("\n"),
    )

    await check("home-write-lands-in-isolated-root", async () => {
      const result = await runIsolated({
        packages: [{ name: "fixture-home", dir: homeDir, steps: [["node", "write-home.mjs"]] }],
        leakTargets: [{ label: "empty marker", path: path.join(fixtureBase, "empty-marker") }],
        cleanup: false,
        log: () => {},
      })
      roots.push(result.root)
      assert.equal(result.exitCode, 0)
      assert.equal(result.ok, true)
      assert.equal(result.results[0].code, 0)
      const layout = result.results[0].layout
      assert.equal(layout.home, path.join(result.root, "workspaces", "fixture-home", "home"))
      assert.equal(fs.existsSync(path.join(layout.home, "landed-home.txt")), true)
      assert.equal(fs.existsSync(path.join(layout.localAppData, "landed-local.txt")), true)
      assert.equal(fs.existsSync(path.join(layout.phoneLink, "landed-phone.txt")), true)
      assert.equal(fs.existsSync(path.join(layout.tmp, "landed-tmp.txt")), true)
      for (const dir of ["home", "config", "data", "cache", "tmp", "app"]) {
        assert.equal(fs.existsSync(path.join(result.root, dir)), true, `top-level ${dir}/`)
      }
      assert.equal(result.leaks.length, 0)
    })

    const leakDir = path.join(fixtureBase, "controlled-marker")
    fs.mkdirSync(leakDir, { recursive: true })
    fs.writeFileSync(
      path.join(homeDir, "write-marker.mjs"),
      [
        'import fs from "node:fs"',
        'import path from "node:path"',
        `fs.writeFileSync(path.join(${JSON.stringify(leakDir)}, "leak.txt"), "outside\\n")`,
        "",
      ].join("\n"),
    )

    await check("outside-write-is-caught-by-leak-check", async () => {
      const result = await runIsolated({
        packages: [{ name: "fixture-leak", dir: homeDir, steps: [["node", "write-marker.mjs"]] }],
        leakTargets: [{ label: "controlled marker", path: leakDir }],
        cleanup: false,
        log: () => {},
      })
      roots.push(result.root)
      assert.equal(result.results[0].code, 0, "fixture itself must succeed")
      assert.equal(result.ok, false)
      assert.notEqual(result.exitCode, 0)
      assert.equal(result.leaks.length, 1)
      assert.equal(result.leaks[0].label, "controlled marker")
      assert.equal(result.leaks[0].changes.some((change) => change.kind === "added" && change.path === "leak.txt"), true)
    })

    await check("parent-test-context-and-git-index-do-not-leak", async () => {
      const layout = workspaceLayout(path.join(fixtureBase, "layout"), "fixture-env")
      const env = buildIsolatedEnv(layout, {
        PATH: process.env.PATH,
        NODE_TEST_CONTEXT: "child-v8",
        NODE_TEST_WORKER_ID: "7",
        GIT_INDEX_FILE: "C:/temp/index",
        OC_LEAK: "1",
        HOME: "C:/Users/someone",
      })
      assert.equal(env.HOME, layout.home)
      assert.equal("NODE_TEST_CONTEXT" in env, false)
      assert.equal("NODE_TEST_WORKER_ID" in env, false)
      assert.equal("GIT_INDEX_FILE" in env, false)
      assert.equal("OC_LEAK" in env, false)
      assert.equal(env.PATH, process.env.PATH)
    })

    await check("unknown-flags-exit-2", async () => {
      const unknown = spawnSync(process.execPath, [SCRIPT, "--bogus"], { encoding: "utf8" })
      assert.equal(unknown.status, 2)
      assert.match(unknown.stderr, /unknown argument: --bogus/)
      assert.match(unknown.stderr, /usage: node scripts\/test-isolated\.mjs/)
      const missing = spawnSync(process.execPath, [SCRIPT, "--package"], { encoding: "utf8" })
      assert.equal(missing.status, 2)
      assert.match(missing.stderr, /missing value for --package/)
    })

    console.log("[isolated] selftest: ok")
  } finally {
    for (const root of roots) {
      try {
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
      } catch {
      }
    }
    try {
      fs.rmSync(fixtureBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
    }
  }
}

main().catch((err) => {
  console.error(`[isolated] selftest: FAILED ${err?.message ?? err}`)
  process.exitCode = 1
})
