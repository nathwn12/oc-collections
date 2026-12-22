#!/usr/bin/env node
import fs from "node:fs"
import path from "node:path"

export const ROOT = path.resolve(import.meta.dirname, "..")

export const PLAN = {
  check: {
    "janua": [["script", "check"], ["script", "test"], ["pack", "--dry-run"]],
    "oc-bifrost": [["script", "check"]],
    "oc-discord-rpc": [["script", "check"]],
    "oc-flight-deck": [["script", "check"]],
    "oc-harness-setup": [["script", "test"], ["script", "check"]],
    "oc-phone-link": [["script", "test"]],
    "oc-plugin-view": [["script", "check"]],
    "oc-talk": [["script", "check"]],
    "oc-title": [["script", "test"]],
    "rea-shim": [["script", "check"], ["script", "test"], ["pack", "--dry-run"]],
  },
  build: {
    "janua": [],
    "oc-bifrost": [["script", "compile"]],
    "oc-discord-rpc": [],
    "oc-flight-deck": [["script", "compile"]],
    "oc-harness-setup": [],
    "oc-phone-link": [],
    "oc-plugin-view": [["script", "compile"]],
    "oc-talk": [],
    "oc-title": [],
    "rea-shim": [],
  },
  test: {
    "janua": [["script", "test"]],
    "oc-bifrost": [["script", "test"]],
    "oc-discord-rpc": [["script", "test"]],
    "oc-flight-deck": [["script", "test"]],
    "oc-harness-setup": [["script", "test"]],
    "oc-phone-link": [["script", "test"]],
    "oc-plugin-view": [["script", "test"]],
    "oc-talk": [["script", "test"]],
    "oc-title": [["script", "test"]],
    "rea-shim": [["script", "test"]],
  },
}

export function workspaceDirs(root = ROOT) {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"))
  const dirs = []
  for (const pattern of rootPkg.workspaces ?? []) {
    if (!pattern.endsWith("/*")) throw new Error(`unsupported workspace pattern: ${pattern}`)
    const base = path.join(root, pattern.slice(0, -2))
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const dir = path.join(base, entry.name)
      if (fs.existsSync(path.join(dir, "package.json"))) dirs.push(dir)
    }
  }
  return dirs.sort()
}

export function checkPlan(plan, dirs, label) {
  const discovered = new Set(dirs.map((dir) => path.basename(dir)))
  for (const name of discovered) {
    if (!(name in plan)) {
      console.error(`[${label}] no plan for workspace "${name}": add its exact command to scripts/workspace-plan.mjs`)
      return false
    }
  }
  for (const name of Object.keys(plan)) {
    if (!discovered.has(name)) {
      console.error(`[${label}] plan names "${name}", which is not a workspace`)
      return false
    }
  }
  return true
}
