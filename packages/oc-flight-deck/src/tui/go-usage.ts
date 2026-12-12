
import { asRecord, asText } from "./coerce.js";

export interface GoWindow {
  readonly id: "5h" | "1w" | "1m";
  readonly used?: number;
  readonly limit?: number;
  readonly ratio?: number;
  readonly resetAtMs?: number;
  readonly status?: string;
}

export interface GoUsage {
  readonly windows: readonly GoWindow[];
}

const WINDOW_ORDER: readonly GoWindow["id"][] = ["5h", "1w", "1m"];

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function firstFinite(...candidates: readonly unknown[]): number | undefined {
  for (const candidate of candidates) {
    const value = asFiniteNumber(candidate);
    if (value !== undefined) return value;
  }
  return undefined;
}

function asInstantMs(value: unknown): number | undefined {
  const numeric = asFiniteNumber(value);
  if (numeric !== undefined) return numeric < 1e11 ? numeric * 1000 : numeric;
  const text = asText(value);
  if (text === undefined) return undefined;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function firstInstant(...candidates: readonly unknown[]): number | undefined {
  for (const candidate of candidates) {
    const value = asInstantMs(candidate);
    if (value !== undefined) return value;
  }
  return undefined;
}

function ratioFromPercent(value: unknown): number | undefined {
  const percent = asFiniteNumber(value);
  if (percent === undefined || percent < 0) return undefined;
  return Math.min(1, percent / 100);
}

function windowIdFrom(value: unknown): GoWindow["id"] | undefined {
  const text = asText(value);
  if (text === undefined) return undefined;
  const key = text.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (key.startsWith("rolling") || key === "5h" || key === "5hour" || key === "session") return "5h";
  if (key.startsWith("weekly") || key === "1w" || key === "week" || key === "7d") return "1w";
  if (key.startsWith("monthly") || key === "1m" || key === "month" || key === "30d") return "1m";
  return undefined;
}

function ratioOf(used: number | undefined, limit: number | undefined): number | undefined {
  if (used === undefined || limit === undefined || limit <= 0) return undefined;
  return used / limit;
}

function buildWindow(
  id: GoWindow["id"] | undefined,
  used: number | undefined,
  limit: number | undefined,
  resetAtMs: number | undefined,
  explicitRatio?: number,
  status?: string,
): GoWindow | undefined {
  if (id === undefined) return undefined;
  const ratio = explicitRatio ?? ratioOf(used, limit);
  if (used === undefined && limit === undefined && ratio === undefined) return undefined;
  const result: {
    -readonly [K in keyof GoWindow]: GoWindow[K];
  } = { id };
  if (used !== undefined) result.used = used;
  if (limit !== undefined) result.limit = limit;
  if (ratio !== undefined) result.ratio = ratio;
  if (resetAtMs !== undefined) result.resetAtMs = resetAtMs;
  if (status !== undefined) result.status = status;
  return result;
}

function normalizeWindowValue(value: unknown, idHint?: GoWindow["id"]): GoWindow | undefined {
  if (typeof value === "number") {
    return buildWindow(idHint, asFiniteNumber(value), undefined, undefined);
  }
  const record = asRecord(value);
  if (record === undefined) return undefined;
  const id = idHint ?? windowIdFrom(record.window) ?? windowIdFrom(record.id) ?? windowIdFrom(record.name);
  const used = firstFinite(record.usage, record.used, record.value, record.current, record.count);
  const limit = firstFinite(record.limit, record.max, record.total, record.cap, record.quota);
  const resetAtMs = firstInstant(record.resetAtMs, record.resetsAt, record.resetAt);
  const ratio = ratioFromPercent(record.percent);
  const status = record.limited === true ? "limited" : asText(record.status);
  return buildWindow(id, used, limit, resetAtMs, ratio, status);
}

function normalizeFlatWindow(
  top: Record<string, unknown>,
  id: GoWindow["id"],
  usedKey: string,
  limitKey: string,
  prefix: string,
): GoWindow | undefined {
  const used = asFiniteNumber(top[usedKey]);
  const limit = asFiniteNumber(top[limitKey]);
  const resetAtMs = firstInstant(top[`${prefix}ResetAtMs`], top[`${prefix}ResetsAt`], top[`${prefix}ResetAt`]);
  return buildWindow(id, used, limit, resetAtMs);
}

function collectKeyed(record: Record<string, unknown>, push: (window: GoWindow | undefined) => void): void {
  for (const [key, value] of Object.entries(record)) {
    const id = windowIdFrom(key);
    if (id === undefined) continue;
    push(normalizeWindowValue(value, id));
  }
}

export function normalizeGoUsage(raw: unknown): GoUsage | undefined {
  try {
    const windows: GoWindow[] = [];
    const seen = new Set<GoWindow["id"]>();
    const push = (window: GoWindow | undefined): void => {
      if (window === undefined || seen.has(window.id)) return;
      seen.add(window.id);
      windows.push(window);
    };

    if (Array.isArray(raw)) {
      for (const entry of raw) push(normalizeWindowValue(entry));
    } else {
      const top = asRecord(raw);
      if (top === undefined) return undefined;

      push(normalizeFlatWindow(top, "5h", "rollingUsage", "rollingLimit", "rolling"));
      push(normalizeFlatWindow(top, "1w", "weeklyUsage", "weeklyLimit", "weekly"));
      push(normalizeFlatWindow(top, "1m", "monthlyUsage", "monthlyLimit", "monthly"));

      const usage = asRecord(top.usage);
      if (usage !== undefined) collectKeyed(usage, push);

      const list = top.windows;
      if (Array.isArray(list)) {
        for (const entry of list) push(normalizeWindowValue(entry));
      } else {
        const keyed = asRecord(list);
        if (keyed !== undefined) collectKeyed(keyed, push);
      }

      if (windows.length === 0) push(normalizeWindowValue(top));
    }

    if (windows.length === 0) return undefined;
    windows.sort((a, b) => WINDOW_ORDER.indexOf(a.id) - WINDOW_ORDER.indexOf(b.id));
    return { windows };
  } catch {
    return undefined;
  }
}

export const GO_ERROR_RATIO = 0.9;

export const GO_OK_STATUSES: readonly string[] = ["ok"];

export function goTone(window: GoWindow): "error" | "normal" {
  if (window.ratio !== undefined && window.ratio >= GO_ERROR_RATIO) return "error";
  const status = window.status;
  if (status !== undefined && status !== "" && !GO_OK_STATUSES.includes(status)) return "error";
  return "normal";
}

export function formatRemaining(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 24) {
    if (hours === 0) return `${minutes}m`;
    const rest = Math.floor((ms - hours * 3_600_000) / 60_000);
    return rest > 0 ? `${hours}h${rest}m` : `${hours}h`;
  }
  const days = Math.floor(ms / 86_400_000);
  const rest = Math.floor((ms - days * 86_400_000) / 3_600_000);
  return rest > 0 ? `${days}d${rest}h` : `${days}d`;
}

export function goResetSuffix(window: GoWindow, nowMs: number): string | undefined {
  if (goTone(window) !== "error") return undefined;
  const resetAtMs = window.resetAtMs;
  if (resetAtMs === undefined || !Number.isFinite(resetAtMs) || !Number.isFinite(nowMs)) return undefined;
  const remaining = resetAtMs - nowMs;
  if (remaining <= 0) return undefined;
  return ` · ${formatRemaining(remaining)}`;
}
