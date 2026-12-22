#!/usr/bin/env node
import path from "node:path"

import { PLAN, ROOT, workspaceDirs } from "./workspace-plan.mjs"

const dirs = workspaceDirs(ROOT)
const names = dirs.map((dir) => path.basename(dir))
const planned = Object.keys(PLAN.check ?? {})
const missing = names.filter((name) => !planned.includes(name))
const extra = planned.filter((name) => !names.includes(name))
if (missing.length > 0 || extra.length > 0) {
  for (const name of missing) console.error(`[ci-matrix] no plan for workspace "${name}"`)
  for (const name of extra) console.error(`[ci-matrix] plan names "${name}", which is not a workspace`)
  process.exit(2)
}
console.log(JSON.stringify(names))
