import { Plugin } from "@opencode/plugin/tui";
import { createMemo } from "solid-js";
import {
  cautionDetail,
  cautionMark,
  detectCautions,
  worstCaution,
  type Caution,
  type CautionMark,
} from "./caution.js";
import { copyFeedback, copyToClipboard } from "./clipboard.js";
import { cautionThresholds, mergeOptions, resolveConfig } from "./config.js";
import { shouldNotify } from "./notify.js";
import { loadConfigFile } from "./file-config.js";
import { createGoLookReader } from "./go-look.js";
import { footerLine, railLineSpans, railLines, railLineStyle, type RailLine } from "./presentation.js";
import { goPanelLines } from "./go-panel.js";
import { ANIMATED_FIELDS, canonicalField, type StatSource } from "./stats.js";
import { attributeMask, themeColor } from "./style.js";
import { startGuardBridge } from "./guard.js";
import { startGoBridge } from "./go.js";
import { startCodexQuota } from "./codex-quota.js";
import { startTicker, TICKER_FLOOR_MS } from "./ticker.js";
import { asCount, asRecord, type SessionLike } from "./coerce.js";
import { createLifetimeTotals } from "./lifetime-totals.js";
import { createProjectTotals } from "./project-totals.js";
import { createRealtimeTps } from "./realtime-tps.js";
import { createSessionReads, locationOf } from "./session-reads.js";
import { createTpsReader } from "./session-tps.js";

const observe = (..._reads: unknown[]): void => {};


