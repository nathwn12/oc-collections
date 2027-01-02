
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

export const CONFIG_FILE_CANDIDATES: readonly string[] = ["flight-deck.jsonc", "flight-deck.json"];

export function globalConfigDirectory(): string {
  const xdg = process.env["XDG_CONFIG_HOME"]?.trim();
  return xdg !== undefined && xdg.length > 0 && isAbsolute(xdg)
    ? join(xdg, "opencode")
    : join(homedir(), ".config", "opencode");
}

const MAX_CONFIG_BYTES = 64 * 1024;

export interface FileConfig {
  readonly options: unknown;
  readonly source?: string;
  readonly issue?: string;
}

function findConfigFile(directory: string = globalConfigDirectory()): string | undefined {
  for (const candidate of CONFIG_FILE_CANDIDATES) {
    const path = join(directory, candidate);
    if (existsSync(path)) return path;
  }
  return undefined;
}

export function parseJsonc(text: string): unknown {
  const clean = text.replace(/^\uFEFF/, "");
  const jsonc = (globalThis as { Bun?: { JSONC?: { parse?: (value: string) => unknown } } }).Bun?.JSONC;
  if (typeof jsonc?.parse === "function") return jsonc.parse(clean);
  return JSON.parse(clean);
}

export function loadConfigFile(directory: string = globalConfigDirectory()): FileConfig {
  const source = findConfigFile(directory);
  if (source === undefined) return { options: undefined };

  try {
    const stats = statSync(source);
    if (!stats.isFile()) {
      return { options: undefined, source, issue: `${source} is not a regular file; using defaults` };
    }
    if (stats.size > MAX_CONFIG_BYTES) {
      const limit = Math.floor(MAX_CONFIG_BYTES / 1024);
      return { options: undefined, source, issue: `${source} is larger than ${limit} KiB; using defaults` };
    }

    const text = readFileSync(source, "utf8");
    if (text.trim().length === 0) {
      return { options: undefined, source, issue: `${source} is empty; using defaults` };
    }
    const parsed: unknown = parseJsonc(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { options: undefined, source, issue: `${source} must contain a JSON object; using defaults` };
    }
    return { options: parsed, source };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { options: undefined, source, issue: `${source} could not be parsed (${message}); using defaults` };
  }
}
