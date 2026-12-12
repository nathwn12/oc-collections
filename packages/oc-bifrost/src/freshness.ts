import type { Preset } from "./preset.js"

export interface FreshnessResult {
  status: "current" | "behind" | "unknown"
  pinned: string
  latest?: string
  message: string
}

function segment(value: string | undefined): number {
  const parsed = Number.parseInt(String(value ?? ""), 10)
  return Number.isFinite(parsed) ? parsed : 0
}

interface ParsedTag {
  numbers: [number, number, number]
  prerelease: string | null
}

function parseTag(tag: string): ParsedTag {
  const raw = String(tag ?? "").trim().replace(/^[vV]/, "")
  const dash = raw.indexOf("-")
  const core = dash === -1 ? raw : raw.slice(0, dash)
  const prerelease = dash === -1 ? null : raw.slice(dash + 1)
  const parts = core.split(".")
  return {
    numbers: [segment(parts[0]), segment(parts[1]), segment(parts[2])],
    prerelease,
  }
}

function comparePrerelease(a: string, b: string): number {
  const left = a.split(".")
  const right = b.split(".")
  const length = Math.max(left.length, right.length)
  for (let i = 0; i < length; i++) {
    const l = left[i]
    const r = right[i]
    if (l === undefined) return -1
    if (r === undefined) return 1
    const ln = Number(l)
    const rn = Number(r)
    const numeric = Number.isFinite(ln) && Number.isFinite(rn) && l !== "" && r !== ""
    const order = numeric ? Math.sign(ln - rn) : l < r ? -1 : l > r ? 1 : 0
    if (order !== 0) return order
  }
  return 0
}

export function compareTags(a: string, b: string): number {
  const left = parseTag(a)
  const right = parseTag(b)
  for (let i = 0; i < 3; i++) {
    const order = Math.sign((left.numbers[i] ?? 0) - (right.numbers[i] ?? 0))
    if (order !== 0) return order
  }
  if (left.prerelease === null && right.prerelease !== null) return 1
  if (left.prerelease !== null && right.prerelease === null) return -1
  if (left.prerelease !== null && right.prerelease !== null) return comparePrerelease(left.prerelease, right.prerelease)
  return 0
}

export function pinnedNote(spec: Preset): string {
  return `vendored ${spec.id} ${spec.version} (${spec.source})`
}

export function freshnessEnabled(option: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  const value = option === undefined ? env?.OC_BIFROST_FRESHNESS : option
  return String(value ?? "").toLowerCase() === "online"
}

function behindMessage(spec: Preset, latest: string): string {
  return (
    `preset "${spec.id}" is behind: pinned ${spec.version}, upstream latest ${latest}. ` +
    `Update a source checkout with "npm run vendor:update" ` +
    `or an installed copy with "npm i @nathwn12/oc-bifrost@latest".`
  )
}

function unknownMessage(spec: Preset, why: string): string {
  return `preset "${spec.id}" freshness could not be checked (${why}); still pinned at ${spec.version}.`
}

function clampTimeout(value: number | undefined): number {
  const requested = typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 1500
  return Math.min(requested, 10_000)
}

export async function checkFreshness(
  spec: Preset,
  opts: {
    fetchImpl?: typeof fetch
    timeoutMs?: number
    env?: NodeJS.ProcessEnv
  } = {},
): Promise<FreshnessResult> {
  const pinned = spec.version
  try {
    const doFetch = opts.fetchImpl ?? globalThis.fetch
    const signal = AbortSignal.timeout(clampTimeout(opts.timeoutMs))
    const url = `https://api.github.com/repos/${spec.source}/releases/latest`
    const response = await doFetch(url, {
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "oc-bifrost-freshness",
      },
      signal,
    })
    if (!response.ok) return { status: "unknown", pinned, message: unknownMessage(spec, `HTTP ${response.status}`) }

    const data = (await response.json()) as Record<string, unknown> | null
    const tag = data && typeof data === "object" && typeof data["tag_name"] === "string" ? data["tag_name"].trim() : ""
    if (!tag) return { status: "unknown", pinned, message: unknownMessage(spec, "no release tag in the response") }

    if (compareTags(tag, pinned) > 0) {
      return { status: "behind", pinned, latest: tag, message: behindMessage(spec, tag) }
    }
    return {
      status: "current",
      pinned,
      latest: tag,
      message: `preset "${spec.id}" is current: pinned ${pinned}, upstream latest ${tag}.`,
    }
  } catch (error) {
    const why = error instanceof Error ? error.message : "unexpected failure"
    return { status: "unknown", pinned, message: unknownMessage(spec, why) }
  }
}
