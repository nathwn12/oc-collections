#!/usr/bin/env node
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { PLAN, ROOT, checkPlan, workspaceDirs } from "./workspace-plan.mjs"

function npmExecpath() {
  const exec = process.env.npm_execpath
  return exec && /\.[cm]?js$/i.test(exec) ? exec : undefined
}

function npm(args) {
  const npmCli = npmExecpath()
  return npmCli
    ? spawnSync(process.execPath, [npmCli, ...args], { cwd: ROOT, encoding: "utf8" })
    : spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", args, {
        cwd: ROOT,
        encoding: "utf8",
        shell: process.platform === "win32",
      })
}

function tar(args) {
  return spawnSync("tar", args, { encoding: null })
}

function exportTargets(value, out = []) {
  if (typeof value === "string") {
    if (value.startsWith("./")) out.push(value.slice(2))
    return out
  }
  if (value && typeof value === "object") {
    for (const nested of Object.values(value)) exportTargets(nested, out)
  }
  return out
}

function isForbidden(entry) {
  const base = path.posix.basename(entry)
  if (base === ".gitignore" || base === ".npmignore") return true
  if (entry.split("/").includes("node_modules")) return true
  if (/(^|\/)\.env($|\.)/.test(entry)) return true
  if (["package-lock.json", "bun.lock", "bun.lockb", "pnpm-lock.yaml", "yarn.lock"].includes(base)) return true
  if (/^package\/(test|tests)\//.test(entry)) return true
  return false
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex")

function packContentProblems(dir, pkg) {
  const problems = []
  if (!fs.existsSync(path.join(dir, "LICENSE"))) problems.push("LICENSE missing")
  else if (!(pkg.files ?? []).includes("LICENSE")) problems.push("LICENSE not in files")
  if (!fs.existsSync(path.join(dir, "assets", "signature-glyph.svg"))) problems.push("assets/signature-glyph.svg missing")
  const readmePath = path.join(dir, "README.md")
  const strong = fs.existsSync(readmePath) ? fs.readFileSync(readmePath, "utf8").match(/<strong>([\s\S]*?)<\/strong>/) : null
  const normalize = (text) => text.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim()
  if (!strong) problems.push("README has no <strong> lead")
  else if (normalize(strong[1]) !== normalize(pkg.description ?? "")) problems.push("description != README <strong> lead")
  const tarballs = fs.readdirSync(dir).filter((file) => file.endsWith(".tgz"))
  if (tarballs.length > 0) problems.push("tgz in package root: " + tarballs.join(", "))
  return problems
}

function specPinProblems() {
  const problems = []
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, "docs-check.json"), "utf8"))
  const spec = fs.readFileSync(path.join(ROOT, "docs", "spec", "checker.md"), "utf8")
  if (!spec.includes(config.checker.version)) problems.push("docs/spec/checker.md does not pin checker version " + config.checker.version)
  if (!spec.includes(config.checker.sha256)) problems.push("docs/spec/checker.md does not pin checker SHA-256 " + config.checker.sha256)
  return problems
}

