#!/usr/bin/env node
import { spawnSync } from "node:child_process"
import path from "node:path"

const ROOT = path.resolve(import.meta.dirname, "..")

const PATTERNS = [
  { label: "internal name", re: "fl[e]et|l[i]feline|m[a]sthead" },
  { label: "internal history", re: "mod[u]le host|supers[e]d|unpubl[i]sh|no[t]hing mounts" },
]

function main() {
  let dirty = false
  for (const { label, re } of PATTERNS) {
    const args = ["grep", "-I", "-n", "-i", "-E", re, "--", ".", ":(exclude)packages"]
    const result = spawnSync("git", args, { cwd: ROOT, encoding: "utf8" })
    if (result.error) {
      console.error(`FAIL ${label}: could not run git: ${result.error.message}`)
      process.exitCode = 1
      return
    }
    if (result.status === 1) continue
    if (result.status !== 0) {
      console.error(`FAIL ${label}: git ${args.join(" ")} exited ${result.status}`)
      if (result.stderr) console.error(result.stderr.trimEnd())
      process.exitCode = 1
      return
    }
    const raw = (result.stdout ?? "").trimEnd()
    if (!raw) continue
    const hits = raw
    if (!hits) continue
    console.error(`${label} found in this repo's own files:`)
    console.error(hits)
    dirty = true
  }
  if (dirty) {
    process.exitCode = 1
    return
  }
  console.log("vocabulary: clean")
}

main()
