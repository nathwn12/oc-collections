
interface GuardAirworthiness {
  readonly available: boolean;
  readonly findings: number;
}

interface GuardWarden {
  readonly available: boolean;
  readonly breaches: number;
  readonly orphans: number;
}

interface GuardFlightPlan {
  readonly available: boolean;
}

interface GuardStatus {
  readonly airworthiness?: GuardAirworthiness;
  readonly warden?: GuardWarden;
  readonly flightPlan?: GuardFlightPlan;
}

interface GuardStoreState {
  value: GuardStatus | null;
}

interface GuardStore {
  readonly value?: unknown;
}

type GuardUpdate = (mutation: (draft: GuardStoreState) => void) => void;

export interface GuardHost {
  readonly storage?: {
    memory(key: string, options: { readonly initial: GuardStoreState }): unknown;
  };
  readonly client?: unknown;
}

export interface GuardDeps {
  readonly status: (input: { readonly sessionID: string }) => Promise<unknown>;
  readonly timeoutMs?: number;
}

interface GuardBridge {
  readonly status: GuardStatus | undefined;
  follow(sessionID: string | undefined): void;
  dispose(): void;
}

export const GUARD_KEY = "flight-deck.guard";

export const GUARD_POLL_MS = 10_000;

export const GUARD_TIMEOUT_MS = 5_000;

export const GUARD_CONTRACT = {
  id: "harness-guard",
  methods: {
    status: {
      input: { type: "object", properties: { sessionID: { type: "string" } }, required: ["sessionID"] },
      output: { type: "object" },
    },
  },
  events: {},
} as const;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asCount(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.floor(value);
  if (Array.isArray(value)) return value.length;
  return undefined;
}

function countOrZero(...candidates: readonly unknown[]): number {
  for (const candidate of candidates) {
    const count = asCount(candidate);
    if (count !== undefined) return count;
  }
  return 0;
}

function normalizeAirworthiness(value: unknown): GuardAirworthiness | undefined {
  const section = asRecord(value);
  if (section === undefined) return undefined;
  if (section.available !== true && section.available !== false) return undefined;
  return {
    available: section.available === true,
    findings: countOrZero(section.findings, section.counts),
  };
}

function normalizeWarden(value: unknown): GuardWarden | undefined {
  const section = asRecord(value);
  if (section === undefined) return undefined;
  if (section.available !== true && section.available !== false) return undefined;
  return {
    available: section.available === true,
    breaches: countOrZero(section.breaches),
    orphans: countOrZero(section.orphans),
  };
}

function normalizeFlightPlan(value: unknown): GuardFlightPlan | undefined {
  const section = asRecord(value);
  if (section === undefined) return undefined;
  if (section.available !== true && section.available !== false) return undefined;
  return { available: section.available === true };
}

export function normalizeGuardStatus(value: unknown): GuardStatus | undefined {
  try {
    const top = asRecord(value);
    if (top === undefined) return undefined;
    const airworthiness = normalizeAirworthiness(top.airworthiness);
    const warden = normalizeWarden(top.warden);
    const flightPlan = normalizeFlightPlan(top.flightPlan);
    if (airworthiness === undefined && warden === undefined && flightPlan === undefined) return undefined;
    const status: { -readonly [K in keyof GuardStatus]: GuardStatus[K] } = {};
    if (airworthiness !== undefined) status.airworthiness = airworthiness;
    if (warden !== undefined) status.warden = warden;
    if (flightPlan !== undefined) status.flightPlan = flightPlan;
    return status;
  } catch {
    return undefined;
  }
}

function openStore(storage: NonNullable<GuardHost["storage"]>): { store: GuardStore; update: GuardUpdate } | undefined {
  let opened: unknown;
  try {
    opened = storage.memory(GUARD_KEY, { initial: { value: null } });
  } catch {
    return undefined;
  }

  if (!Array.isArray(opened) || opened.length < 2) return undefined;
  const [store, update] = opened as [unknown, unknown];
  if (store === null || typeof store !== "object") return undefined;
  if (typeof update !== "function") return undefined;

  return { store: store as GuardStore, update: update as GuardUpdate };
}

function readStatus(store: GuardStore | undefined): GuardStatus | undefined {
  try {
    const value = store?.value;
    if (value === null || value === undefined) return undefined;
    return normalizeGuardStatus(value);
  } catch {
    return undefined;
  }
}

