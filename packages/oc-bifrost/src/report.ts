import type { HookReport, SupportLevel } from "./types.js"
import { log } from "./log.js"

export interface Reporter {
  readonly id: string
  readonly correlationId?: string
  readonly strict?: boolean
  record(hook: string, level: SupportLevel, note?: string): void
  warn(message: string): void
  readonly reports: HookReport[]
}

export interface ReporterOptions {
  strict?: boolean
  verbose?: boolean
  sink?: (line: string) => void
  correlationId?: string
}

export function createReporter(id: string, opts: ReporterOptions = {}): Reporter {
  const reports: HookReport[] = []
  const tag = `[oc-bifrost:${id}]`

  const emit = (event: string, message: string) => {
    const line = log("warn", event, { plugin: id, correlationId: opts.correlationId, detail: message })
    try {
      opts.sink?.(line)
    } catch {
    }
  }

  return {
    id,
    correlationId: opts.correlationId,
    reports,
    record(hook, level, note) {
      reports.push(note === undefined ? { hook, level } : { hook, level, note })
      if (level === "unsupported") {
        const line = `unsupported V1 hook "${hook}"${note ? ` — ${note}` : ""}`
        if (opts.strict) throw new Error(`${tag} ${line}`)
        emit("hook.unsupported", `${line}; skipped`)
      } else if (level === "partial" && opts.verbose !== false) {
        emit("hook.partial", `partial bridge for "${hook}"${note ? ` — ${note}` : ""}`)
      }
    },
    warn(message) {
      emit("bridge.warn", message)
    },
  }
}

export function renderReport(reporter: Reporter): string {
  const order: Record<SupportLevel, number> = { full: 0, mounted: 1, partial: 2, unsupported: 3 }
  const rows = [...reporter.reports].sort((a, b) => order[a.level] - order[b.level])
  return rows.map((row) => `  ${row.level.padEnd(11)} ${row.hook}${row.note ? ` — ${row.note}` : ""}`).join("\n")
}
