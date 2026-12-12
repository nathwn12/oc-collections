
import { unionSpanMs, type ThroughputSpan } from "./stats.js";

export interface ActiveSpanReads {
  spansOf(sessionID: string, now: number): readonly ThroughputSpan[];
  knows?(sessionID: string): boolean;
}

export interface ActiveTimeOptions {
  readonly cacheMs?: number;
  readonly maxSessions?: number;
}

interface ActiveEntry {
  union: number;
  at: number;
  high: number;
}

export function createActiveTime(
  reads: ActiveSpanReads,
  options?: ActiveTimeOptions,
): (
  sessionID: string,
  now: number,
  provided?: readonly ThroughputSpan[],
) => number | undefined {
  const cacheMs = options?.cacheMs ?? 1_000;
  const maxSessions = options?.maxSessions ?? 256;
  const entries = new Map<string, ActiveEntry>();

  const sweepForgotten = (): void => {
    for (const id of entries.keys()) {
      let known = true;
      try {
        known = reads.knows?.(id) ?? true;
      } catch {
        known = true;
      }
      if (!known) entries.delete(id);
    }
  };

  const capToRecent = (drawn: string): void => {
    if (entries.size <= maxSessions) return;
    for (const id of entries.keys()) {
      if (entries.size <= maxSessions) break;
      if (id === drawn) continue;
      entries.delete(id);
    }
  };

  return function activeTimeMs(
    sessionID: string,
    now: number,
    provided?: readonly ThroughputSpan[],
  ): number | undefined {
    let entry = entries.get(sessionID);
    if (entry !== undefined) {
      entries.delete(sessionID);
      entries.set(sessionID, entry);
    }
    const fresh =
      entry === undefined || (Number.isFinite(now) && now - entry.at >= cacheMs);
    if (fresh && Number.isFinite(now)) {
      let union = 0;
      try {
        const source = provided ?? reads.spansOf(sessionID, now);
        union = unionSpanMs(source.map((span) => (span.live ? { ...span, end: now } : span)));
      } catch {
        union = 0;
      }
      if (!Number.isFinite(union) || union < 0) union = 0;
      const high = Math.max(entry?.high ?? 0, union);
      if (entry === undefined) {
        if (entries.size >= maxSessions) sweepForgotten();
        entry = { union, at: now, high };
        entries.set(sessionID, entry);
      } else {
        entry.union = union;
        entry.at = now;
        entry.high = high;
      }
    }
    capToRecent(sessionID);
    const high = entry?.high ?? 0;
    return high <= 0 ? undefined : high;
  };
}