function resolveStatusFn(host: GuardHost, deps: GuardDeps | undefined): GuardDeps["status"] | undefined {
  if (deps !== undefined) {
    try {
      if (typeof deps.status === "function") return deps.status;
    } catch {
      return undefined;
    }
    return undefined;
  }
  try {
    const client = asRecord(host.client);
    const rpc = client?.rpc;
    if (typeof rpc !== "function") return undefined;
    const factory = rpc as (definition: typeof GUARD_CONTRACT) => { readonly status?: unknown };
    const remote = factory(GUARD_CONTRACT) as { readonly status?: unknown };
    const status = (remote as Record<string, unknown>).status;
    if (typeof status !== "function") return undefined;
    return (input) => (status as (arg: { readonly sessionID: string }) => Promise<unknown>)(input);
  } catch {
    return undefined;
  }
}

function writeValue(opened: { store: GuardStore; update: GuardUpdate }, value: GuardStatus | null): boolean {
  try {
    opened.update((draft) => {
      draft.value = value;
    });
    return true;
  } catch {
    return false;
  }
}

export function startGuardBridge(
  host: GuardHost | undefined,
  deps?: GuardDeps | undefined,
  intervalMs: number = GUARD_POLL_MS,
): GuardBridge | undefined {
  const storage = host?.storage;
  if (host === undefined || storage === undefined || typeof storage.memory !== "function") return undefined;

  const opened = openStore(storage);
  if (opened === undefined) return undefined;

  const cadence = Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : GUARD_POLL_MS;
  let currentSessionID: string | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let generation = 0;
  let nextSeq = 0;
  let latestSeq = 0;
  let disposed = false;
  let pendingPolls = 0;

  const stopTimer = () => {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  };

  const requestedTimeout = deps?.timeoutMs;
  const pollTimeoutMs =
    typeof requestedTimeout === "number" && Number.isFinite(requestedTimeout) && requestedTimeout > 0
      ? requestedTimeout
      : GUARD_TIMEOUT_MS;

  const poll = async (sessionID: string | undefined, force = false): Promise<void> => {
    if (disposed) return;
    if (sessionID === undefined || sessionID.length === 0) return;
    if (!force && pendingPolls > 0) return;
    pendingPolls += 1;
    try {
    const myGeneration = generation;
    const mySeq = ++nextSeq;
    latestSeq = mySeq;
    const stillCurrent = () => myGeneration === generation && mySeq === latestSeq && !disposed;
    let raw: unknown;
    try {
      const statusFn = resolveStatusFn(host, deps);
      if (statusFn === undefined) {
        if (!stillCurrent()) return;
        if (currentSessionID !== sessionID) return;
        if (!writeValue(opened, null)) stopTimer();
        return;
      }
      let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = new Promise<never>((_resolve, reject) => {
        timeoutTimer = setTimeout(() => reject(new Error("guard status poll timed out")), pollTimeoutMs);
      });
      try {
        raw = await Promise.race([statusFn({ sessionID }), timedOut]);
      } finally {
        clearTimeout(timeoutTimer);
      }
    } catch {
      if (!stillCurrent()) return;
      if (currentSessionID !== sessionID) return;
      if (!writeValue(opened, null)) stopTimer();
      return;
    }
    if (!stillCurrent()) return;
    if (currentSessionID !== sessionID) return;
    let normalized: GuardStatus | null;
    try {
      normalized = normalizeGuardStatus(raw) ?? null;
    } catch {
      normalized = null;
    }
    if (!writeValue(opened, normalized)) stopTimer();
    } finally {
      pendingPolls -= 1;
    }
  };

  timer = setInterval(() => {
    const sessionID = currentSessionID;
    if (sessionID === undefined) return;
    void poll(sessionID);
  }, cadence);

  return {
    get status() {
      return readStatus(opened.store);
    },
    follow(sessionID: string | undefined) {
      try {
        if (disposed) return;
        const next = typeof sessionID === "string" && sessionID.length > 0 ? sessionID : undefined;
        if (next === currentSessionID) return;
        generation += 1;
        currentSessionID = next;
        if (next === undefined) {
          if (!writeValue(opened, null)) stopTimer();
          return;
        }
        if (!writeValue(opened, null)) {
          stopTimer();
          return;
        }
        void poll(next, true);
      } catch {
      }
    },
    dispose() {
      disposed = true;
      generation += 1;
      stopTimer();
    },
  };
}
