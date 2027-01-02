import { normalizeTitle, stateOf, bodyOf, cleanBody, foldText, hasCaps, foldedBody, hasStackedPrefix, stateMarkerOf, STATES } from "./title.js";
import { isChild, isArchived, deriveState, STATE_FOR, isClosedRecord, outcomeOf } from "./state.js";
import { newestStampedSubstantiveUserMessage } from "./refresh.js";
export const APPLIED_CAP = 1024;
export const HINT_CAP = 1024;
export const STAMPED_CAP = 1024;
const READ_TRIES = 4;
const READ_BACKOFF_MS = 150;
const NO_CAP = 1000000000;
export function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    let onAbort;
    const timer = setTimeout(() => {
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    onAbort = () => { clearTimeout(timer); resolve(); };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
function unwrap(value) {
  return value && typeof value === "object" && value.data && typeof value.data === "object" ? value.data : value;
}
function hashScope(value) {
  let h = 0x811c9dc5;
  for (const ch of value) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}
function validClosedVia(value) {
  return value === "archived" || value === "rpc" || value === "lifecycle" ? value : undefined;
}
export function createWriter(ctx, { options = {}, trace = () => {} } = {}) {
  const counters = { events: 0, writes: 0, skips: 0, failures: 0 };
  const chains = new Map();
  const applied = new Map();
  const stampedKnown = new Map();
  const pendingCatchup = new Map();
  const hintSeen = new Map();
  function remember(id, seq) {
    const existing = applied.get(id);
    if (typeof existing === "number" && seq <= existing) {
      applied.delete(id);
      applied.set(id, existing);
      return;
    }
    applied.delete(id);
    if (applied.size >= APPLIED_CAP) applied.delete(applied.keys().next().value);
    applied.set(id, seq);
  }
  function seen(id, seq) {
    if (typeof seq === "number") remember(id, seq);
  }
  function rememberStamped(id) {
    stampedKnown.delete(id);
    if (stampedKnown.size >= STAMPED_CAP) stampedKnown.delete(stampedKnown.keys().next().value);
    stampedKnown.set(id, true);
  }
  function claimHint(key) {
    if (hintSeen.has(key)) {
      hintSeen.delete(key);
      hintSeen.set(key, true);
      return false;
    }
    if (hintSeen.size >= HINT_CAP) hintSeen.delete(hintSeen.keys().next().value);
    hintSeen.set(key, true);
    return true;
  }
  function releaseHint(key) {
    hintSeen.delete(key);
  }
  const skip = (id, why) => { counters.skips++; trace("skip " + id + ": " + why); return why; };
  const skipSeen = (id, seq, why) => { seen(id, seq); return skip(id, why); };
  function capValue() {
    return Number.isInteger(options.maxLength) && options.maxLength > 0 ? options.maxLength : 200;
  }
  async function readRecord(id, signal) {
    for (let attempt = 0; attempt < READ_TRIES; attempt++) {
      if (signal?.aborted) return undefined;
      let rec;
      try {
        rec = unwrap(await ctx.session.get({ sessionID: id }, { signal }));
      } catch {
        rec = undefined;
      }
      if (rec && rec.id === id) return rec;
      if (attempt < READ_TRIES - 1) await sleep(READ_BACKOFF_MS * 2 ** attempt, signal);
    }
    return undefined;
  }
  async function computeHint(id, rec, meta) {
    const marker = stateMarkerOf(rec.title);
    const bodyText = marker ? "" : bodyOf(rec.title);
    const bodyNorm = foldText(cleanBody(bodyText, NO_CAP));
    let scopeInfo;
    if (ctx?.session && typeof ctx.session.context === "function") {
      try {
        scopeInfo = newestStampedSubstantiveUserMessage(await ctx.session.context({ sessionID: id }));
      } catch {
        scopeInfo = undefined;
      }
    }
    const scopeNorm = scopeInfo ? foldText(cleanBody(scopeInfo.scope, NO_CAP)) : undefined;
    const scopeHash = scopeNorm ? hashScope(scopeNorm) : undefined;
    const scopeCreated = scopeInfo ? scopeInfo.created : undefined;
    const metaAt = meta && typeof meta.at === "number" ? meta.at : 0;
    const stale = Boolean(scopeNorm && scopeCreated > metaAt && !bodyNorm.includes(scopeNorm));
    let hint = "fresh";
    if (hasStackedPrefix(rec.title)) hint = "stacked";
    else if (Array.from(bodyNorm).length > capValue()) hint = "overlong";
    else if (meta && hasCaps(bodyText)) hint = "manual-body";
    else if (!meta && hasCaps(bodyText)) hint = "caps-body";
    else if (stale) hint = "stale-scope";
    const key = scopeHash ?? (id + "|" + hint + "|" + hashScope(bodyNorm));
    return { hint, scopeCreated, scopeHash, key };
  }
  function applyHintFields(newMeta, result) {
    newMeta.hint = result.hint;
    if (result.scopeHash) {
      newMeta.scopeHash = result.scopeHash;
      if (typeof result.scopeCreated === "number") newMeta.scopeCreated = result.scopeCreated;
    } else {
      delete newMeta.scopeHash;
      delete newMeta.scopeCreated;
    }
  }
  async function apply(id, state, seq, type) {
    try {
      const rec = await readRecord(id);
      if (!rec) return skipSeen(id, seq, "no matching record");
      if (typeof rec.title !== "string") return skipSeen(id, seq, "no title");
      if (isChild(rec)) return skipSeen(id, seq, "child has no lifecycle prefix");
      const old = rec.metadata && typeof rec.metadata === "object" ? rec.metadata : {};
      const metaRaw = old["oc-title"];
      const meta = metaRaw && typeof metaRaw === "object" ? metaRaw : undefined;
      const stamped = Boolean(meta);
      if (stamped) rememberStamped(id);
      const persisted = meta && typeof meta.seq === "number" ? meta.seq : undefined;
      const last = applied.get(id);
      const watermark = typeof persisted === "number"
        ? (typeof last === "number" ? Math.max(persisted, last) : persisted)
        : last;
      if (typeof seq === "number" && typeof watermark === "number" && seq <= watermark) {
        return skip(id, seq === watermark ? "duplicate seq " + seq : "stale seq " + seq);
      }
      if (state != null && !STATES.includes(state)) return skipSeen(id, seq, "unknown state");
      const marker = stateMarkerOf(rec.title);
      const closed = isClosedRecord(rec);
      if (type === "session.compaction.ended") {
        if (closed) return skipSeen(id, seq, "closed is final");
        if (!meta) return skipSeen(id, seq, "not stamped");
        if (!STATES.includes(meta.state)) return skipSeen(id, seq, "unknown state");
        const result = await computeHint(id, rec, meta);
        if (!claimHint(result.key)) return skipSeen(id, seq, "hint cooldown");
        const newMeta = { ...meta, state: meta.state, at: Date.now() };
        if (typeof seq === "number") newMeta.seq = seq;
        applyHintFields(newMeta, result);
        try {
          await ctx.session.update({ sessionID: id, metadata: { ...old, "oc-title": newMeta } });
        } catch (err) {
          releaseHint(result.key);
          throw err;
        }
        seen(id, seq);
        rememberStamped(id);
        counters.writes++;
        trace("hint " + id + ": " + result.hint);
        return "metadata";
      }
      let reopen = false;
      let effective;
      if (type === "session.unarchived") {
        if (closed && validClosedVia(meta?.closedVia) === "archived") {
          effective = "parked";
          reopen = true;
        } else if (closed) {
          effective = "closed";
        } else {
          effective = "parked";
        }
      } else if (closed) {
        effective = "closed";
      } else if (state == null) {
        if (stamped) return skipSeen(id, seq, "already stamped");
        effective = deriveState(rec);
        trace("catch-up " + id + ": derived " + effective);
      } else {
        effective = state;
      }
      if (!reopen && isArchived(rec)) effective = "closed";
      let inferredClosedVia;
      if (effective === "closed") {
        const existingClosedVia = validClosedVia(meta?.closedVia);
        const alreadyClosed = meta?.state === "closed" || marker === "closed" || stateOf(rec.title) === "closed";
        inferredClosedVia = alreadyClosed && existingClosedVia
          ? existingClosedVia
          : isArchived(rec) || type === "session.archived" ? "archived" : (existingClosedVia ?? "lifecycle");
      }
      if (type === "session.created" && stamped && meta.state === "parked" && meta.via !== "sweep" && effective === "active") {
        return skipSeen(id, seq, "created does not reactivate");
      }
      if (effective === "closed" && !reopen && meta?.state === "closed" && (marker === "closed" || stateOf(rec.title) === "closed")) {
        return skipSeen(id, seq, "unchanged");
      }
      const next = marker && marker === effective ? marker : normalizeTitle(rec.title, effective, options);
      const autoTitle = typeof meta?.autoTitle === "string" ? meta.autoTitle : undefined;
      const manualRename = autoTitle !== undefined
        ? rec.title !== autoTitle
        : hasCaps(bodyOf(rec.title));
      if (stamped && !marker && effective !== "closed" && !reopen && manualRename) {
        seen(id, seq);
        if (effective === "parked") {
          const result = await computeHint(id, rec, meta);
          if (claimHint(result.key)) trace("hint " + id + ": " + result.hint);
        }
        return skip(id, "manual rename");
      }
      const outcomeClearing = Boolean(meta?.outcome) && (reopen || Boolean(type && STATE_FOR[type] && type !== "session.execution.failed" && type !== "session.execution.interrupted"));
      const desiredOutcome = type === "session.execution.failed" ? "failed"
        : type === "session.execution.interrupted" ? "interrupted"
        : outcomeClearing ? undefined
        : effective === "parked" && outcomeOf(rec) ? outcomeOf(rec)
        : meta?.outcome;
      if (rec.title === next && meta?.state === effective && !outcomeClearing && desiredOutcome === meta?.outcome) return skipSeen(id, seq, "unchanged");
      const prevState = meta?.state ?? stateOf(rec.title) ?? marker ?? undefined;
      const hintTrigger = effective === "parked" && (prevState !== "parked" || rec.title !== next);
      const hintResult = hintTrigger ? await computeHint(id, rec, meta) : undefined;
      const hintClaimed = hintResult ? claimHint(hintResult.key) : false;
      const base = meta ?? {};
      const newMeta = { ...base, state: effective, at: Date.now(), autoTitle: next };
      if (typeof seq === "number") newMeta.seq = seq;
      if (type) newMeta.via = type;
      if (effective === "closed") newMeta.closedVia = inferredClosedVia;
      else delete newMeta.closedVia;
      if (type === "session.execution.failed") newMeta.outcome = "failed";
      else if (type === "session.execution.interrupted") newMeta.outcome = "interrupted";
      else if (outcomeClearing) delete newMeta.outcome;
      else if (effective === "parked" && outcomeOf(rec)) newMeta.outcome = outcomeOf(rec);
      if (hintResult && hintClaimed) applyHintFields(newMeta, hintResult);
      const metadata = { ...old, "oc-title": newMeta };
      const titleChanged = rec.title !== next;
      try {
        await ctx.session.update({ sessionID: id, metadata, ...(titleChanged && { title: next }) });
      } catch (err) {
        if (hintResult && hintClaimed) releaseHint(hintResult.key);
        throw err;
      }
      seen(id, seq);
      rememberStamped(id);
      counters.writes++;
      if (hintResult && hintClaimed) trace("hint " + id + ": " + hintResult.hint);
      trace("write " + id + ": " + (titleChanged ? next : "metadata"));
      return titleChanged ? "wrote" : "metadata";
    } catch (err) {
      counters.failures++;
      trace("fail " + id + ": " + (err?.message ?? err));
      return "failed";
    }
  }
  function enqueueRun(id, run) {
    const prev = chains.get(id) ?? Promise.resolve();
    const chained = prev.then(run);
    chains.set(id, chained);
    const settle = () => { if (chains.get(id) === chained) chains.delete(id); };
    void chained.then(settle, settle);
    return chained;
  }
  function enqueue(id, state, seq, type) {
    if (state == null && type !== "session.compaction.ended") {
      if (stampedKnown.has(id)) {
        return Promise.resolve(skip(id, "already stamped"));
      }
      const pending = pendingCatchup.get(id);
      if (pending) {
        counters.skips++;
        trace("skip " + id + ": coalesced catch-up");
        return pending;
      }
      const promise = enqueueRun(id, () => apply(id, state, seq, type));
      pendingCatchup.set(id, promise);
      const clear = () => { if (pendingCatchup.get(id) === promise) pendingCatchup.delete(id); };
      void promise.then(clear, clear);
      return promise;
    }
    return enqueueRun(id, () => apply(id, state, seq, type));
  }
  function observe(id, seq, type) {
    return enqueueRun(id, () => apply(id, null, seq, type));
  }
  async function applyRefresh(id, scope, signal, scopeCreated) {
    try {
      if (signal?.aborted) return skip(id, "cancelled");
      if (typeof scope !== "string" || !scope.trim()) return skip(id, "no scope");
      const rec = await readRecord(id, signal);
      if (signal?.aborted) return skip(id, "cancelled");
      if (!rec) return skip(id, "no matching record");
      if (typeof rec.title !== "string") return skip(id, "no title");
      if (isChild(rec)) return skip(id, "child has no lifecycle prefix");
      const old = rec.metadata && typeof rec.metadata === "object" ? rec.metadata : {};
      const meta = old["oc-title"];
      if (!meta || typeof meta !== "object") return skip(id, "not stamped");
      rememberStamped(id);
      const state = meta.state;
      if (!STATES.includes(state)) return skip(id, "unknown state");
      if (isClosedRecord(rec)) return skip(id, "closed is final");
      const effective = state;
      const next = normalizeTitle(scope, effective, options);
      if (rec.title === next) return skip(id, "unchanged");
      const newMeta = { ...meta, state: effective, at: Date.now(), hint: "fresh", scopeHash: hashScope(foldedBody(scope)) };
      if (typeof scopeCreated === "number") newMeta.scopeCreated = scopeCreated;
      else delete newMeta.scopeCreated;
      delete newMeta.closedVia;
      await ctx.session.update({ sessionID: id, title: next, metadata: { ...old, "oc-title": newMeta } }, { signal });
      counters.writes++;
      trace("refresh " + id + ": " + next);
      return "refreshed";
    } catch (err) {
      counters.failures++;
      trace("refresh fail " + id + ": " + (err?.message ?? err));
      return "failed";
    }
  }
  function refresh(id, scope, { signal, scopeCreated } = {}) {
    return enqueueRun(id, () => applyRefresh(id, scope, signal, scopeCreated));
  }
  async function applyStamp(id, state) {
    try {
      const rec = await readRecord(id);
      if (!rec) return skip(id, "no record");
      if (typeof rec.title !== "string") return skip(id, "no title");
      if (isChild(rec)) return skip(id, "child has no lifecycle prefix");
      const old = rec.metadata && typeof rec.metadata === "object" ? rec.metadata : {};
      const meta = old["oc-title"];
      if (!meta || typeof meta !== "object") return skip(id, "not stamped");
      rememberStamped(id);
      if (!STATES.includes(state)) return skip(id, "unknown state");
      if (isClosedRecord(rec) && state !== "closed") return skip(id, "closed is final");
      const marker = stateMarkerOf(rec.title);
      const next = marker && marker === state ? marker : normalizeTitle(rec.title, state, options);
      if (rec.title === next && meta.state === state) return skip(id, "unchanged");
      const newMeta = { ...meta, state, at: Date.now() };
      if (state === "closed") newMeta.closedVia = meta.state === "closed" && validClosedVia(meta.closedVia) ? meta.closedVia : "rpc";
      else delete newMeta.closedVia;
      delete newMeta.outcome;
      await ctx.session.update({ sessionID: id, title: next, metadata: { ...old, "oc-title": newMeta } });
      rememberStamped(id);
      counters.writes++;
      trace("stamp " + id + ": " + next);
      return "stamped";
    } catch (err) {
      counters.failures++;
      trace("stamp fail " + id + ": " + (err?.message ?? err));
      return "failed";
    }
  }
  function stamp(id, state) {
    return enqueueRun(id, () => applyStamp(id, state));
  }
  async function flush(timeoutMs = 2000) {
    const pending = Promise.allSettled([...chains.values()]);
    if (!(timeoutMs > 0)) return void (await pending);
    let timer;
    const cap = new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs); });
    await Promise.race([pending, cap]);
    clearTimeout(timer);
  }
  return {
    enqueue,
    observe,
    refresh,
    stamp,
    flush,
    rememberStamped,
    counters,
    get appliedSize() { return applied.size; },
    get stampedSize() { return stampedKnown.size; },
    get hintSize() { return hintSeen.size; },
  };
}