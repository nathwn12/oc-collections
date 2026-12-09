// A durable high-water ledger for the lifetime family cost.
//
// The host's family roll-up is exact while the host holds it, but pruning old
// messages or restarting can make it shrink. The lifetime row is a high-water
// mark: it never goes backwards. A single small JSON file under the user's data
// directory remembers the highest figure seen for each family root. Every fs
// failure is swallowed — a broken or unwritable ledger must never break the
// rail — and no entry is ever deleted or expired.
//
// The in-process high-water map is bounded (256 roots by default). When it
// fills, a least-recently-used sweep drops quiet roots; the root being drawn
// is protected so the row on screen never steps backwards. A dropped root
// still reads its high-water from the full in-memory cache.
//
// Persistence is coalesced, off the render path: the ledger loads from disk
// once, serves every read from memory, and writes the whole map at most once
// per flush interval (1 s by default), plus a final flush on dispose. The
// honest crash bound is losing at most one interval of high-water increments
// to a hard crash; these are cumulative display stats, and the next session
// re-raises the mark from the host's own roll-up. No consumer needs stricter
// durability: the only caller is the sidebar's lifetime row.

import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface LifetimeTotals {
  /** Highest figure known for `id`, or `undefined` when none has been seen. */
  readonly read: (id: string) => number | undefined;
  /** Raise `id` to `value` when it is higher than everything already known. */
  readonly record: (id: string, value: number) => void;
  /** Persist pending raises now, when any are pending. */
  readonly flush: () => void;
  /** Flush pending raises and stop the coalesce timer. Idempotent. */
  readonly dispose: () => void;
}

/**
 * The filesystem operations, injectable so a test can count them. The
 * defaults are the real file operations; no behaviour depends on the seam
 * being supplied.
 */
export interface LifetimeTotalsIO {
  readonly stat: (path: string) => { readonly mtimeMs: number; readonly size: number } | undefined;
  readonly read: (path: string) => string;
  /** Whole-map persistence; defaults to the atomic tmp-plus-rename write. */
  readonly write?: (path: string, contents: string) => void;
}

export interface LifetimeTotalsOptions {
  /**
   * Ledger path. Defaults to
   * `~/.local/share/opencode/flight-deck/totals.json`; tests pass a temp dir.
   */
  readonly path?: string;
  /** Read-side filesystem operations; defaults to the real ones. */
  readonly io?: LifetimeTotalsIO;
  /**
   * Hard cap on in-memory high-water roots (default 256). The drawn root is
   * always protected; evicted roots fall back to the in-memory cache, so the
   * answer is unchanged. Clamped to at least one.
   */
  readonly maxRoots?: number;
  /** Observability hook, called once per evicted root; must not throw. */
  readonly onEvict?: (id: string) => void;
  /**
   * Trailing-edge coalesce interval in milliseconds (default 1000). A burst
   * of raises inside one interval becomes a single whole-map write when the
   * interval elapses, or immediately on `flush`/`dispose`. A hard crash
   * loses at most one interval of increments.
   */
  readonly flushIntervalMs?: number;
}

/** The shipped ledger path, under the user's data directory. */
export function defaultLifetimeTotalsPath(): string {
  return join(homedir(), ".local", "share", "opencode", "flight-deck", "totals.json");
}

/**
 * Open the ledger. An absent or unreadable file is an empty ledger, never an
 * error. The in-process map is a second high-water: a host that drops messages
 * mid-session cannot shrink `read()` either. The bounded `maxRoots` map
 * tracks recency; the full cache retains every mark, so eviction costs
 * nothing in-process and durability rides the coalesced flush.
 */
