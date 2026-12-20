
interface FrameState {
  frame: number;
}

interface FrameStore {
  readonly frame?: unknown;
}

type FrameUpdate = (mutation: (draft: FrameState) => void) => void;

export interface TickerHost {
  readonly storage?: {
    memory(key: string, options: { readonly initial: FrameState }): unknown;
  };
}

interface Ticker {
  readonly frame: number;
  dispose(): void;
}

export const TICKER_KEY = "flight-deck.frame";

// Busy sessions write the frame store on the ticker interval; the caller
// floors the interval at this value so a fast refresh cannot turn
// into a write flood (10Hz at the 100ms default).
export const TICKER_FLOOR_MS = 250;

const IDLE_REFRESH_MS = 1_000;

function readFrame(store: FrameStore | undefined): number {
  const value = store?.frame;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

function openStore(storage: NonNullable<TickerHost["storage"]>): { store: FrameStore; update: FrameUpdate } | undefined {
  let opened: unknown;
  try {
    opened = storage.memory(TICKER_KEY, { initial: { frame: 0 } });
  } catch {
    return undefined;
  }

  if (!Array.isArray(opened) || opened.length < 2) return undefined;
  const [store, update] = opened as [unknown, unknown];
  if (store === null || typeof store !== "object") return undefined;
  if (typeof update !== "function") return undefined;

  return { store: store as FrameStore, update: update as FrameUpdate };
}

export function startTicker(
  host: TickerHost | undefined,
  intervalMs: number,
  isBusy: () => boolean = () => true,
): Ticker | undefined {
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) return undefined;

  const storage = host?.storage;
  if (storage === undefined || typeof storage.memory !== "function") return undefined;

  const opened = openStore(storage);
  if (opened === undefined) return undefined;

  const idleEvery = Math.max(1, Math.round(IDLE_REFRESH_MS / intervalMs));
  let ticks = 0;

  let timer: ReturnType<typeof setInterval> | undefined = setInterval(() => {
    ticks += 1;

    let busy = true;
    try {
      busy = isBusy();
    } catch {
      busy = true;
    }
    if (!busy && ticks % idleEvery !== 0) return;

    try {
      opened.update((draft) => {
        draft.frame = readFrame(draft) + 1;
      });
    } catch {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    }
  }, intervalMs);

  return {
    get frame() {
      return readFrame(opened.store);
    },
    dispose() {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    },
  };
}
