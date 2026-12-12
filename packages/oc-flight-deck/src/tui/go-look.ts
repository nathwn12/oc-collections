
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { mergeOptions, resolveConfig } from "./config.js";
import { CONFIG_FILE_CANDIDATES, globalConfigDirectory, loadConfigFile } from "./file-config.js";

export interface GoLookReader {
  readonly current: () => unknown;
  readonly reads: () => number;
}

function findCandidate(directory: string): string | undefined {
  for (const candidate of CONFIG_FILE_CANDIDATES) {
    const path = join(directory, candidate);
    if (existsSync(path)) return path;
  }
  return undefined;
}

function snapshotOf(path: string): { mtimeMs: number; size: number } | undefined {
  try {
    const stats = statSync(path);
    if (!stats.isFile()) return undefined;
    return { mtimeMs: stats.mtimeMs, size: stats.size };
  } catch {
    return undefined;
  }
}

function layoutOf(go: unknown): unknown {
  return go === true ? undefined : typeof go === "object" && go !== null ? go : undefined;
}

export function createGoLookReader(input: {
  readonly directory?: string;
  readonly hostOptions?: unknown;
  readonly initial: unknown;
}): GoLookReader {
  const directory = input.directory ?? globalConfigDirectory();
  const hostOptions = input.hostOptions;
  let look: unknown = input.initial;
  let reads = 0;

  let seenPath: string | undefined = findCandidate(directory);
  let seen: { mtimeMs: number; size: number } | undefined =
    seenPath === undefined ? undefined : snapshotOf(seenPath);

  const current = (): unknown => {
    try {
      const path = findCandidate(directory);
      if (path === undefined) {
        seenPath = undefined;
        seen = undefined;
        return look;
      }
      const snap = snapshotOf(path);
      if (snap === undefined) {
        seenPath = undefined;
        seen = undefined;
        return look;
      }
      if (seenPath === path && seen !== undefined && snap.mtimeMs === seen.mtimeMs && snap.size === seen.size) {
        return look;
      }
      const loaded = loadConfigFile(directory);
      reads += 1;
      seenPath = path;
      seen = snapshotOf(path) ?? snap;
      if (loaded.options === undefined) return look;
      const { config } = resolveConfig(mergeOptions(loaded.options, hostOptions));
      look = layoutOf(config.sidebar.footer.go);
      return look;
    } catch {
      return look;
    }
  };

  return { current, reads: () => reads };
}