export function createLifetimeTotals(options: LifetimeTotalsOptions = {}): LifetimeTotals {
  const path = options.path ?? defaultLifetimeTotalsPath();
  const held = new Map<string, number>();
  const io = options.io ?? {
    stat: (file: string) => {
      try {
        const info = statSync(file, { throwIfNoEntry: false });
        return info === undefined ? undefined : { mtimeMs: info.mtimeMs, size: info.size };
      } catch {
        return undefined;
      }
    },
    read: (file: string) => readFileSync(file, "utf8"),
  };
  const maxRoots = Math.max(1, options.maxRoots ?? 256);
  const onEvict = options.onEvict;
  const flushIntervalMs =
    options.flushIntervalMs === undefined ? 1_000 : Math.max(0, options.flushIntervalMs);

  // The ledger loads from disk once, on first use. Every read after that
  // serves the in-memory cache: no stat and no file read on the render path.
  // Another process raising the file is picked up only when this instance
  // next flushes, where the disk map is merged by maximum before writing, so
  // a flush never lowers or drops an entry it has not seen. A corrupt or
  // absent file is an empty ledger, never a throw.
  const stored = new Map<string, number>();
  let loaded = false;
  const parseStored = (): Map<string, number> => {
    const values = new Map<string, number>();
    try {
      const parsed: unknown = JSON.parse(io.read(path));
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        for (const [id, value] of Object.entries(parsed)) {
          if (typeof value === "number" && Number.isFinite(value) && value > 0) values.set(id, value);
        }
      }
    } catch {
      // Unreadable or corrupt: an empty map, never a throw.
    }
    return values;
  };
  const load = (): void => {
    if (loaded) return;
    loaded = true;
    try {
      if (io.stat(path) === undefined) return;
    } catch {
      return;
    }
    for (const [id, value] of parseStored()) stored.set(id, value);
  };
  const mergeFromDisk = (): void => {
    try {
      if (io.stat(path) === undefined) return;
    } catch {
      return;
    }
    for (const [id, value] of parseStored()) {
      if (value > (stored.get(id) ?? 0)) stored.set(id, value);
    }
  };

  const writeAll = (contents: string): void => {
    if (io.write !== undefined) {
      io.write(path, contents);
      return;
    }
    mkdirSync(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, contents);
    renameSync(temporary, path);
  };

  // Trailing-edge coalesce: the first raise after a flush arms one timer;
  // further raises inside the interval only update memory. At most one
  // whole-map write per interval, plus one on flush/dispose. The timer is
  // unref'd so a pending flush never keeps a host process alive.
  let dirty = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function schedule(): void {
    if (disposed || timer !== undefined || !Number.isFinite(flushIntervalMs)) return;
    timer = setTimeout(flush, flushIntervalMs);
    (timer as { unref?: () => void }).unref?.();
  }
  function flush(): void {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (!dirty) return;
    try {
      mergeFromDisk();
      writeAll(JSON.stringify(Object.fromEntries(stored)));
    } catch {
      // Persistence is best-effort: the in-process high-water still holds.
      // Keep the pending raises so the next raise or flush retries them;
      // never retry on a timer against a permanently unwritable target.
      return;
    }
    dirty = false;
  }

  // Refresh a root's recency without changing its value. Map iteration order
  // is the LRU order: delete + set moves the entry to the newest end.
  const touch = (id: string): void => {
    const value = held.get(id);
    if (value === undefined) return;
    held.delete(id);
    held.set(id, value);
  };

  // A hard cap by least-recently-used. The root being drawn is protected: its
  // mark is on screen, so dropping it would step the row backwards. Every
  // other root may go at no cost — its mark stays in the full cache, so a
  // revisit reads the same high-water from memory.
  const capToRecent = (drawn: string): void => {
    if (held.size <= maxRoots) return;
    for (const id of held.keys()) {
      if (held.size <= maxRoots) break;
      if (id === drawn) continue;
      held.delete(id);
      try {
        onEvict?.(id);
      } catch {
        // An observability hook must never break the rail.
      }
    }
  };

  return {
    read(id) {
      load();
      const memory = held.get(id);
      const disk = stored.get(id);
      // Every access refreshes recency, including a read, so a root currently
      // on screen is the newest entry when the cap runs.
      touch(id);
      capToRecent(id);
      if (disk === undefined && memory === undefined) return undefined;
      return Math.max(disk ?? 0, memory ?? 0);
    },
    record(id, value) {
      // A non-finite or non-positive figure is not a spend and cannot raise a
      // high-water mark.
      if (!Number.isFinite(value) || value <= 0) return;
      load();
      const previous = Math.max(held.get(id) ?? 0, stored.get(id) ?? 0);
      touch(id);
      if (value > previous) {
        held.set(id, value);
        // Memory is updated now, so the row on screen is exact; disk catches
        // up on the coalesced flush. The full cache retains the mark, which
        // is what makes the cap lossless without a write per raise.
        stored.set(id, value);
        dirty = true;
        schedule();
      }
      capToRecent(id);
    },
    flush,
    dispose() {
      disposed = true;
      flush();
    },
  };
}
