
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { normalizeGoUsage, type GoUsage, type GoWindow } from "./go-usage.js";

export type GoNoDataReason =
  | "no-client"
  | "no-key"
  | "no-go-key"
  | "no-go"
  | "http"
  | "parse"
  | "timeout"
  | "pending";

interface GoStoreState {
  value: GoUsage | null;
  reason: GoNoDataReason | null;
}

interface GoStore {
  readonly value?: unknown;
  readonly reason?: unknown;
}

type GoUpdate = (mutation: (draft: GoStoreState) => void) => void;

interface GoExperimentalUsage {
  readonly limits?: () => Promise<unknown>;
}

interface GoExperimentalClient {
  readonly usage?: GoExperimentalUsage;
}

interface GoCredentialClient {
  readonly credential?: GoCredentialStore;
  readonly experimental?: GoExperimentalClient;
  readonly api?: { readonly credential?: GoCredentialStore; readonly experimental?: GoExperimentalClient };
}

interface GoCredentialStore {
  readonly list: () => Promise<unknown>;
}

export interface GoHost {
  readonly storage?: {
    memory(key: string, options: { readonly initial: GoStoreState }): unknown;
  };
  readonly client?: GoCredentialClient;
  readonly data?: {
    readonly on?: unknown;
    readonly location?: {
      readonly provider?: unknown;
    };
  };
}

export interface GoDeps {
  readonly key?: () => string | undefined;
  readonly resolveKey?: () => Promise<string | undefined>;
  readonly fetchJson?: (url: string, init: RequestInit) => Promise<unknown>;
  readonly credentialTimeoutMs?: number;
}

interface GoBridge {
  readonly usage: GoUsage | undefined;
  readonly reason: GoNoDataReason | undefined;
  dispose(): void;
}

export const GO_KEY = "flight-deck.go";

export const GO_POLL_MS = 60_000;

export const GO_USAGE_URL = "https://opencode.ai/zen/go/v1/usage";

const GO_INTEGRATION_IDS: readonly string[] = ["opencode", "opencode-go"];

const GO_TIMEOUT_MS = 10_000;

export const GO_CREDENTIAL_TIMEOUT_MS = 6_000;

const GO_LOG_DIR = "opencode";
const GO_LOG_FILE = "flight-deck-go.log";

export const GO_LOG_ENV = "FLIGHT_DECK_GO_LOG";

function goLogEnabled(): boolean {
  try {
    return process.env[GO_LOG_ENV] === "1";
  } catch {
    return false;
  }
}

export const GO_LOG_MAX_LINES = 200;

async function defaultFetchJson(url: string, init: RequestInit): Promise<unknown> {
  const response = await fetch(url, init);
  if (!response.ok) {
    const error = new Error(`go usage: HTTP ${response.status}`) as Error & { status?: number };
    error.status = response.status;
    throw error;
  }
  return response.json();
}

function openStore(storage: NonNullable<GoHost["storage"]>): { store: GoStore; update: GoUpdate } | undefined {
  let opened: unknown;
  try {
    opened = storage.memory(GO_KEY, { initial: { value: null, reason: null } });
  } catch {
    return undefined;
  }

  if (!Array.isArray(opened) || opened.length < 2) return undefined;
  const [store, update] = opened as [unknown, unknown];
  if (store === null || typeof store !== "object") return undefined;
  if (typeof update !== "function") return undefined;

  return { store: store as GoStore, update: update as GoUpdate };
}

const GO_WINDOW_ORDER: readonly GoWindow["id"][] = ["5h", "1w", "1m"];

