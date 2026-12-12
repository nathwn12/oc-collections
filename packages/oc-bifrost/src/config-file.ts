import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { BifrostOptions } from "./types.js"

export const BIFROST_CONFIG_FILENAME = "oc-bifrost.jsonc"

const FILE_KEYS = [
  "plugins",
  "strict",
  "verbose",
  "freshness",
  "trustRemote",
  "provision",
  "wireTui",
  "cliJsonPath",
] as const

export function resolveBifrostConfigDir(
  env: NodeJS.ProcessEnv = process.env,
  homeDirectory = os.homedir(),
): string {
  const override = env.OPENCODE_CONFIG_DIR
  if (override) return override
  const xdg = env.XDG_CONFIG_HOME
  const base = xdg ?? path.join(homeDirectory, ".config")
  return path.join(base, "opencode")
}

export function resolveBifrostConfigPath(
  dir?: string,
  env?: NodeJS.ProcessEnv,
  homeDirectory?: string,
): string {
  return path.join(
    dir ?? resolveBifrostConfigDir(env, homeDirectory ?? os.homedir()),
    BIFROST_CONFIG_FILENAME,
  )
}

export function parseBifrostJsonc(text: string): unknown {
  let stripped = ""
  let inString = false
  let escaped = false
  let inLineComment = false
  let inBlockComment = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    const next = text[i + 1]
    if (inLineComment) {
      if (char === "\n") {
        inLineComment = false
        stripped += char
      }
      continue
    }
    if (inBlockComment) {
      if (char === "*" && next === "/") {
        inBlockComment = false
        i += 1
        continue
      }
      if (char === "\n") stripped += char
      continue
    }
    if (inString) {
      stripped += char
      if (escaped) escaped = false
      else if (char === "\\") escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      stripped += char
      continue
    }
    if (char === "/" && next === "/") {
      inLineComment = true
      i += 1
      continue
    }
    if (char === "/" && next === "*") {
      inBlockComment = true
      i += 1
      continue
    }
    stripped += char
  }
  let out = ""
  inString = false
  escaped = false
  for (let i = 0; i < stripped.length; i++) {
    const char = stripped[i]
    if (inString) {
      out += char
      if (escaped) escaped = false
      else if (char === "\\") escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      out += char
      continue
    }
    if (char === ",") {
      let j = i + 1
      while (j < stripped.length && /\s/.test(stripped[j]!)) j++
      const closer = stripped[j]
      if (closer === "}" || closer === "]") continue
    }
    out += char
  }
  return JSON.parse(out)
}

export function readBifrostFileConfig(configPath?: string): BifrostOptions {
  const target = configPath ?? resolveBifrostConfigPath()
  let raw: string
  try {
    raw = fs.readFileSync(target, "utf8")
  } catch {
    return {}
  }
  try {
    const parsed = parseBifrostJsonc(raw) as Record<string, unknown> | null
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
    const out: BifrostOptions = {}
    for (const key of FILE_KEYS) {
      const value = parsed[key]
      if (value === undefined) continue
      if (key === "plugins") {
        if (Array.isArray(value)) out.plugins = value as BifrostOptions["plugins"]
        continue
      }
      ;(out as Record<string, unknown>)[key] = value
    }
    return out
  } catch {
    return {}
  }
}

export function resolveBifrostOptions(
  options: BifrostOptions | undefined,
  file: BifrostOptions | undefined,
): BifrostOptions {
  const fromOptions = options ?? {}
  const fromFile = file ?? {}
  const merged: Record<string, unknown> = {}
  for (const key of FILE_KEYS) {
    if (key === "plugins") continue
    const own = (fromOptions as Record<string, unknown>)[key]
    const fallback = (fromFile as Record<string, unknown>)[key]
    const value = own !== undefined ? own : fallback
    if (value !== undefined) merged[key] = value
  }
  const ownPlugins = fromOptions.plugins ?? []
  merged.plugins = ownPlugins.length > 0 ? fromOptions.plugins : fromFile.plugins
  if (merged.plugins === undefined) delete merged.plugins
  return merged as BifrostOptions
}
