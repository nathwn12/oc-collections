#!/usr/bin/env node
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(import.meta.dirname, "..")
const SELF = fileURLToPath(import.meta.url)

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function badgePattern(name) {
  const encoded = name.split("/").map(encodeURIComponent).join("%2F")
  const raw = name.replace("/", "%2F")
  const variants = [...new Set([encoded, raw, name])].map(escapeRegExp).join("|")
  return new RegExp("https://img\\.shields\\.io/npm/v/(?:" + variants + ")(?:[?#\\s\"')]|$)", "i")
}

export function installPattern(name, label) {
  const names = [...new Set([name, label])].map(escapeRegExp).join("|")
  const plugin = new RegExp("^\\s*opencode plugin add (?:" + names + ")(?:@\\S+)?\\s*$")
  const mcp = new RegExp("^\\s*opencode mcp add \\S+ -- npx -y (?:" + names + ")(?:@\\S+)?\\s*$")
  const cli = new RegExp("^\\s*npx --yes (?:" + names + ")(?:@\\S+)?\\s+\\S+")
  return { plugin, mcp, cli }
}

export function checkReadme(text, manifest) {
  const problems = []
  const name = manifest.name
  const label = name.replace(/^@[^/]+\//, "")
  const badge = badgePattern(name)
  if (!badge.test(text)) problems.push("missing npm-version badge for " + name + " (https://img.shields.io/npm/v/" + name.replace("/", "%2F") + ")")
  const lines = text.split(/\r?\n/)
  const commands = installPattern(name, label)
  const ok = lines.some((line) => commands.plugin.test(line) || commands.mcp.test(line) || commands.cli.test(line))
  if (!ok) problems.push("missing official install command for " + name + " (opencode plugin add / opencode mcp add ... npx -y / npx --yes)")
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const pin = new RegExp(escaped + "[\"'`\\s:@]+\\d+\\.\\d+\\.\\d+", "i")
  if (pin.test(text)) problems.push("version literal beside the package name")
  return problems
}

function packageDirs(root) {
  const base = path.join(root, "packages")
  if (!fs.existsSync(base)) return []
  return fs.readdirSync(base, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(base, entry.name, "package.json")))
    .map((entry) => path.join(base, entry.name))
    .sort()
}

function runTree(root, quiet = false) {
  const dirs = packageDirs(root)
  if (dirs.length === 0) {
    if (!quiet) console.log("[readme-contract] no packages found under " + root)
    return { failed: 1, checked: 0 }
  }
  let failed = 0
  let checked = 0
  for (const dir of dirs) {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"))
    const readme = path.join(dir, "README.md")
    if (!fs.existsSync(readme)) {
      failed++
      if (!quiet) console.log("FAIL " + path.basename(dir) + ": README.md missing")
      continue
    }
    checked++
    const problems = checkReadme(fs.readFileSync(readme, "utf8"), manifest)
    for (const problem of problems) {
      failed++
      if (!quiet) console.log("FAIL " + path.basename(dir) + ": " + problem)
    }
  }
  if (!quiet) console.log("readme-contract: checked=" + checked + " failed=" + failed)
  return { failed, checked }
}

function selftest() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "readme-contract-selftest-"))
  let failed = 0
  const check = (name, condition) => {
    if (condition) console.log("PASS " + name)
    else { console.log("FAIL " + name); failed++ }
  }
  const fixture = (name, manifest, readme) => {
    const caseRoot = path.join(root, name)
    const dir = path.join(caseRoot, "packages", "pkg")
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(manifest))
    fs.writeFileSync(path.join(dir, "README.md"), readme)
    return runTree(caseRoot, true)
  }
  try {
    const badge = '<img src="https://img.shields.io/npm/v/@scope%2Fgood" alt="npm version" />'
    const good = fixture("good", { name: "@scope/good", version: "1.0.0" }, badge + "\n\n```sh\nopencode plugin add @scope/good\n```\n")
    check("valid package passes", good.failed === 0 && good.checked === 1)

    const noBadge = fixture("nobadge", { name: "@scope/nobadge", version: "1.0.0" }, "```sh\nopencode plugin add @scope/nobadge\n```\n")
    check("missing badge fails", noBadge.failed === 1)

    const noInstall = fixture("noinstall", { name: "noinstall", version: "1.0.0" }, '<img src="https://img.shields.io/npm/v/noinstall" alt="npm version" />\n')
    check("missing install command fails", noInstall.failed === 1)

    const literal = fixture("literal", { name: "literal", version: "1.0.0" }, '<img src="https://img.shields.io/npm/v/literal" />\nopencode plugin add literal\nVersion literal 1.2.3 beside literal\n')
    check("version literal fails", literal.failed === 1)

    const mcp = fixture("mcp", { name: "@scope/mcp", version: "1.0.0" }, '<img src="https://img.shields.io/npm/v/@scope%2Fmcp" />\nopencode mcp add mcp -- npx -y @scope/mcp\n')
    check("mcp install command passes", mcp.failed === 0)

    const cli = fixture("cli", { name: "tool-cli", version: "1.0.0" }, '<img src="https://img.shields.io/npm/v/tool-cli" />\nnpx --yes tool-cli setup\n')
    check("cli install command passes", cli.failed === 0)

    const unknown = spawnSync(process.execPath, [SELF, "--bogus"], { encoding: "utf8" })
    check("unknown flag exits 2", unknown.status === 2)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
  console.log("readme-contract: selftest failed=" + failed)
  return failed
}

const args = process.argv.slice(2)
if (args.includes("--selftest")) {
  if (args.some((arg) => arg !== "--selftest")) { console.error("usage: node scripts/check-readme-contract.mjs [--selftest]"); process.exitCode = 2 }
  else process.exitCode = selftest() === 0 ? 0 : 1
} else if (args.length > 0) {
  console.error("usage: node scripts/check-readme-contract.mjs [--selftest]")
  process.exitCode = 2
} else {
  const result = runTree(ROOT)
  process.exitCode = result.failed === 0 ? 0 : 1
}
