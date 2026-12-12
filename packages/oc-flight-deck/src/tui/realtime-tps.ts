

import type { Plugin } from "@opencode/plugin/tui";
import { asCount, asRecord, asText } from "./coerce.js";
import { smoothTpsRate, TPS_EWMA_ALPHA, tpsNeedsRepaint } from "./throughput.js";

export const RT_SAMPLE_WINDOW_MS = 5_000;

export const RT_STALE_MS = 1_500;

export const RT_MAX_STEPS = 100;

export const RT_MAX_SESSIONS = 50;

interface RealtimeSample {
  readonly at: number;
  readonly tokens: number;
}

export function estimateDeltaTokens(delta: string): number {
  const bytes = Buffer.byteLength(delta, "utf8");
  return bytes > 0 ? Math.max(1, Math.ceil(bytes / 5)) : 0;
}

export interface RealtimeTps {
  readonly active: boolean;
  rate(displayedSessionID: string, ids: readonly string[]): number;
  ttft(ids: readonly string[]): number | undefined;
  dispose(): void;
}

interface DeltaReading {
  readonly sessionID: string;
  readonly delta: string;
  readonly at: number;
}

export function createRealtimeTps(
  context: Plugin.Context,
  opts?: { readonly now?: () => number },
): RealtimeTps {
  const now = opts?.now ?? Date.now;
  const samples = new Map<string, RealtimeSample[]>();
  const shown = new Map<string, { smoothed: number | undefined; displayed: number | undefined }>();
  const pendingStarts = new Map<string, { sessionID: string; started: number; earliest: number | undefined }>();
  const ttftRings = new Map<string, number[]>();
  let disposed = false;
  let active = false;
  const releases: Array<() => void> = [];

  const trim = (ring: RealtimeSample[]): RealtimeSample[] => {
    const at = now();
    const kept = ring.filter((sample) => at - sample.at <= RT_SAMPLE_WINDOW_MS);
    return kept.length === ring.length ? ring : kept;
  };

  const remember = (sessionID: string, sample: RealtimeSample): void => {
    const known = samples.get(sessionID);
    if (known !== undefined) {
      samples.delete(sessionID);
      known.push(sample);
      samples.set(sessionID, trim(known));
      return;
    }
    if (samples.size >= RT_MAX_SESSIONS) {
      for (const oldest of samples.keys()) {
        samples.delete(oldest);
        break;
      }
    }
    samples.set(sessionID, trim([sample]));
  };

  const readDelta = (event: unknown): DeltaReading | undefined => {
    const record = asRecord(event);
    const data = asRecord(record?.["data"]);
    const sessionID = asText(data?.["sessionID"]);
    const raw = data?.["delta"];
    const delta = typeof raw === "string" ? raw : undefined;
    if (sessionID === undefined || delta === undefined) return undefined;
    const at = asCount(record?.["created"]) ?? now();
    return { sessionID, delta, at };
  };

  const ingest = (event: unknown): void => {
    if (disposed) return;
    const reading = readDelta(event);
    if (reading === undefined) return;
    remember(reading.sessionID, { at: reading.at, tokens: estimateDeltaTokens(reading.delta) });
    noteDelta(event, reading.at);
  };

  const noteDelta = (event: unknown, at: number): void => {
    const messageID = asText(asRecord(asRecord(event)?.["data"])?.["assistantMessageID"]);
    if (messageID === undefined) return;
    const pending = pendingStarts.get(messageID);
    if (pending === undefined) return;
    if (pending.earliest === undefined || at < pending.earliest) pending.earliest = at;
  };

  const stepStarted = (event: unknown): void => {
    if (disposed) return;
    const data = asRecord(asRecord(event)?.["data"]);
    const sessionID = asText(data?.["sessionID"]);
    const messageID = asText(data?.["assistantMessageID"]);
    const started = asCount(data?.["started"]);
    if (sessionID === undefined || messageID === undefined || started === undefined) return;
    pendingStarts.delete(messageID);
    if (pendingStarts.size >= RT_MAX_SESSIONS) {
      for (const oldest of pendingStarts.keys()) {
        pendingStarts.delete(oldest);
        break;
      }
    }
    pendingStarts.set(messageID, { sessionID, started, earliest: undefined });
  };

  const stepSettled = (event: unknown): void => {
    if (disposed) return;
    const messageID = asText(asRecord(asRecord(event)?.["data"])?.["assistantMessageID"]);
    if (messageID === undefined) return;
    const pending = pendingStarts.get(messageID);
    pendingStarts.delete(messageID);
    if (pending === undefined || pending.earliest === undefined) return;
    const value = Math.max(0, pending.earliest - pending.started);
    const ring = ttftRings.get(pending.sessionID);
    if (ring !== undefined) {
      ttftRings.delete(pending.sessionID);
      ring.push(value);
      if (ring.length > RT_MAX_STEPS) ring.splice(0, ring.length - RT_MAX_STEPS);
      ttftRings.set(pending.sessionID, ring);
      return;
    }
    if (ttftRings.size >= RT_MAX_SESSIONS) {
      for (const oldest of ttftRings.keys()) {
        ttftRings.delete(oldest);
        break;
      }
    }
    ttftRings.set(pending.sessionID, [value]);
  };

  try {
    const on = (context as { data?: { on?: unknown } }).data?.on;
    if (typeof on === "function") {
      const subscribe = on as Plugin.Context["data"]["on"];
      const track = (
        type: "session.text.delta" | "session.reasoning.delta" | "session.step.started" | "session.step.ended" | "session.step.failed",
        handler: (event: unknown) => void,
      ): void => {
        try {
          releases.push(subscribe(type, handler));
        } catch {
        }
      };
      track("session.text.delta", ingest);
      track("session.reasoning.delta", ingest);
      track("session.step.started", stepStarted);
      track("session.step.ended", stepSettled);
      track("session.step.failed", stepSettled);
      active = releases.length > 0;
    }
  } catch {
    active = false;
  }

  const coverageMs = (ordered: readonly RealtimeSample[], at: number): number => {
    const first = ordered[0];
    if (first === undefined) return 0;
    if (ordered.length === 1) {
      return Math.min(Math.max(at - first.at, 250), 1_000);
    }
    let duration = 0;
    for (let index = 1; index < ordered.length; index += 1) {
      duration += Math.max(0, (ordered[index]?.at ?? 0) - (ordered[index - 1]?.at ?? 0));
    }
    duration += Math.max(0, at - (ordered[ordered.length - 1]?.at ?? at));
    return duration;
  };

  const shownOf = (displayedSessionID: string): { smoothed: number | undefined; displayed: number | undefined } => {
    const known = shown.get(displayedSessionID);
    if (known !== undefined) {
      shown.delete(displayedSessionID);
      shown.set(displayedSessionID, known);
      return known;
    }
    const fresh = { smoothed: undefined as number | undefined, displayed: undefined as number | undefined };
    if (shown.size >= RT_MAX_SESSIONS) {
      for (const oldest of shown.keys()) {
        shown.delete(oldest);
        break;
      }
    }
    shown.set(displayedSessionID, fresh);
    return fresh;
  };

  const rate = (displayedSessionID: string, ids: readonly string[]): number => {
    if (!active || disposed) return 0;
    const at = now();
    const seen = new Set<string>();
    const windowed: RealtimeSample[] = [];
    let newest = Number.NEGATIVE_INFINITY;
    for (const id of ids) {
      if (typeof id !== "string" || seen.has(id)) continue;
      seen.add(id);
      const ring = samples.get(id);
      if (ring === undefined) continue;
      const kept = ring.filter((sample) => at - sample.at <= RT_SAMPLE_WINDOW_MS);
      if (kept.length !== ring.length) {
        if (kept.length === 0) samples.delete(id);
        else samples.set(id, kept);
      }
      let idNewest = Number.NEGATIVE_INFINITY;
      for (const sample of kept) {
        if (sample.at > idNewest) idNewest = sample.at;
      }
      if (kept.length === 0 || at - idNewest > RT_STALE_MS) continue;
      for (const sample of kept) {
        windowed.push(sample);
        if (sample.at > newest) newest = sample.at;
      }
    }
    if (windowed.length === 0 || at - newest > RT_STALE_MS) return 0;
    windowed.sort((a, b) => a.at - b.at);
    const durationMs = coverageMs(windowed, at);
    if (!(durationMs > 0)) return 0;
    const tokens = windowed.reduce((sum, sample) => sum + sample.tokens, 0);
    const instant = tokens / (durationMs / 1_000);
    if (!Number.isFinite(instant) || instant <= 0) return 0;
    const state = shownOf(displayedSessionID);
    state.smoothed = smoothTpsRate(state.smoothed, instant, TPS_EWMA_ALPHA);
    if (tpsNeedsRepaint(state.displayed, state.smoothed)) state.displayed = state.smoothed;
    return state.displayed ?? 0;
  };

  const ttft = (ids: readonly string[]): number | undefined => {
    if (!active || disposed) return undefined;
    const seen = new Set<string>();
    let totalMs = 0;
    let count = 0;
    for (const id of ids) {
      if (typeof id !== "string" || seen.has(id)) continue;
      seen.add(id);
      const ring = ttftRings.get(id);
      if (ring === undefined) continue;
      for (const value of ring) {
        totalMs += value;
        count += 1;
      }
    }
    if (count === 0) return undefined;
    return totalMs / count / 1_000;
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    for (const release of releases) {
      try {
        release();
      } catch {
      }
    }
    releases.length = 0;
    samples.clear();
    shown.clear();
    pendingStarts.clear();
    ttftRings.clear();
  };

  return { get active() { return active && !disposed; }, rate, ttft, dispose };
}
