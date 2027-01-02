import { Plugin } from "@opencode/plugin";
import { normalizeTitle, stateOf, stateMarkerOf, STATES } from "./title.js";
import { STATE_FOR, SESSION_EVENT_TYPES, sessionIDOf, seqOf, deriveState, isChild, isClosedRecord, isArchived } from "./state.js";
import { createWriter, sleep } from "./write.js";
import { LifecycleRpc } from "./rpc.js";
import { makeLifecycleHandler, callerSessionID } from "./lifecycle.js";
import { scopeFromMessage, newestUserMessage, createdOf } from "./refresh.js";
export { sleep };
const CLEANUP_TIMEOUT_MS = 2000;
function withTimeout(promise, ms) {
  let timer;
  const cap = new Promise((resolve) => { timer = setTimeout(resolve, ms); });
  return Promise.race([promise, cap]).finally(() => clearTimeout(timer));
}
export default Plugin.define({
  id: "oc-title",
  setup(ctx) {
    const trace = process.env.OC_TITLE_TRACE === "1" ? (m) => console.log("oc-title: " + m) : () => {};
    const o = ctx.options ?? {};
    const options = { ...(Number.isFinite(o.maxLength) && { maxLength: o.maxLength }), ...(typeof o.fallbackTitle === "string" && { fallbackTitle: o.fallbackTitle }) };
    const writer = createWriter(ctx, { options, trace });
    const counters = writer.counters;
    const stampedKnown = new Set();
    const pendingCatchup = new Map();
    function primeStamped(id) {
      stampedKnown.delete(id);
      if (stampedKnown.size >= 1024) stampedKnown.delete(stampedKnown.keys().next().value);
      stampedKnown.add(id);
      writer.rememberStamped(id);
    }
    let rpcRegistration = null;
    let rpcPending = null;
    let rpcDisposal = null;
    let cleanupStarted = false;
    const disposeRpc = () => {
      if (rpcDisposal) return rpcDisposal;
      const registration = rpcRegistration;
      if (!registration || typeof registration.dispose !== "function") return Promise.resolve();
      rpcDisposal = Promise.resolve().then(() => registration.dispose()).catch(() => {});
      return rpcDisposal;
    };
    if (ctx.rpc && typeof ctx.rpc.register === "function") {
      rpcPending = Promise.resolve(ctx.rpc.register(LifecycleRpc, makeLifecycleHandler(writer))).then(
        (registration) => { rpcRegistration = registration; if (cleanupStarted) void disposeRpc(); },
        (err) => { counters.failures++; trace("rpc register failed: " + (err?.message ?? err)); },
      );
    }
    let toolRegistration = null;
    let toolPending = null;
    let toolDisposal = null;
    const disposeTool = () => {
      if (toolDisposal) return toolDisposal;
      const registration = toolRegistration;
      if (!registration || typeof registration.dispose !== "function") return Promise.resolve();
      toolDisposal = Promise.resolve().then(() => registration.dispose()).catch(() => {});
      return toolDisposal;
    };
    if (ctx.tool && typeof ctx.tool.transform === "function") {
      toolPending = Promise.resolve(ctx.tool.transform((editor) => {
        editor.add({
          name: "oc_title_refresh",
          description: "Refresh an OpenCode session title's scope from the session's latest user request (or an explicit scope), without changing its state, closing a closed session, or touching a title oc-title has not stamped. Returns JSON with ok, sessionID and outcome.",
          input: {
            type: "object",
            properties: {
              session: { type: "string", description: "Must be omitted or equal the calling session; another session cannot be refreshed" },
              scope: { type: "string", description: "Explicit scope text; defaults to the latest user request in the session" },
            },
            additionalProperties: false,
          },
          execute: async (input, context) => {
            const args = input && typeof input === "object" ? input : {};
            const signal = context?.signal;
            const caller = callerSessionID(context);
            const explicit = typeof args.session === "string" && args.session ? args.session : undefined;
            const id = explicit || caller || "";
            if (explicit && (!caller || explicit !== caller)) return { content: JSON.stringify({ ok: false, reason: "forbidden: caller session does not match target session" }) };
            if (!id) return { content: JSON.stringify({ ok: false, reason: "no session id" }) };
            if (signal?.aborted) return { content: JSON.stringify({ ok: false, reason: "cancelled" }) };
            let scope = typeof args.scope === "string" && args.scope.trim() ? args.scope : undefined;
            let scopeCreated;
            if (!scope) {
              if (typeof ctx?.session?.context !== "function") return { content: JSON.stringify({ ok: false, reason: "no scope and no session context reader" }) };
              try {
                const message = newestUserMessage(await ctx.session.context({ sessionID: id }, { signal }));
                scope = scopeFromMessage(message);
                scopeCreated = createdOf(message);
              } catch (err) {
                return { content: JSON.stringify({ ok: false, reason: "message read failed: " + (err?.message ?? err) }) };
              }
            }
            if (!scope) return { content: JSON.stringify({ ok: false, reason: "no user scope" }) };
            if (signal?.aborted) return { content: JSON.stringify({ ok: false, reason: "cancelled" }) };
            const outcome = await writer.refresh(id, scope, { signal, scopeCreated });
            return { content: JSON.stringify({ ok: outcome === "refreshed", sessionID: id, outcome }) };
          },
        });
      })).then(
        (registration) => { toolRegistration = registration; if (cleanupStarted) void disposeTool(); },
        (err) => { counters.failures++; trace("tool register failed: " + (err?.message ?? err)); },
      );
    }
    const controller = new AbortController();
    async function sweepOnce() {
      try {
        const listed = await ctx.session.list({});
        const records = Array.isArray(listed) ? listed : Array.isArray(listed?.data) ? listed.data : [];
        for (const rec of records) {
          if (isChild(rec) || typeof rec?.id !== "string" || typeof rec?.title !== "string") continue;
          const metaRaw = rec.metadata && typeof rec.metadata === "object" ? rec.metadata["oc-title"] : undefined;
          const stampedMeta = metaRaw && typeof metaRaw === "object" ? metaRaw : undefined;
          if (stampedMeta) primeStamped(rec.id);
          const hasTimestamps = typeof rec.time?.busy === "number" || typeof rec.time?.idle === "number";
          const desired = isArchived(rec) || isClosedRecord(rec)
            ? "closed"
            : hasTimestamps
              ? deriveState(rec, Date.now())
              : (stateOf(rec.title) ?? stateMarkerOf(rec.title) ?? (STATES.includes(stampedMeta?.state) ? stampedMeta.state : deriveState(rec, Date.now())));
          const marker = stateMarkerOf(rec.title);
          const canonical = marker && marker === desired ? marker : normalizeTitle(rec.title, desired, options);
          if (rec.title !== canonical || (stampedMeta && stampedMeta.state !== desired)) {
            writer.enqueue(rec.id, desired, undefined, "sweep");
          }
        }
      } catch (err) {
        counters.failures++;
        trace("sweep failed: " + (err?.message ?? err));
      }
    }
    const sweep = sweepOnce();
    void (async () => {
      let delay = 1000;
      while (!controller.signal.aborted) {
        try {
          for await (const event of ctx.event.subscribe({ signal: controller.signal, types: SESSION_EVENT_TYPES })) {
            counters.events++;
            delay = 1000;
            const type = event?.type;
            if (typeof type !== "string" || !type.startsWith("session.")) continue;
            if (type === "session.compaction.ended") {
              const id = sessionIDOf(event);
              if (!id) { counters.skips++; trace("skip " + type + ": no session id"); continue; }
              void writer.observe(id, seqOf(event), type).then((outcome) => { if (outcome === "metadata") primeStamped(id); });
              continue;
            }
            if (type.startsWith("session.compaction.")) { counters.skips++; trace("skip " + type); continue; }
            const id = sessionIDOf(event);
            if (!id) { counters.skips++; trace("skip " + type + ": no session id"); continue; }
            const seq = seqOf(event);
            const mapped = STATE_FOR[type];
            if (!mapped) {
              if (stampedKnown.has(id)) { counters.skips++; trace("skip " + type + ": already stamped"); continue; }
              if (pendingCatchup.has(id)) { counters.skips++; trace("skip " + type + ": coalesced catch-up"); continue; }
              pendingCatchup.set(id, seq);
              const promise = writer.enqueue(id, null, seq, type);
              void promise.then((outcome) => {
                pendingCatchup.delete(id);
                if (outcome !== "failed" && outcome !== "no matching record" && outcome !== "no title" && outcome !== "child has no lifecycle prefix") primeStamped(id);
              }, () => pendingCatchup.delete(id));
              continue;
            }
            const promise = writer.enqueue(id, mapped, seq, type);
            void promise.then((outcome) => {
              if (outcome === "wrote" || outcome === "metadata" || outcome === "manual rename" || outcome === "already stamped" || outcome === "unchanged" || outcome === "closed is final" || outcome === "created does not reactivate") primeStamped(id);
            });
          }
          if (controller.signal.aborted) break;
          trace("subscription ended; restarting");
        } catch (err) {
          if (controller.signal.aborted) break;
          counters.failures++;
          trace("subscription error: " + (err?.message ?? err));
        }
        await sleep(delay, controller.signal);
        delay = Math.min(delay * 2, 30000);
        if (!controller.signal.aborted) await sweepOnce();
      }
    })();
    trace("subscribed");
    return async () => {
      cleanupStarted = true;
      controller.abort();
      try { await withTimeout(sweep, CLEANUP_TIMEOUT_MS); } catch {}
      try { await writer.flush(CLEANUP_TIMEOUT_MS); } catch {}
      if (rpcPending) { try { await withTimeout(rpcPending, CLEANUP_TIMEOUT_MS); } catch {} }
      await disposeRpc();
      if (toolPending) { try { await withTimeout(toolPending, CLEANUP_TIMEOUT_MS); } catch {} }
      await disposeTool();
    };
  },
});