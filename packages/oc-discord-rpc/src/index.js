
import { Plugin } from '@opencode/plugin';
import { createClient } from "./ipc.mjs";
import { resolveOpenedAt, resolveOpenedAtWithStorage, defaultStateFile } from "./epoch.mjs";
import { buildActivity, planAction, gateAfterAction, normalizeInterval } from "./presence.mjs";
import { createState, applyEvent, selectSnapshot, revisionOf } from "./state.mjs";

const DEFAULT_MIN_INTERVAL_MS = 15000;
const CLEANUP_TIMEOUT_MS = 2000;
const BACKOFF_START_MS = 1000;
const BACKOFF_MAX_MS = 30000;
const DEFAULT_SWEEP_TIMEOUT_MS = 2000;
const DEFAULT_CATALOG_TIMEOUT_MS = 2000;
const DEFAULT_CATALOG_TTL_MS = 60 * 60 * 1000;
const DEFAULT_CATALOG_COOLDOWN_MS = 60 * 1000;
const SESSION_EVENT_TYPES = [
  'session.created', 'session.renamed', 'session.agent.selected',
  'session.model.selected', 'session.step.started', 'session.status', 'session.idle',
  'session.execution.started', 'session.execution.succeeded',
  'session.execution.failed', 'session.execution.interrupted',
];
const SWEEP_RETRY_DELAYS_MS = [2000, 5000, 15000, 60000];
const SWEEP_RETRY_CAP = 12;
const DEFAULT_HOLD_GRACE_MS = 5000;
const MAX_CATALOGS = 16;

export const DEFAULT_APP_ID = '1576225438995316886';

export const DEFAULT_LARGE_IMAGE =
  "https://raw.githubusercontent.com/anomalyco/opencode/2204311ec6e966db8d67988ab3638ad95a811a46/packages/ui/src/assets/favicon/apple-touch-icon-v3.png";

let clientFactory = createClient;
let clock = () => Date.now();
let schedule = (fn, ms) => setTimeout(fn, ms);
let cancel = (id) => clearTimeout(id);
let sweepTimeoutMs = DEFAULT_SWEEP_TIMEOUT_MS;
let catalogTimeoutMs = DEFAULT_CATALOG_TIMEOUT_MS;
let catalogTtlMs = DEFAULT_CATALOG_TTL_MS;
let catalogCooldownMs = DEFAULT_CATALOG_COOLDOWN_MS;
let holdGraceMs = DEFAULT_HOLD_GRACE_MS;
let epochUptime = () => process.uptime();
let epochPid = process.pid;
let epochStateFile = defaultStateFile();
let epochRead;
let epochWrite;
let epochMemoryStore;

export function __setClientFactory(fn) {
  clientFactory = typeof fn === 'function' ? fn : createClient;
}

export function __setSweepTimeout(ms) {
  sweepTimeoutMs = typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? ms : DEFAULT_SWEEP_TIMEOUT_MS;
}

export function __setCatalogTimeout(ms) {
  catalogTimeoutMs = typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? ms : DEFAULT_CATALOG_TIMEOUT_MS;
}

export function __setCatalogTTL(ms) {
  catalogTtlMs = typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? ms : DEFAULT_CATALOG_TTL_MS;
}

export function __setCatalogCooldown(ms) {
  catalogCooldownMs = typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? ms : DEFAULT_CATALOG_COOLDOWN_MS;
}

export function __setHoldGrace(ms) {
  holdGraceMs = typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? ms : DEFAULT_HOLD_GRACE_MS;
}

let catalogSizes = () => ({ catalogs: 0, catalogAttempts: 0 });
export function __catalogCacheSizes() { return catalogSizes(); }

export function __setEpochEnv(options) {
  epochUptime = typeof options?.uptime === 'function' ? options.uptime : () => process.uptime();
  epochPid = Number.isFinite(options?.pid) ? options.pid : process.pid;
  epochStateFile = typeof options?.stateFile === 'string' && options.stateFile
    ? options.stateFile : defaultStateFile();
  epochRead = typeof options?.read === 'function' ? options.read : undefined;
  epochWrite = typeof options?.write === 'function' ? options.write : undefined;
  epochMemoryStore = options?.memoryStore && typeof options.memoryStore === 'object' ? options.memoryStore : undefined;
}

