// The only ctx-touching module: serialized, guarded title writes.

import { normalizeTitle, stateOf, bodyOf, stampPrefix, stateMarkerOf, STATES } from "./title.js";
import { isChild, isArchived, deriveState } from "./state.js";

export const counters = { events: 0, writes: 0, skips: 0, failures: 0 }; // Shared health counters.

export const APPLIED_CAP = 1024; // Bound for the applied seq map. (exported: test seam)

const READ_TRIES = 4; // session.created can beat its own record into the store.
const READ_BACKOFF_MS = 150; // 150, 300, 600: about a second, then give up.

const sleep = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) return resolve();
  let onAbort;
  const timer = setTimeout(() => {
    if (signal) signal.removeEventListener("abort", onAbort);
    resolve();
  }, ms);
  onAbort = () => { clearTimeout(timer); resolve(); };
  signal?.addEventListener("abort", onAbort, { once: true });
});

// unwrap: accept a record directly or wrapped as { data: record }.
function unwrap(value) {
  return value && typeof value === "object" && value.data && typeof value.data === "object" ? value.data : value;
}

// createWriter: build the enqueue and flush pair bound to one ctx.
// The chains and watermarks live here, not at module scope: a reload builds a new
// writer, and it must not inherit the previous one's pending chain.
export function createWriter(ctx, { options = {}, trace = () => {} } = {}) {
  const chains = new Map(); // One shared write chain per session id.
  const applied = new Map(); // Last applied durable seq per session id.
  // remember: re-insert on every write so a hot session keeps its guard, and
  // evict the least-recently-used id at the cap. A reload builds a fresh writer,
  // so only within-lifetime growth needs bounding.
  function remember(id, seq) {
    applied.delete(id);
    if (applied.size >= APPLIED_CAP) applied.delete(applied.keys().next().value);
    applied.set(id, seq);
  }
  const skip = (id, why) => { counters.skips++; trace("skip " + id + ": " + why); return why; }; // Count and trace a skip.

  // readRecord: retry a miss rather than drop the write. A created event can
  // arrive before the record it names is readable, and one missed read is the
  // difference between a titled session and a bare one for the life of the session.
  async function readRecord(id, signal) {
    for (let attempt = 0; attempt < READ_TRIES; attempt++) {
      if (signal?.aborted) return undefined;
      const rec = unwrap(await ctx.session.get({ sessionID: id }, { signal }));
      if (rec && rec.id === id) return rec;
      if (attempt < READ_TRIES - 1) await sleep(READ_BACKOFF_MS * 2 ** attempt, signal);
    }
    return undefined;
  }

  async function apply(id, state, seq, type) { // Perform one guarded write inside the chain.
    try {
      const rec = await readRecord(id);
      if (!rec) return skip(id, "no matching record");
      if (typeof rec.title !== "string") return skip(id, "no title");
      const old = rec.metadata && typeof rec.metadata === "object" ? rec.metadata : {};
      const meta = old["oc-title"] && typeof old["oc-title"] === "object" ? old["oc-title"] : undefined;
      // B5: the watermark lives in metadata, so a new writer inherits it on read.
      // The in-memory map is only this writer's fast path.
      const persisted = meta && typeof meta.seq === "number" ? meta.seq : undefined;
      const last = applied.get(id);
      const watermark = typeof persisted === "number"
        ? (typeof last === "number" ? Math.max(persisted, last) : persisted)
        : last;
      if (typeof seq === "number" && typeof watermark === "number" && seq < watermark) return skip(id, "stale seq " + seq);
      // A closed title is final for every event, mapped or unmapped: the
      // lifecycle map may not reopen a session the title has already closed.
      // Children carry bare titles, so closed must also be read from the
      // oc-title metadata state and from the archived flag - the same three
      // signals applyRefresh uses to keep a closed session final.
      // B2: a whole-title state word is a marker, never body text.
      const marker = stateMarkerOf(rec.title);
      const closed = marker === "closed" || stateOf(rec.title) === "closed" || meta?.state === "closed" || isArchived(rec);
      // A session the plugin has never stamped gets one pass from whatever event
      // reaches it, so a missed session.created repairs itself. A catch-up may
      // confirm a closed title, never reopen it.
      let target = state;
      if (target == null) {
        if (meta && meta.state) return skip(id, "already stamped");
        target = closed ? "closed" : deriveState(rec);
        trace("catch-up " + id + ": derived " + target);
      } else if (closed) {
        target = "closed";
      }
      const child = isChild(rec);
      const effective = isArchived(rec) ? "closed" : target;
      const stamped = !!meta;
      // B4: a repeated created event is not a new lifecycle state.
      // A sweep stamp derives parked from timestamps; it is not a lifecycle
      // state, so a first created event may still activate that session.
      if (type === "session.created" && stamped && meta.state === "parked" && meta.via !== "sweep" && effective === "active") {
        return skip(id, "created does not reactivate");
      }
      if (stamped && bodyOf(rec.title) !== bodyOf(rec.title).toLowerCase()) return skip(id, "manual rename");
      if (stamped && !child && stateOf(rec.title) === effective && meta.state === effective) return skip(id, "unchanged");
      // B2: keep a state marker byte-for-byte and record its state in metadata.
      const next = marker
        ? rec.title
        : stamped && !child
          ? stampPrefix(rec.title, effective)
          : normalizeTitle(rec.title, child ? null : effective, options);
      const metadata = { ...old, "oc-title": { state: effective, at: Date.now(), ...(typeof seq === "number" && { seq }), ...(type && { via: type }) } };
      const titleChanged = rec.title !== next;
      if (!titleChanged && meta?.state === effective) return skip(id, "unchanged");
      await ctx.session.update({ sessionID: id, metadata, ...(titleChanged && { title: next }) });
      // B6: only a resolved host update consumes the seq; a failure stays retryable.
      if (typeof seq === "number") remember(id, seq);
      counters.writes++;
      trace("write " + id + ": " + (titleChanged ? next : "metadata"));
      return titleChanged ? "wrote" : "metadata";
    } catch (err) {
      counters.failures++;
      trace("fail " + id + ": " + (err?.message ?? err));
      return "failed";
    }
  }

  function enqueueRun(id, run) { // Serialize any write on one session's chain and never reject.
    const prev = chains.get(id) ?? Promise.resolve();
    const chained = prev.then(run);
    chains.set(id, chained);
    // Forget a settled chain unless a newer write replaced it, so neither the map
    // nor flush() grows with every session the process has ever seen.
    const settle = () => { if (chains.get(id) === chained) chains.delete(id); };
    void chained.then(settle, settle);
    return chained;
  }

  function enqueue(id, state, seq, type) { // A lifecycle event write.
    return enqueueRun(id, () => apply(id, state, seq, type));
  }

  async function applyRefresh(id, scope, signal) { // Rewrite only the scope of an existing auto title.
    try {
      if (signal?.aborted) return skip(id, "cancelled");
      if (typeof scope !== "string" || !scope.trim()) return skip(id, "no scope");
      const rec = await readRecord(id, signal);
      if (signal?.aborted) return skip(id, "cancelled");
      if (!rec) return skip(id, "no matching record");
      if (typeof rec.title !== "string") return skip(id, "no title");
      const old = rec.metadata && typeof rec.metadata === "object" ? rec.metadata : {};
      const meta = old["oc-title"];
      if (!meta || typeof meta !== "object") return skip(id, "not stamped");
      const state = meta.state;
      if (!STATES.includes(state)) return skip(id, "unknown state");
      // Closed is final whether the record is archived or the title/metadata
      // already reads closed: a refresh never reopens a session.
      if (state === "closed" || stateOf(rec.title) === "closed" || isArchived(rec)) return skip(id, "closed is final");
      const effective = state; // Keep the state: a parked session stays parked.
      const next = normalizeTitle(scope, isChild(rec) ? null : effective, options);
      if (rec.title === next) return skip(id, "unchanged");
      const metadata = { ...old, "oc-title": { state: effective, at: Date.now() } };
      await ctx.session.update({ sessionID: id, title: next, metadata }, { signal });
      counters.writes++;
      trace("refresh " + id + ": " + next);
      return "refreshed";
    } catch (err) {
      counters.failures++;
      trace("refresh fail " + id + ": " + (err?.message ?? err));
      return "failed";
    }
  }

  // refresh: explicit scope update, serialized with lifecycle events on one chain.
  function refresh(id, scope, { signal } = {}) {
    return enqueueRun(id, () => applyRefresh(id, scope, signal));
  }

  async function applyStamp(id, state) { // RPC: replace only the leading lifecycle prefix.
    try {
      const rec = await readRecord(id);
      if (!rec) return skip(id, "no record");
      if (typeof rec.title !== "string") return skip(id, "no title");
      const old = rec.metadata && typeof rec.metadata === "object" ? rec.metadata : {};
      const meta = old["oc-title"];
      if (!meta || typeof meta !== "object") return skip(id, "not stamped");
      if (isChild(rec)) return skip(id, "child has no lifecycle prefix");
      const closed = stateOf(rec.title) === "closed" || meta.state === "closed" || isArchived(rec);
      if (closed && state !== "closed") return skip(id, "closed is final");
      const next = stampPrefix(rec.title, state);
      if (rec.title === next) return "unchanged";
      await ctx.session.update({ sessionID: id, title: next, metadata: { ...old, "oc-title": { state, at: Date.now() } } });
      counters.writes++;
      trace("stamp " + id + ": " + next);
      return "stamped";
    } catch (err) {
      counters.failures++;
      trace("stamp fail " + id + ": " + (err?.message ?? err));
      return "failed";
    }
  }

  // stamp: the only lifecycle-prefix writer, serialized with every other write.
  function stamp(id, state) {
    return enqueueRun(id, () => applyStamp(id, state));
  }

  async function flush(timeoutMs = 2000) { // Await in-flight writes, capped by a timeout.
    const pending = Promise.allSettled([...chains.values()]);
    if (!(timeoutMs > 0)) return void (await pending);
    let timer;
    const cap = new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs); });
    await Promise.race([pending, cap]);
    clearTimeout(timer);
  }

  return { enqueue, refresh, stamp, flush, get appliedSize() { return applied.size; } }; // appliedSize: test seam
}
