
import type { Plugin } from "@opencode/plugin/tui";
import { SETTLED_TOOL, readToolCall } from "./caution.js";
import { createActiveTime } from "./session-elapsed.js";
import { asCount, asRecord, asText, type SessionLike } from "./coerce.js";
import { turnKey, type ThroughputSpan } from "./stats.js";

type UsageKind = "exact" | "bounded" | "estimated";

interface UsageFigure {
  cost: number;
  kind: UsageKind;
}

export function locationOf(context: Plugin.Context) {
  try {
    return context.location ?? context.data.location.default();
  } catch {
    return context.location;
  }
}

interface TokenCounts {
  input: number;
  output: number;
  reasoning: number;
  cache: { read: number; write: number };
}

export function createSessionReads(context: Plugin.Context) {
  const RECENT_MESSAGES = 4;

  const messagesOf = (sessionID: string): readonly unknown[] => {
    try {
      return context.data.session.message.list(sessionID) ?? [];
    } catch {
      return [];
    }
  };


  const emptyTokens = (): TokenCounts => ({
    input: 0,
    output: 0,
    reasoning: 0,
    cache: { read: 0, write: 0 },
  });

  const readTokens = (source: unknown): TokenCounts => {
    const record = asRecord(source);
    const tokens = emptyTokens();
    if (record === undefined) return tokens;
    tokens.input = asCount(record["input"]) ?? 0;
    tokens.output = asCount(record["output"]) ?? 0;
    tokens.reasoning = asCount(record["reasoning"]) ?? 0;
    const cache = asRecord(record["cache"]);
    tokens.cache.read = asCount(cache?.["read"]) ?? 0;
    tokens.cache.write = asCount(cache?.["write"]) ?? 0;
    return tokens;
  };

  const modelKeyOf = (model: unknown): string | undefined => {
    const ref = asRecord(model);
    const id = asText(ref?.["id"]) ?? asText(ref?.["modelID"]);
    if (id === undefined) return undefined;
    const provider = asText(ref?.["providerID"]);
    return provider === undefined ? id : `${provider}/${id}`;
  };

  const PRICE_PER_UNIT = 1_000_000;
  let pricedFrom: readonly unknown[] | undefined;
  let priceIndex = new Map<string, readonly { size: number; price: TokenCounts }[]>();

  const priceKey = (id: string, providerID: string | undefined): string =>
    providerID === undefined ? id : `${providerID}/${id}`;

  const readPrice = (source: unknown): TokenCounts | undefined => {
    const record = asRecord(source);
    if (record === undefined) return undefined;
    const input = asCount(record["input"]);
    const output = asCount(record["output"]);
    if (input === undefined || output === undefined) return undefined;
    const cache = asRecord(record["cache"]);
    return {
      input,
      output,
      reasoning: output,
      cache: {
        read: asCount(cache?.["read"]) ?? input,
        write: asCount(cache?.["write"]) ?? input,
      },
    };
  };

  const prices = (): Map<string, readonly { size: number; price: TokenCounts }[]> => {
    let entries: readonly unknown[] = [];
    try {
      entries = context.data.location.model.list(locationOf(context)) ?? [];
    } catch {
      entries = [];
    }
    if (entries === pricedFrom) return priceIndex;
    pricedFrom = entries;
    priceIndex = new Map();
    for (const entry of entries) {
      const record = asRecord(entry);
      if (record === undefined) continue;
      const id = asText(record["id"]) ?? asText(record["modelID"]);
      if (id === undefined) continue;
      const tiers: { size: number; price: TokenCounts }[] = [];
      const cost = record["cost"];
      const rows = Array.isArray(cost) ? cost : [cost];
      for (const row of rows) {
        const price = readPrice(row);
        if (price === undefined) continue;
        const tier = asRecord(asRecord(row)?.["tier"]);
        tiers.push({ size: asCount(tier?.["size"]) ?? 0, price });
      }
      if (tiers.length === 0) continue;
      tiers.sort((left, right) => left.size - right.size);
      priceIndex.set(priceKey(id, asText(record["providerID"])), tiers);
    }
    return priceIndex;
  };

  const catalogCost = (tokens: TokenCounts, model: unknown): number => {
    const ref = asRecord(model);
    const id = asText(ref?.["id"]) ?? asText(ref?.["modelID"]);
    if (id === undefined) return 0;
    const index = prices();
    const tiers = index.get(priceKey(id, asText(ref?.["providerID"]))) ?? index.get(id);
    if (tiers === undefined || tiers.length === 0) return 0;
    const prompt = tokens.input + tokens.cache.read + tokens.cache.write;
    let chosen = tiers[0];
    for (const tier of tiers) if (tier.size <= prompt) chosen = tier;
    const price = chosen?.price;
    if (price === undefined) return 0;
    const micro =
      tokens.input * price.input +
      tokens.output * price.output +
      tokens.reasoning * price.reasoning +
      tokens.cache.read * price.cache.read +
      tokens.cache.write * price.cache.write;
    return micro / PRICE_PER_UNIT;
  };

  const sessionCost = (
    sessionID: string,
    record: SessionLike | undefined,
  ): UsageFigure | undefined => {
    if (record === undefined) return undefined;
    const messages = messagesOf(sessionID);
    const model = modelKeyOf(record?.model);
    const created = asCount(asRecord(record?.time)?.["created"]) ?? 0;
    let cost = 0;
    let counted = 0;
    let estimated = false;
    for (const entry of messages) {
      const message = asRecord(entry);
      if (message?.["type"] !== "assistant") continue;
      const stamp = asCount(asRecord(message["time"])?.["created"]);
      if (stamp !== undefined && stamp < created) continue;
      if (model !== undefined && modelKeyOf(message["model"]) !== model) continue;
      const recorded = asCount(message["cost"]);
      const stepTokens = asRecord(message["tokens"]);
      if (recorded === undefined && stepTokens === undefined) continue;
      counted += 1;
      if (recorded !== undefined && recorded > 0) {
        cost += recorded;
      } else {
        cost += catalogCost(readTokens(stepTokens), message["model"]);
        estimated = true;
      }
    }
    if (counted === 0) return undefined;
    return { cost, kind: estimated ? "estimated" : "bounded" };
  };

  const hostFamilyCost = (sessionID: string): number | undefined => {
    try {
      const accessor = context.data.session.cost;
      if (typeof accessor !== "function") return undefined;
      return asCount(accessor.call(context.data.session, sessionID));
    } catch {
      return undefined;
    }
  };

  const treeTotals = (
    sessionID: string,
  ): { cost: number; count: number; tokens: TokenCounts; kind: UsageKind } | undefined => {
    let root = sessionID;
    try {
      root = context.data.session.root(sessionID) ?? sessionID;
    } catch {
      root = sessionID;
    }
    let ids: readonly string[];
    try {
      ids = context.data.session.family(root) ?? [root];
    } catch {
      ids = [root];
    }
    const members = ids.includes(root) ? ids : [root, ...ids];

    const recordOf = (id: string): SessionLike | undefined => {
      try {
        return context.data.session.get(id) as SessionLike | undefined;
      } catch {
        return undefined;
      }
    };

    const own = recordOf(root);
    if (own === undefined) return undefined;

    const tokens = emptyTokens();
    const addTokens = (record: SessionLike | undefined): void => {
      const read = readTokens(record?.tokens);
      tokens.input += read.input;
      tokens.output += read.output;
      tokens.reasoning += read.reasoning;
      tokens.cache.read += read.cache.read;
      tokens.cache.write += read.cache.write;
    };
    addTokens(own);

    let count = 0;
    for (const id of members) {
      if (id === root) continue;
      const child = recordOf(id);
      if (child === undefined) continue;
      count += 1;
      addTokens(child);
    }

    let visible = 0;
    let complete = true;
    for (const id of members) {
      const record = recordOf(id);
      if (record === undefined) {
        complete = false;
        continue;
      }
      const created = asCount(asRecord(record.time)?.["created"]) ?? 0;
      let charges = 0;
      for (const entry of messagesOf(id)) {
        const message = asRecord(entry);
        if (message?.["type"] !== "assistant") continue;
        const stamp = asCount(asRecord(message["time"])?.["created"]);
        if (stamp !== undefined && stamp < created) continue;
        charges += asCount(message["cost"]) ?? 0;
      }
      visible += Math.max(asCount(record.cost) ?? 0, charges);
    }

    let rolled = hostFamilyCost(root);
    if (rolled === undefined) {
      let total = 0;
      for (const id of members) total += asCount(recordOf(id)?.cost) ?? 0;
      rolled = total;
    }
    if (rolled > 0) {
      return {
        cost: rolled,
        count,
        tokens,
        kind: complete && rolled >= visible ? "exact" : "bounded",
      };
    }
    if (visible > 0) return { cost: visible, count, tokens, kind: "bounded" };
    if (!complete) return { cost: 0, count, tokens, kind: "bounded" };

    let priced = 0;
    for (const id of members) {
      const record = recordOf(id);
      if (record === undefined) continue;
      const created = asCount(asRecord(record.time)?.["created"]) ?? 0;
      const listed = messagesOf(id);
      let pricedHere = false;
      for (const entry of listed) {
        const message = asRecord(entry);
        if (message?.["type"] !== "assistant") continue;
        const stamp = asCount(asRecord(message["time"])?.["created"]);
        if (stamp !== undefined && stamp < created) continue;
        priced += catalogCost(readTokens(message["tokens"]), message["model"]);
        pricedHere = true;
      }
      if (!pricedHere) priced += catalogCost(readTokens(record.tokens), record.model);
    }
    if (priced > 0) return { cost: priced, count, tokens, kind: "estimated" };
    return { cost: 0, count, tokens, kind: "exact" };
  };

  const contextUsage = (sessionID: string, model: unknown) => {
    const messages = messagesOf(sessionID);
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const tokens = asRecord(asRecord(messages[index])?.tokens);
      const input = asCount(tokens?.input);
      if (tokens === undefined || input === undefined) continue;
      const cache = asRecord(tokens.cache);
      const used = input + (asCount(cache?.read) ?? 0) + (asCount(cache?.write) ?? 0);
      if (used === 0) return undefined;
      return { used, limit: contextLimit(model) };
    }
    return undefined;
  };

  const contextLimit = (model: unknown): number | undefined => {
    const ref = asRecord(model);
    const id = ref?.id;
    const providerID = ref?.providerID;
    if (typeof id !== "string") return undefined;
    try {
      const location = context.location ?? context.data.location.default();
      for (const entry of context.data.location.model.list(location) ?? []) {
        const record = asRecord(entry);
        if (record === undefined || record.id !== id) continue;
        if (typeof providerID === "string" && record.providerID !== providerID) continue;
        const limit = asRecord(record.limit);
        return asCount(limit?.context) ?? asCount(record.context) ?? asCount(record.contextWindow);
      }
    } catch {
      return undefined;
    }
    return undefined;
  };

  const statusOf = (sessionID: string): string | undefined => {
    try {
      return context.data.session.status(sessionID);
    } catch {
      return undefined;
    }
  };

  const recentParts = (sessionID: string): readonly unknown[] => {
    const parts: unknown[] = [];
    for (const entry of messagesOf(sessionID).slice(-RECENT_MESSAGES)) {
      const content = asRecord(entry)?.["content"];
      if (Array.isArray(content)) parts.push(...content);
    }
    return parts;
  };

  const shellsOf = (sessionID: string): readonly unknown[] => {
    try {
      const shells = context.data.shell.list(locationOf(context)) ?? [];
      return shells.filter(
        (entry) => asText(asRecord(asRecord(entry)?.["metadata"])?.["sessionID"]) === sessionID,
      );
    } catch {
      return [];
    }
  };

  const lastActivity = (sessionID: string): number | undefined => {
    const messages = messagesOf(sessionID);
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const time = asRecord(asRecord(messages[index])?.["time"]);
      const stamp =
        asCount(time?.["completed"]) ?? asCount(time?.["streamed"]) ?? asCount(time?.["created"]);
      if (stamp !== undefined) return stamp;
    }
    return undefined;
  };

  const permsOf = (
    sessionID: string,
  ): { count: number; action?: string; resource?: string } | undefined => {
    try {
      const requests = context.data.session.permission.list(sessionID);
      if (requests === undefined || requests.length === 0) return undefined;
      const first = asRecord(requests[0]);
      const action = typeof first?.["action"] === "string" ? first["action"] : undefined;
      const resources = Array.isArray(first?.["resources"]) ? first["resources"] : [];
      const resource = typeof resources[0] === "string" ? resources[0] : undefined;
      return { count: requests.length, action, resource };
    } catch {
      return undefined;
    }
  };

  const openTurnOf = (sessionID: string): boolean => {
    const messages = messagesOf(sessionID);
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = asRecord(messages[index]);
      const type = asText(message?.["type"]);
      if (type !== "user" && type !== "assistant") continue;
      if (type === "user") return true;
      return asCount(asRecord(message?.["time"])?.["completed"]) === undefined;
    }
    return false;
  };

  const pausedOf = (sessionID: string): boolean => {
    if (permsOf(sessionID) !== undefined) return true;
    for (const part of recentParts(sessionID)) {
      const call = readToolCall(part);
      if (call !== undefined && call.name === "question" && !SETTLED_TOOL.has(call.status)) return true;
    }
    return false;
  };

  const busy = (sessionID: string): boolean | undefined => {
    const status = statusOf(sessionID);

    try {
      for (const part of recentParts(sessionID)) {
        const call = readToolCall(part);
        if (call !== undefined && !SETTLED_TOOL.has(call.status)) return true;
      }
    } catch {
    }

    try {
      if (shellsOf(sessionID).some((entry) => asRecord(entry)?.["status"] === "running")) return true;
    } catch {
    }

    try {
      for (const id of context.data.session.family(sessionID) ?? []) {
        if (id === sessionID) continue;
        try {
          if (context.data.session.status(id) === "running") return true;
        } catch {
        }
      }
    } catch {
    }

    if (openTurnOf(sessionID)) return true;
    return status === undefined ? undefined : false;
  };

  const spansOf = (sessionID: string, _now?: number): readonly ThroughputSpan[] => {
    try {
      let live = false;
      try {
        live = busy(sessionID) === true;
      } catch {
        live = false;
      }
      const ids = new Set<string>([sessionID]);
      try {
        for (const id of context.data.session.family(sessionID) ?? []) ids.add(id);
      } catch {
      }
      const spans: ThroughputSpan[] = [];
      for (const id of ids) {
        for (const entry of messagesOf(id)) {
          const message = asRecord(entry);
          if (message?.["type"] !== "assistant") continue;
          const stamp = asRecord(message["time"]);
          const created = asCount(stamp?.["created"]);
          if (created === undefined) continue;
          const completed = asCount(stamp?.["completed"]);
          const streamed = asCount(stamp?.["streamed"]);
          const end = completed ?? (streamed ?? created);
          if (!Number.isFinite(end)) continue;
          const output = asRecord(message["tokens"])?.["output"];
          spans.push({
            key: turnKey(message["id"], created, completed, output, streamed),
            start: created,
            end: Math.max(created, end),
            live: completed === undefined && live,
          });
        }
      }
      return spans;
    } catch {
      return [];
    }
  };

  const knows = (sessionID: string): boolean => {
    try {
      return context.data.session.get(sessionID) !== undefined;
    } catch {
      return false;
    }
  };

  const activeTime = createActiveTime({ spansOf, knows });
  const sessionElapsed = (
    sessionID: string,
    now: number = Date.now(),
    provided?: readonly ThroughputSpan[],
  ): number | undefined => activeTime(sessionID, now, provided);

  return {
    spansOf,
    messagesOf,
    treeTotals,
    sessionCost,
    contextUsage,
    sessionElapsed,
    statusOf,
    recentParts,
    shellsOf,
    lastActivity,
    permsOf,
    openTurnOf,
    pausedOf,
    busy,
  };
}