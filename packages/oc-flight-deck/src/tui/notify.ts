
import type { NotificationsConfig } from "./config.js";

export type NotifyKind = "config" | "copy" | "caution";

export function shouldNotify(config: NotificationsConfig, kind: NotifyKind): boolean {
  return config.enabled && config[kind];
}
