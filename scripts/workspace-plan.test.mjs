// workspace-plan.test.mjs - the shared plan derivation, proven offline.
//
// Fixtures are miniature roots under the OS temp dir: a root manifest with a
// packages/* workspace glob and package dirs with or without a manifest.
// Nothing touches this repo's tree. checkPlan cases are pure plan/dir lists.
import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { PLAN, ROOT, checkPlan, workspaceDirs } from "./workspace-plan.mjs"

function fixtureRoot(t, { workspaces = ["packages/*"], packages = [] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oc-workspace-plan-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ workspaces }))
  for (const name of packages) {
    const dir = path.join(root, "packages", name)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name }))
  }
  return root
}

test("workspaceDirs: manifest-bearing dirs only, sorted", (t) => {
  const root = fixtureRoot(t, { packages: ["beta", "alpha"] })
  fs.mkdirSync(path.join(root, "packages", "no-manifest"), { recursive: true })
  fs.writeFileSync(path.join(root, "packages", "stray.txt"), "x")
  const dirs = workspaceDirs(root)
  assert.deepEqual(dirs.map((d) => path.basename(d)), ["alpha", "beta"])
})

test("workspaceDirs: empty packages tree is empty, not an error", (t) => {
  const root = fixtureRoot(t)
  fs.mkdirSync(path.join(root, "packages"))
  assert.deepEqual(workspaceDirs(root), [])
})

test("workspaceDirs: no workspaces key derives nothing", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oc-workspace-plan-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.writeFileSync(path.join(root, "package.json"), "{}")
  assert.deepEqual(workspaceDirs(root), [])
})

test("workspaceDirs: an unsupported workspace pattern is refused", (t) => {
  const root = fixtureRoot(t, { workspaces: ["packages/foo"] })
  assert.throws(() => workspaceDirs(root), /unsupported workspace pattern: packages\/foo/)
})

function withCapturedErrors(fn) {
  const errors = []
  const original = console.error
  console.error = (...args) => errors.push(args.join(" "))
  try {
    return { result: fn(), errors }
  } finally {
    console.error = original
  }
}

test("checkPlan: matching plan and dirs pass", () => {
  const { result, errors } = withCapturedErrors(() =>
    checkPlan({ a: [], b: [] }, ["/r/packages/b", "/r/packages/a"], "test"),
  )
  assert.equal(result, true)
  assert.deepEqual(errors, [])
})

test("checkPlan: empty plan and empty dirs pass (boundary)", () => {
  assert.equal(withCapturedErrors(() => checkPlan({}, [], "test")).result, true)
})

test("checkPlan: a workspace with no plan entry fails closed and names it", () => {
  const { result, errors } = withCapturedErrors(() =>
    checkPlan({ a: [] }, ["/r/packages/a", "/r/packages/gone"], "test"),
  )
  assert.equal(result, false)
  assert.match(errors.join("\n"), /no plan for workspace "gone"/)
})

test("checkPlan: a plan entry that is not a workspace fails closed and names it", () => {
  const { result, errors } = withCapturedErrors(() =>
    checkPlan({ a: [], ghost: [] }, ["/r/packages/a"], "test"),
  )
  assert.equal(result, false)
  assert.match(errors.join("\n"), /plan names "ghost", which is not a workspace/)
})

test("PLAN: every real workspace is planned for check, build and test", () => {
  const names = workspaceDirs(ROOT).map((d) => path.basename(d)).sort()
  assert.ok(names.length > 0)
  assert.deepEqual(Object.keys(PLAN.check).sort(), names)
  assert.deepEqual(Object.keys(PLAN.build).sort(), names)
  assert.deepEqual(Object.keys(PLAN.test).sort(), names)
})

test("PLAN: check entries are non-empty command pairs; build/test may be empty", () => {
  for (const [name, commands] of Object.entries(PLAN.check)) {
    assert.ok(commands.length > 0, name + " check must not be empty")
    for (const pair of commands) {
      assert.equal(pair.length, 2)
      assert.ok(["script", "pack"].includes(pair[0]), name + " kind")
    }
  }
  for (const purpose of ["build", "test"]) {
    for (const commands of Object.values(PLAN[purpose])) assert.ok(Array.isArray(commands))
  }
})