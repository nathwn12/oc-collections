
import { createHostClipboard } from "./host-clipboard.js";

interface RendererOsc52Boundary {
  readonly capabilities?: {
    readonly remote?: boolean;
    readonly osc52_support?: "supported" | "unsupported" | "unknown";
  } | null;
  copyToClipboardOSC52(text: string, ...args: never[]): boolean;
}

export interface CopyResult {
  readonly verified: boolean;
  readonly outcome:
    | "written"
    | "osc52-confirmed"
    | "unsupported"
    | "cancelled"
    | "timed-out"
    | "failed"
    | "osc52-dispatched"
    | "no-backend";
}

interface HostClipboardLike {
  writeText(text: string): Promise<{ readonly status: string }>;
  read?(options: {
    readonly preferredTypes: readonly [string, ...string[]];
    readonly selection?: "clipboard" | "primary";
  }): Promise<{ readonly status: string; readonly representation?: { readonly bytes: Uint8Array } }>;
}

type HostClipboardFactory = () => HostClipboardLike | undefined;

function dispatchOsc52(renderer: unknown, text: string): boolean {
  if (renderer === undefined || renderer === null) return false;
  try {
    const boundary = renderer as Partial<RendererOsc52Boundary>;
    if (boundary.capabilities?.osc52_support === "unsupported") return false;
    if (typeof boundary.copyToClipboardOSC52 !== "function") return false;
    return boundary.copyToClipboardOSC52.call(renderer, text) === true;
  } catch {
    return false;
  }
}

const READ_BACK_ATTEMPTS = 5;
const READ_BACK_INTERVAL_MS = 60;

function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function readBackMatches(host: HostClipboardLike | undefined, text: string): Promise<boolean> {
  const read = host?.read;
  if (host === undefined || read === undefined) return false;
  for (let attempt = 0; attempt < READ_BACK_ATTEMPTS; attempt += 1) {
    if (attempt > 0) await delay(READ_BACK_INTERVAL_MS);
    let current: { readonly status: string; readonly representation?: { readonly bytes: Uint8Array } };
    try {
      current = await read.call(host, { preferredTypes: ["text/plain"], selection: "clipboard" });
    } catch {
      return false;
    }
    if (current.status !== "read") continue;
    const bytes = current.representation?.bytes;
    if (bytes === undefined) continue;
    let decoded: string;
    try {
      decoded = new TextDecoder().decode(bytes);
    } catch {
      return false;
    }
    if (decoded === text) return true;
  }
  return false;
}

export async function copyToClipboard(
  renderer: unknown,
  text: string,
  createHost: HostClipboardFactory = createHostClipboard,
): Promise<CopyResult> {
  let hostReached = true;
  let hostStatus: string = "failed";
  let host: HostClipboardLike | undefined;
  try {
    host = createHost();
  } catch {
    host = undefined;
  }
  if (host === undefined) {
    hostReached = false;
  } else {
    try {
      const result = await host.writeText(text);
      hostStatus = result.status;
    } catch {
      hostStatus = "failed";
    }
  }
  if (hostStatus === "written") return { verified: true, outcome: "written" };

  if (dispatchOsc52(renderer, text)) {
    if (await readBackMatches(host, text)) return { verified: true, outcome: "osc52-confirmed" };
    return { verified: false, outcome: "osc52-dispatched" };
  }

  if (!hostReached) return { verified: false, outcome: "no-backend" };
  const outcome =
    hostStatus === "unsupported" ||
    hostStatus === "cancelled" ||
    hostStatus === "timed-out" ||
    hostStatus === "failed"
      ? hostStatus
      : "failed";
  return { verified: false, outcome };
}

export function copyFeedback(
  result: CopyResult,
  id: string,
): {
  readonly ok: boolean;
  readonly variant: "success" | "warning" | "error";
  readonly message: string;
} {
  if (result.verified) {
    return { ok: true, variant: "success", message: `Copied the full session id ${id} to the clipboard.` };
  }
  switch (result.outcome) {
    case "osc52-dispatched":
      return {
        ok: false,
        variant: "warning",
        message: "Sent the session id to the terminal; the terminal does not confirm copies, so paste to verify.",
      };
    case "unsupported":
      return { ok: false, variant: "error", message: "This terminal cannot copy to the clipboard." };
    case "cancelled":
      return { ok: false, variant: "error", message: "The clipboard copy was cancelled." };
    case "timed-out":
      return { ok: false, variant: "error", message: "The clipboard copy timed out." };
    case "failed":
      return { ok: false, variant: "error", message: "Could not copy the session id to the clipboard." };
    case "no-backend":
    default:
      return { ok: false, variant: "error", message: "No clipboard is available to copy the session id." };
  }
}
