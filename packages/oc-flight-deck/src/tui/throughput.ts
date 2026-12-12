
import { asCount, asText } from "./coerce.js";

export interface ThroughputSpan {
  readonly key?: unknown;
  readonly tokens?: unknown;
  readonly reasoning?: unknown;
  readonly start?: unknown;
  readonly end?: unknown;
  readonly live?: boolean;
}

export function turnSpan(
  created: unknown,
  completed: unknown,
  streamed: unknown,
  nowMs: unknown,
): { readonly start: number; readonly end: number } | undefined {
  const start = asCount(created);
  if (start === undefined) return undefined;
  const ended = asCount(streamed) ?? asCount(completed) ?? asCount(nowMs);
  if (ended === undefined) return undefined;
  return { start, end: Math.max(start, ended) };
}

export function turnKey(
  id: unknown,
  created: unknown,
  completed: unknown,
  output: unknown,
  streamed?: unknown,
): string {
  const own = asText(id);
  if (own !== undefined) return `id:${own}`;
  const stamp = `t:${asCount(created) ?? "?"}:${asCount(completed) ?? "?"}`;
  if (asCount(completed) === undefined && asCount(streamed) === undefined) return stamp;
  return `${stamp}:${asCount(output) ?? "?"}`;
}

export interface SpanTotals {
  readonly tokens: number;
  readonly unionMs: number;
}

function mergedSpanMs(accepted: Array<{ start: number; end: number }>): number {
  accepted.sort((a, b) => a.start - b.start || a.end - b.end);
  const first = accepted[0];
  if (first === undefined) return 0;

  let unionMs = 0;
  let openStart = first.start;
  let openEnd = first.end;
  for (let index = 1; index < accepted.length; index += 1) {
    const next = accepted[index];
    if (next === undefined) continue;
    if (next.start <= openEnd) {
      if (next.end > openEnd) openEnd = next.end;
    } else {
      unionMs += openEnd - openStart;
      openStart = next.start;
      openEnd = next.end;
    }
  }
  unionMs += openEnd - openStart;

  return unionMs;
}

export function unionSpanTotals(spans: readonly ThroughputSpan[]): SpanTotals {
  const seen = new Set<string>();
  const accepted: Array<{ start: number; end: number }> = [];
  let tokens = 0;

  for (const span of spans) {
    const key = asText(span.key);
    if (key === undefined || seen.has(key)) continue;

    const start = asCount(span.start);
    const end = asCount(span.end);
    if (start === undefined || end === undefined) continue;
    const output = asCount(span.tokens);
    const reasoning = asCount(span.reasoning);

    seen.add(key);
    accepted.push({ start, end: Math.max(start, end) });
    tokens += (output ?? 0) + (reasoning ?? 0);
  }

  return { tokens, unionMs: mergedSpanMs(accepted) };
}

export function unionSpanMs(spans: readonly ThroughputSpan[]): number {
  const seen = new Set<string>();
  const accepted: Array<{ start: number; end: number }> = [];

  for (const span of spans) {
    const key = asText(span.key);
    if (key === undefined || seen.has(key)) continue;

    const start = asCount(span.start);
    const end = asCount(span.end);
    if (start === undefined || end === undefined) continue;

    seen.add(key);
    accepted.push({ start, end: Math.max(start, end) });
  }

  return mergedSpanMs(accepted);
}

export const TPS_EWMA_ALPHA = 0.3;

export const TPS_REPAINT_ABS = 1;
export const TPS_REPAINT_RATIO = 0.1;

export function smoothTpsRate(previous: number | undefined, sample: number, alpha: number = TPS_EWMA_ALPHA): number {
  if (previous === undefined || !Number.isFinite(previous)) return sample;
  if (!Number.isFinite(sample)) return previous;
  return previous + alpha * (sample - previous);
}

export function tpsNeedsRepaint(displayed: number | undefined, smoothed: number): boolean {
  if (displayed === undefined || !Number.isFinite(displayed)) return true;
  if (!Number.isFinite(smoothed)) return false;
  if (Math.abs(smoothed - displayed) >= TPS_REPAINT_ABS) return true;
  if (displayed === 0) return smoothed !== 0;
  return Math.abs(smoothed - displayed) / Math.abs(displayed) >= TPS_REPAINT_RATIO;
}

export function settledAverageRate(spans: readonly ThroughputSpan[]): number | undefined {
  const { tokens, unionMs } = unionSpanTotals(spans);
  if (unionMs <= 0) return undefined;
  return tokens / (unionMs / 1_000);
}
