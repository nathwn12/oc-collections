
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface LifetimeTotals {
  readonly read: (id: string) => number | undefined;
  readonly record: (id: string, value: number) => void;
  readonly flush: () => void;
  readonly dispose: () => void;
}

export interface LifetimeTotalsIO {
  readonly stat: (path: string) => { readonly mtimeMs: number; readonly size: number } | undefined;
  readonly read: (path: string) => string;
  readonly write?: (path: string, contents: string) => void;
}

export interface LifetimeTotalsOptions {
  readonly path?: string;
  readonly io?: LifetimeTotalsIO;
  readonly maxRoots?: number;
  readonly onEvict?: (id: string) => void;
  readonly flushIntervalMs?: number;
}

export function defaultLifetimeTotalsPath(): string {
  return join(homedir(), ".local", "share", "opencode", "flight-deck", "totals.json");
}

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
      if (!disposed) {
        timer = setTimeout(flush, Math.max(flushIntervalMs, 1000));
        (timer as { unref?: () => void }).unref?.();
      }
      return;
    }
    dirty = false;
  }

  const touch = (id: string): void => {
    const value = held.get(id);
    if (value === undefined) return;
    held.delete(id);
    held.set(id, value);
  };

  const capToRecent = (drawn: string): void => {
    if (held.size <= maxRoots) return;
    for (const id of held.keys()) {
      if (held.size <= maxRoots) break;
      if (id === drawn) continue;
      held.delete(id);
      try {
        onEvict?.(id);
      } catch {
      }
    }
  };

  return {
    read(id) {
      load();
      const memory = held.get(id);
      const disk = stored.get(id);
      touch(id);
      capToRecent(id);
      if (disk === undefined && memory === undefined) return undefined;
      return Math.max(disk ?? 0, memory ?? 0);
    },
    record(id, value) {
      if (!Number.isFinite(value) || value <= 0) return;
      load();
      const previous = Math.max(held.get(id) ?? 0, stored.get(id) ?? 0);
      touch(id);
      if (value > previous) {
        held.set(id, value);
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