export function __setClock(options) {
  if (!options || typeof options !== 'object') {
    clock = () => Date.now();
    schedule = (fn, ms) => setTimeout(fn, ms);
    cancel = (id) => clearTimeout(id);
    return;
  }
  clock = typeof options.now === 'function' ? options.now : () => Date.now();
  schedule = typeof options.setTimeout === 'function' ? options.setTimeout : (fn, ms) => setTimeout(fn, ms);
  cancel = typeof options.clearTimeout === 'function' ? options.clearTimeout : (id) => clearTimeout(id);
}

const counters = { failures: 0, events: 0 };

function textOf(value) {
  return typeof value === 'string' && value ? value : undefined;
}

function normalizeDirectory(value) {
  if (typeof value !== 'string' || !value) return undefined;
  const normalized = value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return normalized || undefined;
}

function numberOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    let timer;
    const onAbort = () => { try { cancel(timer); } catch {} resolve(); };
    timer = schedule(() => {
      try { signal.removeEventListener('abort', onAbort); } catch {}
      resolve();
    }, ms);
    try { signal.addEventListener('abort', onAbort, { once: true }); } catch {}
    if (signal.aborted) onAbort();
  });
}

function bounded(run, ms) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer;
    const finish = (outcome, error) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) { try { cancel(timer); } catch {} }
      if (error !== undefined) reject(error);
      else resolve(outcome);
    };
    const failed = (err) => finish(undefined, err ?? new Error('run rejected'));
    timer = schedule(() => finish({ ok: false }), ms);
    try { Promise.resolve().then(run).then(() => finish({ ok: true }), failed); }
    catch (err) { failed(err); }
  });
}

function evictOldest(map, stampOf) {
  if (map.size <= MAX_CATALOGS) return;
  let victimID;
  let oldest = Infinity;
  for (const [key, value] of map) {
    const stamp = stampOf(value);
    if (typeof stamp === 'number' && Number.isFinite(stamp) && stamp < oldest) {
      oldest = stamp;
      victimID = key;
    }
  }
  if (victimID !== undefined) map.delete(victimID);
}

function fail(trace, where, err) {
  counters.failures++;
  try { trace('error in ' + where + ': ' + (err && err.message ? err.message : String(err))); }
  catch {  }
}