function asStoredNumber(value: unknown): number | undefined {
  try {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function asStoredWindow(entry: unknown, seen: Set<GoWindow["id"]>): GoWindow | undefined {
  try {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return undefined;
    const record = entry as Record<string, unknown>;
    let id: unknown;
    let ratioRaw: unknown;
    let usedRaw: unknown;
    let limitRaw: unknown;
    let resetRaw: unknown;
    let statusRaw: unknown;
    try {
      id = record["id"];
    } catch {
      return undefined;
    }
    if (id !== "5h" && id !== "1w" && id !== "1m") return undefined;
    if (seen.has(id)) return undefined;
    try {
      ratioRaw = record["ratio"];
    } catch {
      return undefined;
    }
    let ratio: number | undefined;
    if (ratioRaw !== undefined) {
      const finite = asStoredNumber(ratioRaw);
      if (finite === undefined) return undefined;
      ratio = Math.min(1, Math.max(0, finite));
    }
    let used: number | undefined;
    let limit: number | undefined;
    let resetAtMs: number | undefined;
    let status: string | undefined;
    try {
      usedRaw = record["used"];
      limitRaw = record["limit"];
      resetRaw = record["resetAtMs"];
      statusRaw = record["status"];
    } catch {
      return undefined;
    }
    used = asStoredNumber(usedRaw);
    limit = asStoredNumber(limitRaw);
    resetAtMs = asStoredNumber(resetRaw);
    try {
      if (typeof statusRaw === "string" && statusRaw.trim().length > 0) status = statusRaw.trim();
    } catch {
      status = undefined;
    }
    if (used === undefined && limit === undefined && ratio === undefined) return undefined;
    seen.add(id);
    const result: { -readonly [K in keyof GoWindow]: GoWindow[K] } = { id };
    if (used !== undefined) result.used = used;
    if (limit !== undefined) result.limit = limit;
    if (ratio !== undefined) result.ratio = ratio;
    if (resetAtMs !== undefined) result.resetAtMs = resetAtMs;
    if (status !== undefined) result.status = status;
    return result;
  } catch {
    return undefined;
  }
}

function readUsage(store: GoStore | undefined): GoUsage | undefined {
  try {
    const value = store?.value;
    if (value === null || value === undefined) return undefined;
    if (typeof value !== "object" || Array.isArray(value)) return undefined;
    let windowsRaw: unknown;
    try {
      windowsRaw = (value as Record<string, unknown>)["windows"];
    } catch {
      return undefined;
    }
    if (!Array.isArray(windowsRaw)) return undefined;
    const windows: GoWindow[] = [];
    const seen = new Set<GoWindow["id"]>();
    for (const entry of windowsRaw) {
      const window = asStoredWindow(entry, seen);
      if (window !== undefined) windows.push(window);
    }
    if (windows.length === 0) return undefined;
    windows.sort((a, b) => GO_WINDOW_ORDER.indexOf(a.id) - GO_WINDOW_ORDER.indexOf(b.id));
    return { windows };
  } catch {
    return undefined;
  }
}

export const GO_NO_DATA_REASONS: readonly GoNoDataReason[] = [
  "no-client",
  "no-key",
  "no-go-key",
  "no-go",
  "http",
  "parse",
  "timeout",
  "pending",
];

function readReason(store: GoStore | undefined): GoNoDataReason | undefined {
  try {
    const reason = store?.reason;
    if (typeof reason !== "string") return undefined;
    return (GO_NO_DATA_REASONS as readonly string[]).includes(reason) ? (reason as GoNoDataReason) : undefined;
  } catch {
    return undefined;
  }
}

function writeValue(
  opened: { store: GoStore; update: GoUpdate },
  value: GoUsage | null,
  reason: GoNoDataReason,
): boolean {
  try {
    opened.update((draft) => {
      draft.value = value;
      draft.reason = value === null ? reason : null;
    });
    return true;
  } catch {
    return false;
  }
}

function resolveKeyFn(deps: GoDeps | undefined): (() => string | undefined) | undefined {
  if (deps !== undefined) {
    try {
      if (typeof deps.key === "function") return deps.key;
    } catch {
    }
  }
  return undefined;
}

function resolveAsyncKeyFn(deps: GoDeps | undefined): (() => Promise<string | undefined>) | undefined {
  if (deps !== undefined) {
    try {
      if (typeof deps.resolveKey === "function") return deps.resolveKey;
    } catch {
    }
  }
  return undefined;
}

function keyOfValue(value: unknown): string | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (record["type"] !== "key") return undefined;
  const key = record["key"];
  return typeof key === "string" && key.length > 0 ? key : undefined;
}

function safeGet(target: unknown, key: string): unknown {
  try {
    if (target === null || (typeof target !== "object" && typeof target !== "function")) return undefined;
    return (target as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function resolveCredentialTimeout(deps: GoDeps | undefined): number {
  if (deps !== undefined) {
    try {
      const value = deps.credentialTimeoutMs;
      if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
    } catch {
    }
  }
  return GO_CREDENTIAL_TIMEOUT_MS;
}

export type GoKeySource = "credential" | "provider" | "none" | "experimental";

interface KeyAttempt {
  readonly key?: string;
  readonly reason?: GoNoDataReason;
  readonly answered: boolean;
}

type Settled =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly timedOut: boolean };

function settleCall(call: () => unknown, ms: number): Promise<Settled> {
  let produced: unknown;
  try {
    produced = call();
  } catch {
    return Promise.resolve({ ok: false, timedOut: false });
  }

  const thenable =
    produced !== null && (typeof produced === "object" || typeof produced === "function")
      ? (produced as { then?: unknown }).then
      : undefined;
  if (typeof thenable !== "function") return Promise.resolve({ ok: true, value: produced });

  return new Promise<Settled>((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, timedOut: true }), ms);
    (produced as Promise<unknown>).then(
      (value) => {
        clearTimeout(timer);
        resolve({ ok: true, value });
      },
      () => {
        clearTimeout(timer);
        resolve({ ok: false, timedOut: false });
      },
    );
  });
}

