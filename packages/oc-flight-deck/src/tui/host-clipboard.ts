
import { createHostClipboard as createCoreHostClipboard } from "@opentui/core";

export interface HostClipboardLike {
  writeText(text: string): Promise<{ readonly status: string }>;
  read?(options: {
    readonly preferredTypes: readonly [string, ...string[]];
    readonly selection?: "clipboard" | "primary";
  }): Promise<{ readonly status: string; readonly representation?: { readonly bytes: Uint8Array } }>;
}

let cached: HostClipboardLike | undefined;
let attempted = false;

export function createHostClipboard(): HostClipboardLike | undefined {
  if (attempted) return cached;
  attempted = true;
  try {
    cached = createCoreHostClipboard();
  } catch {
    cached = undefined;
  }
  return cached;
}
