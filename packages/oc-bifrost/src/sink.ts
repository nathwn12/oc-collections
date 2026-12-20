import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { log } from "./log.js"

export const MAX_REPORT_BYTES = 256 * 1024
const REPORT_FILENAME = "report.log"

const DISABLED = new Set(["off", "0", "false", "none"])

export interface ReportSink {
  readonly path: string
  readonly enabled: boolean
  write(text: string): void
}

export interface ReportSinkOptions {
  env?: NodeJS.ProcessEnv
  homeDirectory?: string
  path?: string
  maxBytes?: number
}

export function reportSinkEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !DISABLED.has(String(env?.OC_BIFROST_REPORT ?? "").trim().toLowerCase())
}

export function reportPath(homeDirectory = os.homedir(), env: NodeJS.ProcessEnv = process.env): string {
  const configured = String(env?.OC_BIFROST_REPORT ?? "").trim()
  if (configured !== "" && reportSinkEnabled(env)) return path.resolve(configured)
  const cacheHome = env.XDG_CACHE_HOME || path.join(homeDirectory, ".cache")
  return path.join(cacheHome, "opencode", "oc-bifrost", REPORT_FILENAME)
}

export function sanitizeReportText(text: string): string {
  return text.replace(/[\u0000-\u0009\u000b-\u001f\u007f\u0080-\u009f]/g, (char) =>
    `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  )
}

export function createReportSink(options: ReportSinkOptions = {}): ReportSink {
  const env = options.env ?? process.env
  const enabled = options.path !== undefined ? true : reportSinkEnabled(env)
  const file = options.path ?? reportPath(options.homeDirectory, env)
  const maxBytes =
    typeof options.maxBytes === "number" && Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? Math.floor(options.maxBytes)
      : MAX_REPORT_BYTES
  let warned = false

  return {
    path: file,
    enabled,
    write(text: string) {
      if (!enabled) return
      const body = sanitizeReportText(String(text))
      if (body.trim() === "") return
      const payload = Buffer.from(body.endsWith("\n") ? body : `${body}\n`, "utf8")
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
        if (payload.length >= maxBytes) {
          fs.writeFileSync(file, payload.subarray(payload.length - maxBytes), { mode: 0o600 })
          return
        }
        let current = 0
        try {
          current = fs.statSync(file).size
        } catch {
          current = 0
        }
        if (current + payload.length > maxBytes) {
          fs.writeFileSync(file, "", { mode: 0o600 })
        }
        fs.appendFileSync(file, payload, { mode: 0o600 })
      } catch (error) {
        if (!warned) {
          warned = true
          log("warn", "bridge.sink_unavailable", {
            detail:
              `[oc-bifrost] report sink unavailable at ${file}: ${(error as Error).message} ` +
              `(mounting is unaffected; set OC_BIFROST_REPORT=off to silence this)`,
          })
        }
      }
    },
  }
}