function main() {
  const raw = process.argv.slice(2)
  const packageAt = raw.indexOf("--package")
  const packageName = packageAt >= 0 ? raw[packageAt + 1] : null
  if (packageAt >= 0 && (!packageName || packageName.startsWith("-"))) {
    console.error("usage: node scripts/pack-check.mjs [--package <name>]")
    process.exitCode = 2
    return
  }
  const dirs = workspaceDirs(ROOT)
  if (dirs.length === 0) {
    console.error("pack-check FAILED: no workspace packages found")
    process.exitCode = 1
    return
  }
  if (!checkPlan(PLAN.check, dirs, "pack-check")) {
    console.error("pack-check FAILED: workspace plan mismatch")
    process.exitCode = 1
    return
  }
  const selected = packageName
    ? dirs.filter((dir) => {
        const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"))
        return pkg.name === packageName || path.basename(dir) === packageName
      })
    : dirs
  if (packageName && selected.length === 0) {
    console.error(`pack-check FAILED: no workspace package "${packageName}"`)
    process.exitCode = 2
    return
  }

  const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oc-collections-pack-check-"))
  const failures = []

  const pinProblems = specPinProblems()
  console.log(`spec checker pin: ${pinProblems.length ? "FAIL " + pinProblems.join("; ") : "matches docs-check.json"}`)
  if (pinProblems.length > 0) failures.push("docs/spec/checker.md")

  try {
    for (const dir of selected) {
      const pkgPath = path.join(dir, "package.json")
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"))
      const contentProblems = packContentProblems(dir, pkg)
      const destination = path.join(outRoot, path.basename(dir))
      fs.mkdirSync(destination, { recursive: true })

      console.log(`\n[pack] ${pkg.name}@${pkg.version}`)
      const packed = npm(["pack", "--workspace", pkg.name, "--pack-destination", destination])
      if (packed.status !== 0) {
        console.log(`  FAIL npm pack (exit ${packed.status})`)
        failures.push(pkg.name)
        continue
      }
      const filename = packed.stdout.trim().split(/\r?\n/).filter(Boolean).pop()
      const tgz = path.join(destination, filename)

      const listing = tar(["-tzf", tgz])
      if (listing.status !== 0) {
        console.log("  FAIL tar -tzf")
        failures.push(pkg.name)
        continue
      }
      const entries = listing.stdout.toString("utf8").split(/\r?\n/).filter(Boolean)
      const forbidden = entries.filter(isForbidden)

      const extracted = tar(["-xzf", tgz, "-O", "package/package.json"])
      const packedManifest = extracted.status === 0 ? extracted.stdout : Buffer.alloc(0)
      const builtManifest = fs.readFileSync(pkgPath)
      const manifestEqual = sha256(packedManifest) === sha256(builtManifest)

      const declared = new Set()
      if (pkg.main) declared.add(pkg.main)
      const bins = typeof pkg.bin === "string" ? { bin: pkg.bin } : (pkg.bin ?? {})
      for (const binRel of Object.values(bins)) declared.add(binRel)
      for (const target of exportTargets(pkg.exports)) declared.add(target)
      const missingEntries = [...declared]
        .map((target) => target.replace(/^\.\//, ""))
        .filter((target) => !entries.includes(`package/${target}`))

      const requiredFiles = (pkg.files ?? []).filter((file) => !String(file).startsWith("!"))
      const missingFiles = requiredFiles.filter((file) => {
        const clean = file.replace(/\/+$/, "")
        return !entries.some((entry) => entry === `package/${clean}` || entry.startsWith(`package/${clean}/`))
      })

      const ok = forbidden.length === 0 && manifestEqual && missingEntries.length === 0 && missingFiles.length === 0 && contentProblems.length === 0
      console.log(`  tarball: ${filename} (${entries.length} entries)`)
      console.log(`  forbidden entries: ${forbidden.length ? forbidden.join(", ") : "none"}`)
      console.log(`  manifest byte-equal: ${manifestEqual}`)
      console.log(`  entry points present: ${missingEntries.length ? "MISSING " + missingEntries.join(", ") : `yes (${declared.size})`}`)
      console.log(`  files entries present: ${missingFiles.length ? "MISSING " + missingFiles.join(", ") : `yes (${requiredFiles.length})`}`)
      console.log(`  pack contents: ${contentProblems.length ? "FAIL " + contentProblems.join("; ") : "ok (LICENSE in files, glyph, description == README lead, no tgz)"}`)
      console.log(`  ${ok ? "PASS" : "FAIL"}`)
      if (!ok) failures.push(pkg.name)
    }
  } finally {
    fs.rmSync(outRoot, { recursive: true, force: true })
  }

  if (failures.length > 0) {
    console.error(`\npack-check FAILED: ${failures.join(", ")}`)
    process.exitCode = 1
    return
  }
  console.log(`\npack-check: ${selected.length} workspace tarball(s) verified`)
}

main()
