
import type { Plugin } from "@opencode/plugin/tui";
import { asCount, asRecord, type SessionLike } from "./coerce.js";
import { DEFAULT_TPS_SCOPE, type TpsScope } from "./config.js";
import { createRealtimeTps, type RealtimeTps } from "./realtime-tps.js";
import {
  settledAverageRate,
  turnKey,
  turnSpan,
  type ThroughputSpan,
} from "./stats.js";

interface TpsScan {
  readonly ok: boolean;
  readonly assistant: number;
  readonly stamped: number;
  readonly settled: readonly ThroughputSpan[];
}

export interface TpsLiveReads {
  readonly elapsedMsOf?: (sessionID: string, now: number) => number | undefined;
}

export function createTpsReader(
  context: Plugin.Context,
  live?: TpsLiveReads,
  scope: TpsScope = DEFAULT_TPS_SCOPE,
  realtime?: RealtimeTps,
  wantsAvg = true,
) {
  const TPS_CACHE_MS = 1_000;
  let hostStamps: boolean | undefined;
  let tpsCache: { readonly sessionID: string; readonly at: number; readonly avg: number | undefined } | undefined;
  const tracker = realtime ?? createRealtimeTps(context);

  const scanMessages = (id: string, now: number): TpsScan => {
    let messages: readonly unknown[];
    try {
      messages = context.data.session.message.list(id) ?? [];
    } catch {
      return { ok: false, assistant: 0, stamped: 0, settled: [] };
    }
    const settled: ThroughputSpan[] = [];
    let assistant = 0;
    let stamped = 0;
    for (const entry of messages) {
      const message = asRecord(entry);
      if (message?.["type"] !== "assistant") continue;
      assistant += 1;
      const stamp = asRecord(message["time"]);
      const created = asCount(stamp?.["created"]);
      const completed = asCount(stamp?.["completed"]);
      const streamed = asCount(stamp?.["streamed"]);
      if (created === undefined && completed === undefined && streamed === undefined) continue;
      stamped += 1;
      const span = turnSpan(created, completed, streamed, now);
      if (span === undefined) continue;
      const tokens = asRecord(message["tokens"]);
      const output = tokens?.["output"];
      const reasoning = tokens?.["reasoning"];
      const settledTurn = completed !== undefined || streamed !== undefined;
      const key = turnKey(message["id"], created, completed, output, streamed);
      const turn: ThroughputSpan = {
        key: settledTurn ? `${key}:${asCount(reasoning) ?? "?"}` : key,
        tokens: output,
        reasoning,
        ...span,
      };
      if (streamed !== undefined) settled.push(turn);
    }
    return { ok: true, assistant, stamped, settled };
  };

  const familyIds = (sessionID: string): readonly string[] => {
    const ids = [sessionID];
    const seen = new Set(ids);
    try {
      for (const id of context.data.session.family(sessionID) ?? []) {
        if (id === sessionID || seen.has(id)) continue;
        seen.add(id);
        ids.push(id);
      }
    } catch {
    }
    return ids;
  };

  const scanScope = (ids: readonly string[], now: number): TpsScan => {
    let ok = true;
    let assistant = 0;
    let stamped = 0;
    const settled: ThroughputSpan[] = [];
    for (const id of ids) {
      const scan = scanMessages(id, now);
      ok = ok && scan.ok;
      assistant += scan.assistant;
      stamped += scan.stamped;
      for (const span of scan.settled) settled.push({ ...span, key: `${id} ${String(span.key)}` });
    }
    return { ok, assistant, stamped, settled };
  };

  const recordGeneration = (session: SessionLike | undefined): number => {
    const tokens = asRecord(session?.tokens);
    return (asCount(tokens?.["output"]) ?? 0) + (asCount(tokens?.["reasoning"]) ?? 0);
  };

  const familyGeneration = (
    sessionID: string,
    session: SessionLike | undefined,
    ids: readonly string[],
  ): { readonly ok: boolean; readonly generation: number } => {
    let generation = recordGeneration(session);
    let ok = true;
    for (const id of ids) {
      if (id === sessionID) continue;
      try {
        generation += recordGeneration(context.data.session.get(id) as SessionLike | undefined);
      } catch {
        ok = false;
      }
    }
    return { ok, generation };
  };

  interface TpsFigures {
    readonly rt: number;
    readonly avg: number | undefined;
    readonly ttft?: number | undefined;
  }

  const settledSpansOf = (sessionID: string): TpsScan => {
    const now = Date.now();
    if (hostStamps === false) return { ok: true, assistant: 0, stamped: 0, settled: [] };
    return scope === "family" ? scanScope(familyIds(sessionID), now) : scanMessages(sessionID, now);
  };

  const computeAvg = (
    sessionID: string,
    session: SessionLike | undefined,
    provided: TpsScan | undefined,
    ids: readonly string[],
  ): number | undefined => {
    const time = asRecord(session?.time);
    const created = asCount(time?.["created"]);

    const now = Date.now();

    const scan: TpsScan = provided ??
      (hostStamps === false
        ? { ok: true, assistant: 0, stamped: 0, settled: [] }
        : scope === "family"
          ? scanScope(ids, now)
          : scanMessages(sessionID, now));

    if (hostStamps === undefined) {
      if (scan.stamped > 0) hostStamps = true;
      else if (scan.ok && scan.assistant > 0) hostStamps = false;
      else return undefined;
    }

    if (hostStamps === true) {
      if (scope === "family" && scan.ok === false) return undefined;
      return settledAverageRate(scan.settled);
    }

    const family = scope === "family" ? familyGeneration(sessionID, session, ids) : undefined;
    if (family !== undefined && family.ok === false) return undefined;
    const generation = family?.generation ?? recordGeneration(session);
    if (created === undefined && scope === "session") {
      return undefined;
    }
    let genMs = 0;
    try {
      genMs = live?.elapsedMsOf?.(sessionID, now) ?? 0;
    } catch {
      genMs = 0;
    }
    return genMs > 0 ? generation / (genMs / 1_000) : undefined;
  };

  const sessionTps = (
    sessionID: string,
    session: SessionLike | undefined,
    settled?: TpsScan,
  ): TpsFigures => {
    const ids = scope === "family" ? familyIds(sessionID) : [sessionID];
    let rt = 0;
    try {
      rt = tracker.rate(sessionID, ids);
    } catch {
      rt = 0;
    }
    let ttft: number | undefined;
    try {
      ttft = tracker.ttft(ids);
    } catch {
      ttft = undefined;
    }
    if (!wantsAvg) return { rt, avg: undefined, ttft };
    const cached = tpsCache;
    if (cached !== undefined && cached.sessionID === sessionID && Date.now() - cached.at < TPS_CACHE_MS) {
      return { rt, avg: cached.avg, ttft };
    }
    const avg = computeAvg(sessionID, session, settled, ids);
    tpsCache = { sessionID, at: Date.now(), avg };
    return { rt, avg, ttft };
  };

  return { sessionTps, settledSpansOf };
}