export default Plugin.define({
  id: "oc-flight-deck",
  setup(context) {
    const file = loadConfigFile();
    const { config, issues } = resolveConfig(mergeOptions(file.options, context.options));

    const rows = config.sidebar.enabled
      ? new Set(config.sidebar.rows.map(canonicalField))
      : new Set<string>();
    const wants = (name: string): boolean => rows.has(name);

    if (file.issue !== undefined && file.source !== undefined) {
      console.warn(`[flight-deck] ${file.issue}`);
    }
    const problems = file.issue !== undefined ? [file.issue, ...issues] : issues;
    if (problems.length > 0 && shouldNotify(config.notifications, "config")) {
      const extra = problems.length > 1 ? ` (+${problems.length - 1} more)` : "";
      context.ui.toast.show({
        title: "Flight Deck",
        message: `Ignoring invalid config: ${problems[0]}${extra}`,
        variant: "warning",
      });
    }

    const footer = footerLine(config);
    const releases: Array<() => void> = [];

    const realtime = createRealtimeTps(context);

    const themedLine = (line: RailLine, copyId?: string) => {
      const style = railLineStyle(config.style, line);
      const lineFg = themeColor(style.color, context.theme) as string | undefined;
      const text = (
        <text
          fg={lineFg}
          attributes={attributeMask(style.attributes) ?? 0}
          wrapMode={line.field === "ses" ? "char" : undefined}
        >
          {railLineSpans(line, style).map((span) => (
            <span style={{ fg: themeColor(span.color, context.theme) as string | undefined }}>
              {span.text}
            </span>
          ))}
        </text>
      );
      if (copyId === undefined) return text;
      return (
        <box
          onMouseUp={() => {
            void (async () => {
              try {
                const result = await copyToClipboard(context.renderer, copyId);
                const fb = copyFeedback(result, copyId);
                if (fb.ok) return;
                if (!shouldNotify(config.notifications, "copy")) return;
                context.ui.toast.show({
                  title: "Flight Deck",
                  message: fb.message,
                  variant: fb.variant,
                  duration: 1500,
                });
              } catch {
              }
            })();
          }}
        >
          {text}
        </box>
      );
    };

    const reads = createSessionReads(context);
    const {
      messagesOf,
      treeTotals,
      sessionCost,
      contextUsage,
      sessionElapsed,
      statusOf,
      recentParts,
      shellsOf,
      lastActivity,
      permsOf,
      openTurnOf,
      pausedOf,
      busy,
    } = reads;

    const { projectTotals } = createProjectTotals(context);

    const lifetimeTotals = createLifetimeTotals({ path: config.lifetimeTotalsPath });

    const cautionThreshold = cautionThresholds(config.caution);

    const cautionsOf = (sessionID: string, now: number): Caution[] =>
      detectCautions({
        parts: recentParts(sessionID),
        shells: shellsOf(sessionID),
        now,
        sessionRunning: statusOf(sessionID) === "running",
        openTurn: openTurnOf(sessionID),
        lastMessageAt: lastActivity(sessionID),
        thresholds: cautionThreshold,
      });

    const { sessionTps, settledSpansOf } = createTpsReader(
      context,
      {
        elapsedMsOf: (id, now) => sessionElapsed(id, now),
      },
      config.sidebar.tps.scope,
      realtime,
      config.sidebar.tps.display !== "rt",
    );

    const sparkValues = (sessionID: string): readonly number[] => {
      const sizes: number[] = [];
      for (const entry of messagesOf(sessionID)) {
        const message = asRecord(entry);
        if (message?.type !== "assistant") continue;
        const output = asCount(asRecord(message.tokens)?.output);
        if (output === undefined) continue;
        sizes.push(output);
      }
      return sizes.slice(-config.layout.sparkWidth);
    };

    const goOption = config.sidebar.footer.go;
    const goPanelEnabled = goOption === true || (typeof goOption === "object" && goOption !== null);
    const dexEnabled = wants("dex");
    const animated =
      config.sidebar.enabled &&
      (goPanelEnabled || dexEnabled ||
        config.sidebar.rows.some((name) => ANIMATED_FIELDS.some((field) => field === name)));
    let spinnerNeeded = false;
    const ticker = startTicker(context, animated && config.refresh > 0 ? Math.max(config.refresh, TICKER_FLOOR_MS) : 0, () => spinnerNeeded);

    const wantGuard = config.sidebar.enabled && config.sidebar.rows.includes("guard");
    const bridge = wantGuard ? startGuardBridge(context) : undefined;

    const wantGo =
      config.sidebar.enabled && (config.sidebar.rows.includes("go") || goPanelEnabled);
    const goBridge = wantGo ? startGoBridge(context) : undefined;
    const dexBridge = dexEnabled ? startCodexQuota(context) : undefined;

    const goPanelLayout = goOption === true ? undefined : (typeof goOption === "object" && goOption !== null ? goOption : undefined);
    const goLook = createGoLookReader({ hostOptions: context.options, initial: goPanelLayout });

    const announce = (sessionID: string): CautionMark | undefined => {
      if (!config.caution.enabled) return undefined;
      const top = worstCaution(cautionsOf(sessionID, Date.now()));
      return top === undefined ? undefined : cautionMark(top, config.glyphs);
    };

    const branchOf = (location: ReturnType<typeof locationOf>): string | undefined => {
      try {
        return context.data.location.vcs.info(location)?.branch?.current;
      } catch {
        return undefined;
      }
    };

    const snapshot = (sessionID: string): StatSource => {
      const location = locationOf(context);
      const session = context.data.session.get(sessionID) as SessionLike | undefined;
      const isBusy = busy(sessionID);
      const paused = wants("status") ? pausedOf(sessionID) : false;
      spinnerNeeded = wants("status") && isBusy === true && !paused;

      const turns = wants("turns")
        ? messagesOf(sessionID).filter((entry) => asRecord(entry)?.["type"] === "user").length
        : undefined;

      const wantsUsage =
        wants("spend") || wants("lifetime") || wants("tokens") || wants("cache") || wants("reasoning");
      const ownCost = wantsUsage ? sessionCost(sessionID, session as SessionLike | undefined) : undefined;
      const tree = wantsUsage ? treeTotals(sessionID) : undefined;

      let lifetime: { cost: number; count: number; kind: string } | undefined;
      if (wantsUsage) {
        let root = sessionID;
        try {
          root = context.data.session.root(sessionID) ?? sessionID;
        } catch {
          root = sessionID;
        }
        const stored = lifetimeTotals.read(root);
        const live = tree?.cost;
        if (live !== undefined && (stored === undefined || live > stored)) {
          lifetimeTotals.record(root, live);
        }
        const high = Math.max(live ?? 0, stored ?? 0);
        if (live !== undefined || stored !== undefined) {
          lifetime = { cost: high, count: tree?.count ?? 0, kind: tree?.kind ?? "bounded" };
        }
      }

      return {
        ...session,
        cost: ownCost?.cost,
        costKind: ownCost?.kind,
        tokens: tree?.tokens ?? session?.tokens,
        caution: wants("caution") ? announce(sessionID) : undefined,
        branch: wants("branch") ? branchOf(location) : undefined,
        tree,
        lifetime,
        context: wants("context") ? contextUsage(sessionID, session?.model) : undefined,
        project: wants("project") ? projectTotals(sessionID) : undefined,
        status: wants("status") ? statusOf(sessionID) : undefined,
        busy: isBusy,
        paused,
        perms: wants("perms") ? permsOf(sessionID) : undefined,
        spark: wants("spark") ? sparkValues(sessionID) : undefined,
        lastActionMs: wants("updated") ? lastActivity(sessionID) : undefined,
        turns,
        guard: bridge?.status,
        go: goBridge?.usage,
        goReason:
          goBridge === undefined
            ? "no-bridge"
            : (goBridge.reason ?? (goBridge.usage === undefined ? "pending" : undefined)),
        dex: dexBridge?.value,
        sessionId: wants("ses") ? sessionID : undefined,
      };
    };

    let watchedSession: string | undefined;
    let toastedKey: string | undefined;
    let watchTimer: ReturnType<typeof setInterval> | undefined;

    const toastMs = Math.max(1_000, config.refresh > 0 ? config.refresh : 1_000);
    if (
      config.sidebar.enabled &&
      config.caution.enabled &&
      config.caution.toast &&
      shouldNotify(config.notifications, "caution")
    ) {
      watchTimer = setInterval(() => {
        const sessionID = watchedSession;
        if (sessionID === undefined) return;
        try {
          const top = worstCaution(cautionsOf(sessionID, Date.now()));
          if (top === undefined || top.severity !== "caution") {
            toastedKey = undefined;
            return;
          }
          if (top.key === toastedKey) return;
          toastedKey = top.key;
          context.ui.toast.show({
            title: "Flight Deck",
            message: cautionDetail(top),
            variant: "warning",
          });
        } catch {
        }
      }, toastMs);
    }

    if (config.sidebar.enabled) {
      releases.push(
        context.ui.slot({
          append: "sidebar.content",
          render: (props) => {
            const sessionID = props.sessionID;
            watchedSession = sessionID;
            bridge?.follow(sessionID);

            const source = createMemo(() => snapshot(sessionID));
            const spans = wants("elapsed") ? createMemo(() => reads.spansOf(sessionID)) : undefined;
            const settled = config.sidebar.tps.display !== "rt"
              ? createMemo(() => settledSpansOf(sessionID))
              : undefined;
            const lines = () =>
              railLines(config, {
                ...source(),
                frame: ticker?.frame ?? 0,
                caution: wants("caution") ? announce(sessionID) : undefined,
                elapsedMs: wants("elapsed") ? sessionElapsed(sessionID, Date.now(), spans?.()) : undefined,
                tps: wants("tps")
                  ? sessionTps(sessionID, context.data.session.get(sessionID) as SessionLike | undefined, settled?.())
                  : undefined,
              });
            observe(bridge?.status, goBridge?.usage);

            return (
              <box flexDirection="column">
                {(() => lines().map((line) => themedLine(line, line.field === "ses" ? sessionID : undefined))) as never}
              </box>
            );
          },
        }),
      );
    }

    if (config.sidebar.enabled && (config.sidebar.footer.lines.length > 0 || goPanelEnabled)) {
      releases.push(
        context.ui.slot({
          prepend: "sidebar.footer",
          render: () => {
            const frame = ticker?.frame;
            const goUsage = goBridge?.usage;
            const goReason =
              goBridge === undefined
                ? "no-bridge"
                : (goBridge.reason ?? (goUsage === undefined ? "pending" : undefined));
            const panel = goPanelEnabled
              ? goPanelLines(goUsage, Date.now(), goLook.current(), frame ?? 0, goReason)
              : [];
            return (
              <box flexDirection="column">
                {config.sidebar.footer.lines.map((text) => themedLine({ text }))}
                {panel.map((line) => themedLine(line))}
              </box>
            );
          },
        }),
      );
    }

    if (footer !== undefined) {
      releases.push(
        context.ui.slot({
          append: "prompt.footer.status",
          render: () => <text fg={themeColor("subdued", context.theme) as string | undefined}>{footer}</text>,
        }),
      );
    }

    return () => {
      if (watchTimer !== undefined) clearInterval(watchTimer);
      watchTimer = undefined;
      realtime.dispose();
      ticker?.dispose();
      bridge?.dispose();
      goBridge?.dispose();
      dexBridge?.dispose();
      lifetimeTotals.dispose();
      for (const release of releases) release();
    };
  },
});
