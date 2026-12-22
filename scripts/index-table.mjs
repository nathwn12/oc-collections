#!/usr/bin/env node
import fs from "node:fs"
import path from "node:path"

export const ROOT = path.resolve(import.meta.dirname, "..")

export function packageLabel(name) {
  const match = /^@[^/]+\/(.+)$/.exec(String(name))
  return match ? match[1] : String(name)
}

export function readReadme(readmePath) {
  const text = fs.readFileSync(readmePath, "utf8")
  const eol = text.includes("\r\n") ? "\r\n" : "\n"
  const lines = text.split(/\r?\n/)
  const rows = []
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    if (!line.startsWith("|")) continue
    const cells = line
      .trim()
      .replace(/^\|+/, "")
      .replace(/\|+$/, "")
      .split("|")
    if (cells.length < 2) continue
    const name = cells[0].trim()
    if (name === "Repo" || name === "Package" || /^[-: ]+$/.test(name)) continue
    rows.push({ name, line, index, cells })
  }
  return { text, eol, lines, rows }
}

export function cellVersion(row) {
  return row.cells.length >= 3 ? row.cells[2].trim() : ""
}

export function cellPin(cell) {
  const match = /`([^`]+)`/.exec(cell)
  return match ? match[1] : null
}

export function readInventory(root = ROOT) {
  const entries = new Map()
  const add = (manifestPath, dir) => {
    const pkg = JSON.parse(fs.readFileSync(manifestPath, "utf8"))
    if (typeof pkg.name !== "string" || pkg.name.length === 0) return
    entries.set(packageLabel(pkg.name), { label: packageLabel(pkg.name), name: pkg.name, version: pkg.version, dir })
  }
  add(path.join(root, "package.json"), root)
  for (const base of ["packages", "archive"]) {
    const dir = path.join(root, base)
    if (!fs.existsSync(dir)) continue
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const manifest = path.join(dir, entry.name, "package.json")
      if (fs.existsSync(manifest)) add(manifest, path.join(dir, entry.name))
    }
  }
  return entries
}