function asList(value: unknown): unknown[] | undefined {
  if (Array.isArray(value)) return value;
  if (value === null || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const data = record["data"];
  if (Array.isArray(data)) return data;
  const output = record["output"];
  if (Array.isArray(output)) return output;
  return undefined;
}

function isActive(value: unknown): boolean {
  return Boolean(value);
}

interface GoKeyMatch {
  readonly key?: string;
  readonly connected: boolean;
}

function goKeyMatchFromEntries(entries: readonly unknown[]): GoKeyMatch {
  let fallback: GoKeyMatch | undefined;
  let connected = false;
  for (const entry of entries) {
    if (entry === null || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const id = record["integrationID"];
    if (typeof id !== "string" || !GO_INTEGRATION_IDS.includes(id)) continue;
    connected = true;
    const key = keyOfValue(record["value"]);
    if (key === undefined) continue;
    if (isActive(record["active"])) return { key, connected: true };
    if (fallback === undefined) fallback = { key, connected: true };
  }
  return fallback ?? { connected };
}

async function credentialAttempt(store: unknown, ms: number): Promise<KeyAttempt> {
  const list = safeGet(store, "list");
  if (typeof list !== "function") return { reason: "no-client", answered: false };
  const settled = await settleCall(() => (list as () => unknown).call(store), ms);
  if (!settled.ok) return { reason: settled.timedOut ? "timeout" : "no-client", answered: false };
  const entries = asList(settled.value);
  if (entries === undefined) return { reason: "no-client", answered: false };
  const match = goKeyMatchFromEntries(entries);
  return match.key === undefined
    ? { reason: match.connected ? "no-go-key" : "no-key", answered: true }
    : { key: match.key, answered: true };
}

function providerKeyOf(info: unknown): string | undefined {
  if (info === null || typeof info !== "object") return undefined;
  const record = info as Record<string, unknown>;
  const id = record["id"];
  const integrationID = record["integrationID"];
  if (
    !(typeof id === "string" && GO_INTEGRATION_IDS.includes(id)) &&
    !(typeof integrationID === "string" && GO_INTEGRATION_IDS.includes(integrationID))
  )
    return undefined;
  const settings = record["settings"];
  if (settings === null || typeof settings !== "object") return undefined;
  const apiKey = (settings as Record<string, unknown>)["apiKey"];
  if (apiKey === "public") return undefined;
  return typeof apiKey === "string" && apiKey.length > 0 ? apiKey : undefined;
}

function unwrapOne(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  const data = (value as Record<string, unknown>)["data"];
  return data !== null && typeof data === "object" && !Array.isArray(data) ? data : value;
}

async function providerAttempt(provider: unknown, ms: number): Promise<KeyAttempt> {
  if (provider === null || typeof provider !== "object") return { reason: "no-client", answered: false };
  const collection = provider as Record<string, unknown>;
  const get = collection["get"];
  const list = collection["list"];

  if (typeof get === "function") {
    const settled = await Promise.all(
      GO_INTEGRATION_IDS.map((id) => settleCall(() => (get as (id: string) => unknown).call(collection, id), ms)),
    );
    let answered = false;
    let timedOut = false;
    for (const result of settled) {
      if (!result.ok) {
        timedOut = timedOut || result.timedOut;
        continue;
      }
      answered = true;
      if (result.value === undefined || result.value === null) continue;
      const key = providerKeyOf(unwrapOne(result.value));
      if (key !== undefined) return { key, answered: true };
    }
    if (answered) return { reason: "no-key", answered: true };
    return { reason: timedOut ? "timeout" : "no-client", answered: false };
  }

  if (typeof list === "function") {
    const settled = await settleCall(() => (list as () => unknown).call(collection), ms);
    if (!settled.ok) return { reason: settled.timedOut ? "timeout" : "no-client", answered: false };
    const entries = asList(settled.value);
    if (entries === undefined) return { reason: "no-client", answered: false };
    for (const entry of entries) {
      const candidate = providerKeyOf(entry);
      if (candidate !== undefined) return { key: candidate, answered: true };
    }
    return { reason: "no-key", answered: true };
  }

  return { reason: "no-client", answered: false };
}

type ExperimentalAttempt =
  | { readonly handled: false }
  | { readonly handled: true; readonly usage: GoUsage | null; readonly reason?: GoNoDataReason };

async function experimentalLimitsAttempt(host: GoHost, ms: number): Promise<ExperimentalAttempt> {
  try {
    const client = safeGet(host, "client");
    const candidates: readonly unknown[] = [
      safeGet(safeGet(client, "experimental"), "usage"),
      safeGet(client, "usage"),
    ];
    for (const usageGroup of candidates) {
      const limits = safeGet(usageGroup, "limits");
      if (typeof limits !== "function") continue;
      const settled = await settleCall(() => (limits as () => unknown).call(usageGroup), ms);
      if (!settled.ok) return { handled: false };
      const data = safeGet(settled.value, "data");
      const go = safeGet(data, "go");
      if (data === null || data === undefined || go === null || go === undefined) {
        return { handled: true, usage: null, reason: "no-go" };
      }
      let normalized: GoUsage | null;
      try {
        normalized = normalizeGoUsage(go) ?? normalizeGoUsage({ usage: go }) ?? null;
      } catch {
        normalized = null;
      }
      return normalized === null
        ? { handled: true, usage: null, reason: "parse" }
        : { handled: true, usage: normalized };
    }
    return { handled: false };
  } catch {
    return { handled: false };
  }
}

function resolveFetchJson(deps: GoDeps | undefined): (url: string, init: RequestInit) => Promise<unknown> {
  if (deps !== undefined) {
    try {
      if (typeof deps.fetchJson === "function") return deps.fetchJson;
    } catch {
    }
  }
  return defaultFetchJson;
}

function httpOf(error: unknown): string {
  const status = error !== null && typeof error === "object" ? (error as { status?: unknown }).status : undefined;
  return typeof status === "number" && Number.isFinite(status) ? String(status) : "n/a";
}

function logPoll(entry: {
  readonly src: GoKeySource;
  readonly key: boolean;
  readonly http: string;
  readonly parse: string;
  readonly reason: string;
}): void {
  if (!goLogEnabled()) return;
  try {
    const directory = join(tmpdir(), GO_LOG_DIR);
    const path = join(directory, GO_LOG_FILE);
    const line = `ts=${new Date().toISOString()} src=${entry.src} key=${entry.key ? "yes" : "no"} http=${entry.http} parse=${entry.parse} reason=${entry.reason}\n`;

    let prior = "";
    try {
      if (existsSync(path)) prior = readFileSync(path, "utf8");
    } catch {
      prior = "";
    }
    const lines = prior.length === 0 ? 0 : prior.split("\n").filter((row) => row.length > 0).length;
    mkdirSync(directory, { recursive: true });
    if (lines >= GO_LOG_MAX_LINES) writeFileSync(path, line);
    else appendFileSync(path, line);
  } catch {
  }
}

export function startGoBridge(
  host: GoHost | undefined,
  deps?: GoDeps | undefined,
  intervalMs: number = GO_POLL_MS,
): GoBridge | undefined {
  const storage = host?.storage;
  if (host === undefined || storage === undefined || typeof storage.memory !== "function") return undefined;

  const opened = openStore(storage);
  if (opened === undefined) return undefined;

  const cadence = Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : GO_POLL_MS;
  const keyFn = resolveKeyFn(deps);
  const asyncKeyFn = resolveAsyncKeyFn(deps);
  const fetchJson = resolveFetchJson(deps);
  const credentialTimeoutMs = resolveCredentialTimeout(deps);

  const readKey = async (): Promise<{ key?: string; src: GoKeySource; reason?: GoNoDataReason }> => {
    if (keyFn !== undefined) {
      try {
        const key = keyFn();
        return typeof key === "string" && key.length > 0
          ? { key, src: "credential" }
          : { src: "none", reason: "no-key" };
      } catch {
        return { src: "none", reason: "no-key" };
      }
    }
    if (asyncKeyFn !== undefined) {
      try {
        const key = await asyncKeyFn();
        return typeof key === "string" && key.length > 0
          ? { key, src: "credential" }
          : { src: "none", reason: "no-key" };
      } catch {
        return { src: "none", reason: "no-key" };
      }
    }

    const client = safeGet(host, "client");
    const directStore = safeGet(client, "credential");
    const wrappedStore = safeGet(safeGet(client, "api"), "credential");
    const providerSource = safeGet(safeGet(safeGet(host, "data"), "location"), "provider");

    let answered = false;
    let timedOut = false;
    let connected = false;

    const direct = await credentialAttempt(directStore, credentialTimeoutMs);
    if (direct.key !== undefined) return { key: direct.key, src: "credential" };
    answered = answered || direct.answered;
    connected = connected || direct.reason === "no-go-key";
    timedOut = timedOut || direct.reason === "timeout";

    const wrapped = await credentialAttempt(wrappedStore, credentialTimeoutMs);
    if (wrapped.key !== undefined) return { key: wrapped.key, src: "credential" };
    answered = answered || wrapped.answered;
    connected = connected || wrapped.reason === "no-go-key";
    timedOut = timedOut || wrapped.reason === "timeout";

    const provider = await providerAttempt(providerSource, credentialTimeoutMs);
    if (provider.key !== undefined) return { key: provider.key, src: "provider" };
    answered = answered || provider.answered;
    timedOut = timedOut || provider.reason === "timeout";

    if (answered) return { src: "none", reason: connected ? "no-go-key" : "no-key" };
    return { src: "none", reason: timedOut ? "timeout" : "no-client" };
  };

  let timer: ReturnType<typeof setInterval> | undefined;
  let generation = 0;
  let nextSeq = 0;
  let latestSeq = 0;
  let disposed = false;
  let switchScheduled = false;
  let unsubscribe: (() => void) | undefined;

  const stopTimer = (): void => {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  };

  const poll = async (): Promise<void> => {
    if (disposed) return;
    const myGeneration = generation;
    const mySeq = ++nextSeq;
    latestSeq = mySeq;
    const stillCurrent = () => myGeneration === generation && mySeq === latestSeq && !disposed;

    const experimental = await experimentalLimitsAttempt(host, credentialTimeoutMs);
    if (experimental.handled) {
      if (stillCurrent() && !writeValue(opened, experimental.usage, experimental.reason ?? "parse")) stopTimer();
      logPoll({
        src: "experimental",
        key: false,
        http: "ok",
        parse: experimental.usage === null ? "no" : "ok",
        reason: experimental.usage === null ? (experimental.reason ?? "parse") : "none",
      });
      return;
    }

    let key: string | undefined;
    let keySrc: GoKeySource = "none";
    let keyReason: GoNoDataReason = "no-key";
    try {
      const resolved = await readKey();
      key = resolved.key;
      keySrc = resolved.src;
      if (resolved.reason !== undefined) keyReason = resolved.reason;
    } catch {
      key = undefined;
    }
    if (typeof key !== "string" || key.length === 0) {
      if (stillCurrent() && !writeValue(opened, null, keyReason)) stopTimer();
      logPoll({ src: keySrc, key: false, http: "n/a", parse: "n/a", reason: keyReason });
      return;
    }

    let raw: unknown;
    try {
      raw = await fetchJson(GO_USAGE_URL, {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(GO_TIMEOUT_MS),
      });
    } catch (error) {
      if (stillCurrent() && !writeValue(opened, null, "http")) stopTimer();
      logPoll({ src: keySrc, key: true, http: httpOf(error), parse: "n/a", reason: "http" });
      return;
    }

    let normalized: GoUsage | null;
    try {
      normalized = normalizeGoUsage(raw) ?? null;
    } catch {
      normalized = null;
    }
    if (stillCurrent() && !writeValue(opened, normalized, "parse")) stopTimer();
    logPoll({
      src: keySrc,
      key: true,
      http: "ok",
      parse: normalized === null ? "no" : "ok",
      reason: normalized === null ? "parse" : "none",
    });
  };

  const scheduleSwitchPoll = (): void => {
    if (switchScheduled || disposed) return;
    switchScheduled = true;
    queueMicrotask(() => {
      switchScheduled = false;
      if (!disposed) void poll();
    });
  };

  const data = safeGet(host, "data");
  const on = safeGet(data, "on");
  if (typeof on === "function") {
    try {
      const stop = (on as (type: string, handler: (event: unknown) => void) => unknown).call(
        data,
        "credential.switched",
        (event: unknown) => {
          const switchedID = safeGet(safeGet(event, "data"), "integrationID");
          if (typeof switchedID !== "string" || !GO_INTEGRATION_IDS.includes(switchedID)) return;
          generation += 1;
          scheduleSwitchPoll();
        },
      );
      if (typeof stop === "function") unsubscribe = stop as () => void;
    } catch {}
  }

  timer = setInterval(() => {
    void poll();
  }, cadence);
  void poll();

  return {
    get usage() {
      return readUsage(opened.store);
    },
    get reason() {
      return readReason(opened.store);
    },
    dispose() {
      if (unsubscribe !== undefined) {
        try {
          unsubscribe();
        } catch {}
        unsubscribe = undefined;
      }
      disposed = true;
      generation += 1;
      stopTimer();
    },
  };
}