export default Plugin.define({
  id: 'oc-discord-rpc',
  async setup(ctx) {
    let trace = () => {};
    try {
      const o = ctx && ctx.options && typeof ctx.options === 'object' ? ctx.options : {};
      trace = (process.env.OC_DISCORD_RPC_TRACE === '1' || o.trace === true)
        ? (message) => console.log('oc-discord-rpc: ' + message)
        : () => {};

      const optedOut = o.appId === '' || o.appId === null || o.appId === false;
      const appId = optedOut
        ? undefined
        : textOf(o.appId) ?? textOf(process.env.OC_DISCORD_APP_ID) ?? DEFAULT_APP_ID;
      if (!appId || o.enabled === false) {
        trace('inert: set appId in plugin options or OC_DISCORD_APP_ID to enable Discord presence');
        return () => {};
      }
      if (!ctx || !ctx.event || typeof ctx.event.subscribe !== 'function') {
        trace('inert: the host exposed no event subscription');
        return () => {};
      }

      const openedAt = await resolveOpenedAtWithStorage({
        now: () => clock(),
        uptime: epochUptime,
        pid: epochPid,
        stateFile: epochStateFile,
        read: epochRead,
        write: epochWrite,
        storage: ctx && ctx.storage,
        trace,
      });
      const directory = ctx.location && typeof ctx.location.directory === 'string' && ctx.location.directory
        ? ctx.location.directory : undefined;
      const appName = textOf(o.appName) ?? 'OpenCode';
      trace('client id ' + appId + '; activity.name is honoured as the header over local IPC');
      const interval = normalizeInterval(numberOr(o.minIntervalMs, DEFAULT_MIN_INTERVAL_MS));
      const activityOptions = { appName };
      if (ctx && ctx.app && typeof ctx.app.version === 'string' && ctx.app.version) {
        activityOptions.appVersion = ctx.app.version;
      }
      activityOptions.largeImage = typeof o.largeImage === 'string' ? o.largeImage : DEFAULT_LARGE_IMAGE;
      if (Array.isArray(o.buttons)) activityOptions.buttons = o.buttons;
      const snapshotOptions = { appName, openedAt };

      let client;
      try {
        client = clientFactory({
          clientId: appId,
          pid: process.pid,
          now: () => clock(),
          log: (...args) => trace(args.map((arg) => String(arg)).join(' ')),
          minIntervalMs: interval,
          setTimeout: (fn, ms) => schedule(fn, ms),
          clearTimeout: (id) => cancel(id),
        });
      } catch (err) {
        fail(trace, 'client factory', err);
        return () => {};
      }

      const controller = new AbortController();
      let state = createState();
      let sentRevision = -1;
      let gate = 0;
      let timer = null;
      const catalogs = new Map();
      const catalogAttempts = new Map();
      const fetching = new Set();
      catalogSizes = () => ({ catalogs: catalogs.size, catalogAttempts: catalogAttempts.size });
      function capCatalogCaches() {
        evictOldest(catalogs, (value) => value.fetchedAt);
        evictOldest(catalogAttempts, (value) => value.at);
      }
      let nameRevision = 0;
      let lastSentActivity = null;
      let held = null;
      let holdTimer = null;

      function cancelTimer() {
        if (timer === undefined || timer === null) return;
        try { cancel(timer); } catch (err) { fail(trace, 'timer cancel', err); }
        timer = null;
      }

      function armTimer(ms) {
        cancelTimer();
        if (!(ms > 0) || controller.signal.aborted) return;
        try {
          timer = schedule(() => {
            timer = null;
            if (!controller.signal.aborted) pump();
          }, ms);
        } catch (err) { fail(trace, 'timer arm', err); }
      }

      function settle(value) {
        if (value && typeof value.then === 'function') {
          value.catch((err) => fail(trace, 'async client call', err));
        }
      }

      function downgradeOf(previous, current) {
        if (!previous || !current) return '';
        if (previous.details && !current.details) return 'details line missing';
        if (previous.state && !current.state) return 'state line missing';
        if (previous.buttons && !current.buttons) return 'buttons missing';
        return '';
      }

      function cancelHold() {
        if (holdTimer === null) return;
        try { cancel(holdTimer); } catch (err) { fail(trace, 'hold timer cancel', err); }
        holdTimer = null;
        held = null;
      }

      function publishHeld() {
        holdTimer = null;
        if (!held || controller.signal.aborted) { held = null; return; }
        const { activity, revision } = held;
        held = null;
        trace('publish downgrade after grace');
        const before = gate;
        settle(client.setActivity(activity));
        gate = gateAfterAction('send', before, gate, clock());
        sentRevision = revision;
        lastSentActivity = activity;
      }

      function findName(snapshot, ref, model) {
        const catalogID = textOf(ref?.id) ?? textOf(ref?.modelID) ?? model;
        if (!catalogID) return undefined;
        const rows = Array.isArray(snapshot?.rows) ? snapshot.rows : [];
        const provider = textOf(ref?.providerID);
        const scoped = provider ? rows.filter((row) => {
          const rowProvider = textOf(row && row.providerID);
          return !rowProvider || rowProvider === provider;
        }) : rows;
        const wantedModelID = textOf(ref?.modelID) ?? catalogID;
        const wantedID = textOf(ref?.id) ?? catalogID;
        const byModelID = scoped.find((row) => textOf(row?.modelID) === wantedModelID);
        const byID = scoped.find((row) => textOf(row?.id) === wantedID);
        return textOf((byModelID ?? byID)?.name);
      }

      function lookupName(ref, model) {
        if (!ctx.model || typeof ctx.model.list !== 'function') return undefined;
        const provider = textOf(ref?.providerID) ?? '';
        const snapshot = catalogs.get(provider);
        const name = findName(snapshot, ref, model);

        const nowMs = clock();
        const fetchedAt = snapshot && snapshot.fetchedAt;
        const attempt = catalogAttempts.get(provider);
        const attemptedAt = attempt && Number.isFinite(attempt.at) ? attempt.at : undefined;
        const sinceFailure = attempt && attempt.failed && Number.isFinite(attemptedAt) ? nowMs - attemptedAt : Infinity;
        const coolingDown = sinceFailure < catalogCooldownMs;
        const age = Number.isFinite(fetchedAt) ? nowMs - fetchedAt : Infinity;
        const expired = age >= catalogTtlMs;
        if (!expired) {
          if (name) return name;
          if (coolingDown || age < catalogCooldownMs) return undefined;
        } else if (coolingDown) {
          return name;
        }
        if (fetching.has(provider)) return name;

        fetching.add(provider);
        void (async () => {
          let rows;
          try {
            let listed;
            const outcome = await bounded(async () => {
              const input = directory ? { location: { directory } } : {};
              listed = await ctx.model.list(input);
            }, catalogTimeoutMs);
            if (!outcome.ok) throw new Error('timed out after ' + catalogTimeoutMs + 'ms');
            rows = Array.isArray(listed) ? listed
              : Array.isArray(listed && listed.data) ? listed.data
              : Array.isArray(listed && listed.items) ? listed.items : [];
            if (!rows.length) throw new Error('empty catalogue response');
          } catch (err) {
            catalogAttempts.set(provider, { at: clock(), failed: true });
            capCatalogCaches();
            trace('catalogue refresh failed: ' + (err && err.message ? err.message : String(err)));
            return;
          } finally {
            fetching.delete(provider);
          }
          catalogs.set(provider, { rows, fetchedAt: clock() });
          catalogAttempts.set(provider, { at: clock(), failed: false });
          capCatalogCaches();
          trace('catalogue fetched ' + rows.length + ' rows for ' + (provider || 'all providers'));
          if (!controller.signal.aborted) {
            nameRevision++;
            pump();
          }
        })();
        return undefined;
      }

      function pump() {
        try {
          cancelTimer();
          const nowMs = clock();
          const pre = selectSnapshot(state, snapshotOptions);
          let modelName;
          if (pre.model) modelName = lookupName(pre.modelRef, pre.model);
          const snapshot = selectSnapshot(state, { ...snapshotOptions, modelName: modelName || undefined });
          const built = buildActivity(snapshot, activityOptions);
          const desired = built.activity !== null && built.activity !== undefined;
          const revision = revisionOf(state) + '#' + nameRevision;
          if (!desired) {
            cancelHold();
          } else {
            const missing = downgradeOf(lastSentActivity, built.activity);
            if (missing) {
              cancelHold();
              held = { activity: built.activity, revision };
              trace('hold downgrade: ' + missing);
              try {
                holdTimer = schedule(() => { holdTimer = null; publishHeld(); }, holdGraceMs);
              } catch (err) {
                fail(trace, 'hold timer arm', err);
                publishHeld();
              }
              return;
            }
            if (held) {
              trace('hold released: field returned');
              cancelHold();
            }
          }

          const decision = planAction({
            desired,
            revision,
            sentRevision,
            lastSentMs: gate,
            intervalMs: interval,
          }, nowMs);
          trace('plan ' + decision.action + ': ' + built.reason);

          if (decision.action === 'send') {
            const before = gate;
            settle(client.setActivity(built.activity));
            gate = gateAfterAction('send', before, gate, nowMs);
            sentRevision = revision;
            lastSentActivity = built.activity;
          } else if (decision.action === 'clear') {
            settle(client.clearActivity());
            gate = 0;
            sentRevision = revision;
            lastSentActivity = null;
          } else if (decision.action === 'wait') {
            armTimer(decision.waitMs);
          }
        } catch (err) {
          fail(trace, 'plan', err);
        }
      }

      let sweepRetryTimer = null;
      let sweepAttempt = 0;
      let sweepRunning = false;

      function cancelSweepRetries() {
        if (sweepRetryTimer === null) return;
        try { cancel(sweepRetryTimer); } catch (err) { fail(trace, 'sweep retry cancel', err); }
        sweepRetryTimer = null;
      }

      function hasModel() {
        return Boolean(selectSnapshot(state, snapshotOptions).model);
      }

      function armSweepRetry() {
        if (controller.signal.aborted || sweepRetryTimer !== null || sweepRunning || hasModel()) return;
        if (sweepAttempt >= SWEEP_RETRY_CAP) {
          trace('sweep retries exhausted');
          return;
        }
        const ms = sweepAttempt < SWEEP_RETRY_DELAYS_MS.length
          ? SWEEP_RETRY_DELAYS_MS[sweepAttempt] : 300000;
        sweepAttempt++;
        try {
          sweepRetryTimer = schedule(() => {
            sweepRetryTimer = null;
            if (!controller.signal.aborted) void runSweepRetry();
          }, ms);
        } catch (err) { fail(trace, 'sweep retry arm', err); }
      }

      async function runSweepRetry() {
        if (sweepRunning || controller.signal.aborted) return;
        sweepRunning = true;
        let seeded;
        try {
          seeded = await sweep();
        } finally {
          sweepRunning = false;
        }
        if (controller.signal.aborted) return;
        if (seeded) {
          cancelSweepRetries();
          trace('sweep retry ' + sweepAttempt + ' seeded ' + seeded);
          pump();
        } else {
          armSweepRetry();
        }
      }

      async function sweep(scoped = true) {
        if (!ctx.session || typeof ctx.session.list !== 'function') return null;
        if (state.currentID || hasModel()) return state.currentID ?? null;
        try {
          let listed;
          const outcome = await bounded(async () => {
            const query = {};
            if (directory && scoped) {
              query.directory = directory;
              query.order = 'desc';
              query.limit = 50;
            }
            listed = await ctx.session.list(query);
          }, sweepTimeoutMs);
          if (!outcome.ok) {
            trace('session sweep timed out after ' + sweepTimeoutMs + 'ms; continuing without a seed');
            return null;
          }
          const rows = Array.isArray(listed) ? listed
            : Array.isArray(listed && listed.data) ? listed.data
            : Array.isArray(listed && listed.items) ? listed.items : [];
          const wanted = scoped ? normalizeDirectory(directory) : undefined;
          let newest;
          let newestAt = -Infinity;
          for (const row of rows) {
            if (!row || typeof row !== 'object') continue;
            const id = textOf(row.id) ?? textOf(row.sessionID);
            if (!id) continue;
            if (row.model === undefined || row.model === null) continue;
            const rowDirectory = normalizeDirectory(row.location && row.location.directory);
            if (wanted && rowDirectory && wanted !== rowDirectory) continue;

            if (textOf(row.parentID) ?? textOf(row.parent_id) ?? textOf(row.parentId)) continue;
            const time = row.time && typeof row.time === 'object' ? row.time : {};
            const at = typeof time.updated === 'number' ? time.updated
              : typeof time.created === 'number' ? time.created : 0;
            if (at > newestAt) { newestAt = at; newest = { row, id }; }
          }
          if (!newest) {
            if (scoped && directory && wanted) {
              trace('session sweep found no scoped model; retrying unfiltered');
              return sweep(false);
            }
            return null;
          }
          trace('sweep seeded model from ' + newest.id);
          state = applyEvent(state, {
            type: 'session.created',
            data: {
              sessionID: newest.id,
              title: newest.row.title,
              agent: newest.row.agent,
              model: newest.row.model,
            },
          }, clock());
          return newest.id;
        } catch (err) {
          fail(trace, 'session sweep', err);
          return null;
        }
      }

      const initialSeed = await sweep();
      try { client.start(); } catch (err) { fail(trace, 'client start', err); }
      pump();
      if (!initialSeed) armSweepRetry();

      void (async () => {
        let delay = BACKOFF_START_MS;
        while (!controller.signal.aborted) {
          try {
            for await (const event of ctx.event.subscribe({
              signal: controller.signal,
              types: SESSION_EVENT_TYPES,
            })) {
              if (controller.signal.aborted) break;
              counters.events++;
              delay = BACKOFF_START_MS;
              try {
                state = applyEvent(state, event, clock());
                if (hasModel()) cancelSweepRetries();
                pump();
              } catch (err) {
                fail(trace, 'event', err);
              }
            }
            if (controller.signal.aborted) break;
            trace('subscription ended; restarting');
          } catch (err) {
            if (controller.signal.aborted) break;
            fail(trace, 'subscription', err);
          }
          await sleep(delay, controller.signal);
          delay = Math.min(delay * 2, BACKOFF_MAX_MS);
        }
      })();

      return async () => {
        try { controller.abort(); } catch (err) { fail(trace, 'abort', err); }
        cancelTimer();
        cancelSweepRetries();
        cancelHold();
        try { settle(client.clearActivity()); } catch (err) { fail(trace, 'clear', err); }
        try { await bounded(() => client.stop(), CLEANUP_TIMEOUT_MS); }
        catch (err) { fail(trace, 'stop', err); }
      };
    } catch (err) {
      fail(trace, 'setup', err);
      return () => {};
    }
  },
});
