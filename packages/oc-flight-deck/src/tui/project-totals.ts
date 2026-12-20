
import type { Plugin } from "@opencode/plugin/tui";
import { asCount, asRecord, asText } from "./coerce.js";

export function createProjectTotals(context: Plugin.Context) {
  const PROJECT_CACHE_MS = 5_000;
  let projectCache:
    | { readonly projectID: string | undefined; readonly at: number; readonly value: { cost: number; count: number } }
    | undefined;

  const projectTotals = (sessionID: string) => {
    try {
      const projectID = asText(asRecord(context.data.session.get(sessionID))?.["projectID"]);
      const cached = projectCache;
      if (cached !== undefined && cached.projectID === projectID && Date.now() - cached.at < PROJECT_CACHE_MS) {
        return cached.value;
      }

      const sessions = context.data.session.list() ?? [];
      const scoped =
        projectID === undefined
          ? sessions
          : sessions.filter((entry) => asText(asRecord(entry)?.["projectID"]) === projectID);

      let cost = 0;
      for (const entry of scoped) cost += asCount(asRecord(entry)?.["cost"]) ?? 0;
      const value = { cost, count: scoped.length };
      projectCache = { projectID, at: Date.now(), value };
      return value;
    } catch {
      return undefined;
    }
  };

  return { projectTotals };
}