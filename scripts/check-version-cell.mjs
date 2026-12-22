#!/usr/bin/env node
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { ALLOWED } from "./release-target.mjs"
import { ROOT, cellVersion, packageLabel, readInventory, readReadme } from "./index-table.mjs"

export class CheckError extends Error {}

export function checkVersionCells({ root = process.env.OC_INDEX_ROOT || ROOT, packages = null } = {}) {
  const readmePath = path.join(root, "README.md")
  if (!fs.existsSync(readmePath)) throw new CheckError(`no index table at ${readmePath}`)
  const { rows } = readReadme(readmePath)
  if (rows.length === 0) throw new CheckError(`no index rows recognised in ${readmePath}`)

  const inventory = readInventory(root)
  const scope = ALLOWED.map((name) => packageLabel(name)).filter((label) => inventory.has(label))

  const failures = []
  const passes = []
  let checked = 0
  let skipped = 0

  for (const label of scope) {
    const entry = inventory.get(label)
    if (packages && !packages.includes(entry.dir)) {
      skipped++
      continue
    }
    checked++
    const relDir = path.relative(root, entry.dir).split(path.sep).join("/")
    const row =
      rows.find((candidate) => candidate.name === label) ??
      rows.find((candidate) => candidate.line.includes(relDir + "/"))
    if (!row) {
      failures.push(`FAIL ${label.padEnd(20)} missing from the table`)
      continue
    }
    if (typeof entry.version !== "string" || entry.version.length === 0) {
      failures.push(`FAIL ${label.padEnd(20)} manifest names no version`)
      continue
    }
    const literal = /\d+\.\d+\.\d+/.exec(cellVersion(row))
    if (literal) {
      failures.push(`FAIL ${label.padEnd(20)} version cell carries a version literal (${literal[0]}); versions live in package.json`)
      continue
    }
    passes.push(`PASS ${label.padEnd(20)} static index row (version in package.json)`)
  }

  if (checked === 0) {
    throw new CheckError(
      packages
        ? `none of the given directories (${packages.map((dir) => path.relative(root, dir)).join(", ")}) is a package this repo publishes`
        : `no publishable package found under ${root}`,
    )
  }

  return { passes, failures, checked, skipped }
}

export function resolvePackageDir(arg, root = process.env.OC_INDEX_ROOT || ROOT) {
  const dir = path.resolve(arg)
  if (fs.existsSync(path.join(dir, "package.json"))) return dir
  for (const entry of readInventory(root).values()) {
    if (entry.name === arg || entry.label === arg) return entry.dir
  }
  throw new CheckError(`unknown package "${arg}": not a directory with a package.json and not a manifest name`)
}

function main(argv) {
  try {
    const packages = argv.length > 0 ? argv.map((arg) => resolvePackageDir(arg)) : null
    const result = checkVersionCells({ packages })
    for (const line of result.passes) console.log(line)
    for (const line of result.failures) console.log(line)
    console.log(`version-cell: checked=${result.checked} failed=${result.failures.length}`)
    process.exitCode = result.failures.length === 0 ? 0 : 1
  } catch (error) {
    console.error(`check-version-cell: ${error.message}`)
    process.exitCode = 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2))
