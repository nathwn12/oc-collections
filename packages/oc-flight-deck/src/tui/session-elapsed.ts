// Active time over a session scope's whole lifetime, derived rather than
// accumulated.
//
// The figure is the merged union of the assistant-turn spans the host already
// recorded for the scope (see ./stats.js), with a still-in-flight turn ending
// at `now` — recomputed from the host's own records on every fresh read, never
// from wall-clock since `time.created` and never persisted to disk. So a
// restart comes back with the same value instead of resetting (the host
// retains message rows across compaction), while a turn that is in flight
// climbs as `now` advances; when everything settles the figure freezes.
//
// A per-session high-water mark held in this process guarantees the row can
// never visibly step backwards while the host still reports those turns: a
// compaction that drops old messages, or a transient read failure, must not
// shrink what is on screen. Every read is floored at zero, and reads while
// the high-water is still zero return `undefined`, matching the row's own
// "nothing to show yet" behaviour.
//
// The row reads in whole seconds, so the computed union is cached per session
// for `cacheMs` (default one second — the display resolution): the fast tick
// must not rescan every message of the scope twenty times a second. The
// high-water moves only on a fresh computation, never on a cached read. One
// entry per session carries BOTH the mark and the short-lived computed union,
// and the mark is not a cache entry: it must never share a cache's eviction.
// When the map grows past `maxSessions` (default 256) a sweep drops the
// entries whose session the host no longer knows, asked through
// `reads.knows`, which defaults to "known" when absent. A forgotten session
// clears the sweep for free. When every entry is still known, a hard
// least-recently-used cap takes over: the session being drawn is protected,
// but a quiet session may be evicted. Eviction COSTS that session's mark:
// if it is drawn again it returns to the host's current figure, which may be
// lower than the one it used to show. That is the price of a bounded map; the
// figure on screen never steps backwards because the drawn entry is kept.
//
// Pure except for its own memory: it takes no clock and no context, so it is
// trivially testable.

import { unionSpanMs, type ThroughputSpan } from "./stats.js";

/** The assistant-turn spans on record for the scope, in-flight turns ending at `now`. */
export interface ActiveSpanReads {
  spansOf(sessionID: string, now: number): readonly ThroughputSpan[];
  /**
   * Whether the host still knows the session. The sweep consults this before
   * dropping an entry; absent, every session counts as known and nothing is
   * ever swept.
   */
  knows?(sessionID: string): boolean;
}

export interface ActiveTimeOptions {
  readonly cacheMs?: number;
  readonly maxSessions?: number;
}

/** One session's cached union and the most it has ever computed. */
interface ActiveEntry {
  union: number;
  at: number;
  high: number;
}

/**
 * Build the active clock. Each fresh computation re-derives the figure from
 * the host's own spans, so the record covers the scope's whole lifetime with
 * no overlap to double-count and nothing held over a restart to go stale —
 * and the high-water keeps the row monotonic across compactions and failed
 * reads alike. Reads while the high-water is zero return `undefined`,
 * matching the row's own "nothing to show yet" behaviour.
 */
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

  // Drop what the host has forgotten first: that mark can no longer be
  // defended, so it costs nothing to clear it.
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

  // A hard cap by least-recently-used, after the forgotten sweep. The entry
  // being drawn is protected: its mark is on screen, so dropping it would
  // step the row backwards. Every other entry may go: an evicted mark is
  // lost and a revisit falls back to the host's current figure, which may be
  // lower than what it once showed. That cost is bounded and honest next to
  // an unbounded map of sessions nobody looks at any more.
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
    // Every access refreshes recency, including a cached read: the cap below
    // must see the drawn session as the newest one, not merely a known one.
    if (entry !== undefined) {
      entries.delete(sessionID);
      entries.set(sessionID, entry);
    }
    // A stepped-back clock serves whatever is on record rather than rescanning
    // against a `now` the spans never belonged to, and a non-finite `now`
    // serves it too rather than inventing a figure.
    const fresh =
      entry === undefined || (Number.isFinite(now) && now - entry.at >= cacheMs);
    if (fresh && Number.isFinite(now)) {
      let union = 0;
      try {
        const source = provided ?? reads.spansOf(sessionID, now);
        // Clock-only projection: extend in-flight turns to this read's `now`
        // without re-reading the message history.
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
