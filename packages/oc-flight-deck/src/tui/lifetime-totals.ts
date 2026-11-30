// A durable high-water ledger for the lifetime family cost.
//
// The host's family roll-up is exact while the host holds it, but pruning old
// messages or restarting can make it shrink. The lifetime row is a high-water
// mark: it never goes backwards. A single small JSON file under the user's data
// directory remembers the highest figure seen for each family root. Every fs
// failure is swallowed — a broken or unwritable ledger must never break the
// rail — and no entry is ever deleted or expired.

import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface LifetimeTotals {
  /** Highest figure known for `id`, or `undefined` when none has been seen. */
  readonly read: (id: string) => number | undefined;
  /** Raise `id` to `value` when it is higher than everything already known. */
  readonly record: (id: string, value: number) => void;
}

/**
 * The two read-side filesystem operations, injectable so a test can count
 * them. The defaults are the real file operations; no behaviour depends on
 * the seam being supplied.
 */
export interface LifetimeTotalsIO {
  readonly stat: (path: string) => { readonly mtimeMs: number; readonly size: number } | undefined;
  readonly read: (path: string) => string;
}

export interface LifetimeTotalsOptions {
  /**
   * Ledger path. Defaults to
   * `~/.local/share/opencode/flight-deck/totals.json`; tests pass a temp dir.
   */
  readonly path?: string;
  /** Read-side filesystem operations; defaults to the real ones. */
  readonly io?: LifetimeTotalsIO;
}

/** The shipped ledger path, under the user's data directory. */
export function defaultLifetimeTotalsPath(): string {
  return join(homedir(), ".local", "share", "opencode", "flight-deck", "totals.json");
}

/**
 * Open the ledger. `path` is the only option; an absent or unreadable file is
 * an empty ledger, never an error. The in-process map is a second high-water:
 * a host that drops messages mid-session cannot shrink `read()` either.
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

  // This runs inside the sidebar's source memo, so it used to do disk I/O on
  // every message append. One stat per call; the file is parsed only when its
  // identity changes. A stamp change invalidates the cache, so another process
  // raising the file is still visible and we never lower our answer to a stale
  // figure. A corrupt or absent file is an empty ledger, never a throw.
  let cached: {
    readonly mtimeMs: number;
    readonly size: number;
    readonly values: Record<string, number>;
  } | undefined;
  const storedValues = (): Record<string, number> => {
    let stamp: { readonly mtimeMs: number; readonly size: number } | undefined;
    try {
      stamp = io.stat(path);
    } catch {
      return {};
    }
    if (stamp === undefined) return {};
    if (cached !== undefined && cached.mtimeMs === stamp.mtimeMs && cached.size === stamp.size) {
      return cached.values;
    }
    try {
      const parsed: unknown = JSON.parse(io.read(path));
      const values: Record<string, number> = {};
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        for (const [id, value] of Object.entries(parsed)) {
          if (typeof value === "number" && Number.isFinite(value) && value > 0) values[id] = value;
        }
      }
      cached = { mtimeMs: stamp.mtimeMs, size: stamp.size, values };
      return values;
    } catch {
      return {};
    }
  };

  const writeAll = (values: Record<string, number>): void => {
    try {
      mkdirSync(dirname(path), { recursive: true });
      const temporary = `${path}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify(values));
      renameSync(temporary, path);
    } catch {
      // Persistence is best-effort: the in-process high-water still holds.
    }
  };

  return {
    read(id) {
      const stored = storedValues()[id];
      const memory = held.get(id);
      if (stored === undefined && memory === undefined) return undefined;
      return Math.max(stored ?? 0, memory ?? 0);
    },
    record(id, value) {
      // A non-finite or non-positive figure is not a spend and cannot raise a
      // high-water mark.
      if (!Number.isFinite(value) || value <= 0) return;
      // One read per call, not one for the comparison and another for the
      // rewrite; both need the same snapshot of what is on disk.
      const values = storedValues();
      const previous = Math.max(held.get(id) ?? 0, values[id] ?? 0);
      if (value <= previous) return;
      held.set(id, value);
      // Merge into what is on disk: never delete or prune another entry.
      values[id] = value;
      writeAll(values);
    },
  };
}
