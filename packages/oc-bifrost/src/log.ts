
export type LogLevel = "info" | "warn" | "error"

export interface LogFields {
  plugin?: string
  correlationId?: string
  detail?: string
  [key: string]: unknown
}

const PAYLOAD_KEYS = new Set([
  "body",
  "message",
  "input",
  "output",
  "code",
  "content",
  "parts",
  "data",
  "args",
  "env",
  "options",
])

export function createCorrelationId(): string {
  try {
    const crypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
    if (typeof crypto?.randomUUID === "function") {
      return crypto.randomUUID().replace(/-/g, "").slice(0, 16)
    }
  } catch {
  }
  return `${Date.now().toString(36)}-${Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, "0")}`
}

export function formatLogLine(level: LogLevel, event: string, fields: LogFields = {}): string {
  const out: Record<string, unknown> = {
    ts: new Date().toISOString(),
    level,
    event,
  }
  if (typeof fields.plugin === "string") out.plugin = fields.plugin
  if (typeof fields.correlationId === "string") out.correlationId = fields.correlationId
  for (const [key, value] of Object.entries(fields)) {
    if (key === "plugin" || key === "correlationId") continue
    if (value === undefined) continue
    if (PAYLOAD_KEYS.has(key)) continue
    out[key] = value
  }
  return JSON.stringify(out)
}

export function log(level: LogLevel, event: string, fields: LogFields = {}): string {
  const line = formatLogLine(level, event, fields)
  if (level === "info") console.log(line)
  else console.warn(line)
  return line
}
