import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { Plugin } from '@opencode/plugin';
import { BOARD_FIELDS, BOARD_STATES, claim, defaultBoardFile, plan, readBoard } from './board.mjs';
import { viewBoard } from './board-view.mjs';
import { broadcastPlan } from './broadcast.mjs';
import { call as httpCall } from './transport.mjs';
import { createSessionRunner } from './v2-session.mjs';

const READ_DEFAULT_LIMIT = 20;
const READ_MAX_LIMIT = 100;
export function readManifestVersion(manifest) {
  const value = JSON.parse(fs.readFileSync(manifest, 'utf8')).version;
  if (typeof value !== 'string' || !value) throw new Error('package.json has no version');
  return value;
}
const VERSION = readManifestVersion(new URL('../package.json', import.meta.url));
const ENVELOPE_PREFIX = '[oc-talk] from ';
const REPLY_LIMIT = 20;
const WAIT_DEFAULT_SECONDS = 0;
const WAIT_MAX_SECONDS = 600;
const POLL_INTERVAL_MS = 250;

const DELIVERY = 'steer';
const DELIVERY_VALUES = [DELIVERY];
const MARKER_RE = /^\s*(?:\[steer\]|steer\s*:)(?=\s|$)\s*/i;

function classifyDelivery(text, delivery) {
  const raw = typeof text === 'string' ? text : '';
  const marker = MARKER_RE.exec(raw);
  const body = marker ? raw.slice(marker[0].length) : raw;
  if (delivery === DELIVERY) return { delivery: DELIVERY, reason: 'explicit', text: body };
  if (marker) return { delivery: DELIVERY, reason: 'marker', text: body };
  return { delivery: DELIVERY, reason: 'default', text: body };
}

const FALLBACK_KEY = ':';
const registrations = new Map();

function locationKey(ctx) {
  const loc = ctx && ctx.location;
  if (!loc) return FALLBACK_KEY;
  return `${loc.workspaceID ?? ''}:${loc.directory}`;
}

function fail(error, reason, candidates, truncated, extra) {
  const out = { error, reason };
  if (candidates !== undefined) out.candidates = candidates;
  if (truncated) out.truncated = true;
  if (extra) Object.assign(out, extra);
  return { content: JSON.stringify(out) };
}

function forbidden(caller, target, reason) {
  return fail('forbidden', reason, undefined, false, {
    caller: typeof caller === 'string' ? caller : '',
    target: typeof target === 'string' ? target : '',
  });
}

function done(value) {
  return { content: JSON.stringify(value) };
}

let apiRunner = httpCall;

function runApi(args, opts) {
  return apiRunner(args, opts);
}

function setApiRunner(fn) {
  apiRunner = typeof fn === 'function' ? fn : httpCall;
}

let boardFileOverride = null;

function setBoardFile(file) {
  boardFileOverride = typeof file === 'string' && file ? file : null;
}

function boardFileFor(directory) {
  return boardFileOverride || defaultBoardFile(directory);
}

function boardRow(row) {
  const out = {};
  for (const field of BOARD_FIELDS) out[field] = row[field] || '';
  return out;
}

const ID_RE = /^ses_/;
const SESSION_PAGE_LIMIT = 100;
const RESOLVE_MAX_PAGES = 20;

function usableParentID(value) {
  return typeof value === 'string' && (value === '' || ID_RE.test(value));
}

async function authorizeTarget(callerID, target, signal) {
  if (typeof callerID !== 'string' || !ID_RE.test(callerID)) {
    return { ok: false, response: forbidden(callerID || '', target.id, 'caller session role could not be verified') };
  }
  let lookup;
  try {
    lookup = await getSession(callerID, { signal });
  } catch {
    if (signal && signal.aborted) return { ok: false, response: fail('cancelled', 'request cancelled') };
    return { ok: false, response: forbidden(callerID, target.id, 'caller session role could not be verified') };
  }
  if (signal && signal.aborted) return { ok: false, response: fail('cancelled', 'request cancelled') };
  const caller = lookup && lookup.ok && lookup.session;
  if (!caller || caller.id !== callerID || !usableParentID(caller.parentID)) {
    return { ok: false, response: forbidden(callerID, target.id, 'caller session role could not be verified') };
  }
  if (!target || typeof target.id !== 'string' || !ID_RE.test(target.id) || !usableParentID(target.parentID)) {
    return { ok: false, response: forbidden(callerID, target && target.id || '', 'target session role could not be verified') };
  }
  const allowed = caller.parentID
    ? target.id === caller.parentID
    : target.parentID === '' || target.parentID === callerID;
  if (!allowed) return { ok: false, response: forbidden(callerID, target.id, 'caller role cannot access target role') };
  return { ok: true, caller };
}

function mapSession(s) {
  return {
    id: s.id,
    title: s.title || '',
    directory: (s.location && s.location.directory) || '',
    updated: (s.time && s.time.updated) || 0,
    parentID: s.parentID ?? '',
  };
}

async function listSessions(opts) {
  const args = ['session.list'];
  if (opts && opts.limit !== undefined) {
    args.push('--param', 'limit=' + opts.limit);
  }
  if (opts && opts.cursor) {
    args.push('--param', 'cursor=' + opts.cursor);
  }
  if (opts && opts.parentID) {
    args.push('--param', 'parentID=' + opts.parentID);
  }
  if (opts && opts.search) {
    args.push('--param', 'search=' + opts.search);
  }
  const r = await runApi(args, { signal: opts && opts.signal });
  if (!r.ok) return r;
  const rows = Array.isArray(r.json.data) ? r.json.data : [];
  const cursor = r.json.cursor || {};
  return { ok: true, sessions: rows.map(mapSession), cursor };
}

async function getSession(id, opts) {
  const r = await runApi(['session.get', '--param', 'sessionID=' + id], { signal: opts && opts.signal });
  if (!r.ok) return r;
  return { ok: true, session: mapSession(r.json.data || {}) };
}

async function scanSessions(query, opts) {
  const all = [];
  let cursor = null;
  let lastNext = null;
  for (let page = 0; page < RESOLVE_MAX_PAGES; page++) {
    const pageOpts = { ...opts, limit: SESSION_PAGE_LIMIT, search: query };
    if (cursor) pageOpts.cursor = cursor;
    const r = await listSessions(pageOpts);
    if (!r.ok) return r;
    all.push(...r.sessions);
    lastNext = (r.cursor && r.cursor.next) || null;
    if (!lastNext) return { ok: true, sessions: all, truncated: false, pages: page + 1 };
    cursor = lastNext;
  }
  return { ok: true, sessions: all, truncated: !!lastNext, pages: RESOLVE_MAX_PAGES };
}

function nearMisses(sessions, query) {
  const q = String(query).toLowerCase();
  const hits = sessions.filter((s) => s.title.toLowerCase().includes(q));
  const rest = sessions.filter((s) => !s.title.toLowerCase().includes(q));
  return hits.concat(rest).slice(0, 5).map((s) => ({ id: s.id, title: s.title }));
}

async function callerVisibility(callerID, signal) {
  if (typeof callerID !== "string" || !ID_RE.test(callerID)) return null;
  let lookup;
  try { lookup = await getSession(callerID, { signal }); }
  catch { return null; }
  if (signal && signal.aborted) return null;
  const caller = lookup && lookup.ok && lookup.session;
  if (!caller || caller.id !== callerID || !usableParentID(caller.parentID)) return null;
  return (row) => {
    const parentID = row.parentID ?? "";
    if (!usableParentID(parentID)) return false;
    return caller.parentID ? row.id === caller.parentID : parentID === "" || parentID === caller.id;
  };
}

async function resolveTarget(session, scan = scanSessions, get = getSession, opts = {}) {
  if (typeof session !== 'string' || !session) {
    return { ok: false, error: 'bad_request', reason: 'session must be a session id or title substring' };
  }
  if (ID_RE.test(session)) {
    const g = await get(session, opts);
    if (opts.signal && opts.signal.aborted) return { ok: false, error: 'cancelled', reason: 'request cancelled' };
    if (!g.ok) {
      if (g.code === 'session_not_found') return { ok: false, error: 'session_not_found', reason: 'session ' + session + ' is gone: ' + g.detail };
      return { ok: false, error: g.code, reason: 'lookup failed: ' + g.detail };
    }
    return { ok: true, id: g.session.id, title: g.session.title || '', parentID: g.session.parentID ?? '' };
  }
  const scanned = await scan(session, opts);
  if (opts.signal && opts.signal.aborted) return { ok: false, error: 'cancelled', reason: 'request cancelled' };
  if (!scanned.ok) return { ok: false, error: scanned.code, reason: 'search failed: ' + scanned.detail };
  let sessions = scanned.sessions;
  let hits = sessions.filter((s) => s.title.includes(session));
  if (hits.length !== 1 && opts.callerID) {
    const allow = await callerVisibility(opts.callerID, opts.signal);
    sessions = allow ? sessions.filter(allow) : [];
    hits = sessions.filter((s) => s.title.includes(session));
  }
  if (scanned.truncated && hits.length > 0) {
    return {
      ok: false,
      error: 'ambiguous_scan',
      reason: 'search truncated at ' + scanned.pages + ' pages; ' + hits.length + ' scanned session(s) match "' + session + '"; use the full id',
      truncated: true,
      candidates: hits.map((s) => ({ id: s.id, title: s.title })),
    };
  }
  if (hits.length === 1) return { ok: true, id: hits[0].id, title: hits[0].title, parentID: hits[0].parentID ?? '' };
  if (hits.length === 0) {
    return {
      ok: false,
      error: 'session_not_found',
      reason: 'no session title contains "' + session + '"' + (scanned.truncated ? ' (search truncated at ' + scanned.pages + ' pages)' : ''),
      candidates: nearMisses(sessions, session),
      truncated: scanned.truncated || undefined,
    };
  }
  return {
    ok: false,
    error: 'ambiguous_session',
    reason: hits.length + ' sessions match "' + session + '"; use the full id' + (scanned.truncated ? ' (search truncated at ' + scanned.pages + ' pages)' : ''),
    candidates: hits.map((s) => ({ id: s.id, title: s.title })),
    truncated: scanned.truncated || undefined,
  };
}

function messageText(m) {
  if (typeof m.text === 'string') return m.text;
  if (Array.isArray(m.content)) {
    return m.content
      .filter((p) => p && p.type === 'text' && typeof p.text === 'string')
      .map((p) => p.text)
      .join('\n');
  }
  return '';
}

function messageTools(m) {
  if (!Array.isArray(m.content)) return [];
  return m.content
    .filter((p) => p && p.type === 'tool')
    .map((p) => {
      const row = { name: String(p.name || p.tool || p.id || '') };
      const status = (p.state && p.state.status) || p.status;
      if (status !== undefined) row.status = status;
      return row;
    });
}

function messageRow(m) {
  return {
    id: m.id,
    role: m.role || m.type,
    text: messageText(m),
    tools: messageTools(m),
    time: (m.time && m.time.created) || 0,
  };
}

function envelopeText(text, callerID, callerTitle) {
  const safeTitle = String(callerTitle ?? "").replace(/[\r\n\t]+/g, " ").replace(/"/g, "'").slice(0, 120);
  return (
    ENVELOPE_PREFIX + callerID + ' "' + safeTitle + '"\n' +
    'Reply with talk_send(session="' + callerID + '", text="...").\n\n' +
    text
  );
}

function replyRowsFromNewest(messages, baselineID, ownIDs) {
  const desc = Array.isArray(messages) ? messages : [];
  const at = baselineID ? desc.findIndex((m) => m && m.id === baselineID) : -1;
  const freshDesc = at < 0 ? desc : desc.slice(0, at);
  return freshDesc
    .filter((m) => m && !ownIDs.has(m.id))
    .slice(0, REPLY_LIMIT)
    .reverse()
    .map((m) => ({ role: m.role || m.type, text: messageText(m) }));
}

function parseWait(value, fallback) {
  if (value === undefined) return { ok: true, value: fallback };
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return { ok: false, error: 'bad_request', reason: 'wait must be a non-negative number of seconds' };
  }
  return { ok: true, value: Math.min(value, WAIT_MAX_SECONDS) };
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(t);
      if (signal) signal.removeEventListener('abort', finish);
      resolve();
    };
    const t = setTimeout(finish, ms);
    if (signal) {
      if (signal.aborted) finish();
      else signal.addEventListener('abort', finish, { once: true });
    }
  });
}

function deadlineSignal(ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => {
    ctrl.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
  }, ms);
  ctrl.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  return ctrl.signal;
}

async function newestMessageID(sessionID, opts) {
  const r = await runApi(['session.message.list', '--param', 'sessionID=' + sessionID, '--param', 'limit=1'], { signal: opts && opts.signal });
  if (!r.ok) return { ok: false, code: r.code || 'backend_error', detail: r.detail || 'read failed' };
  const rows = Array.isArray(r.json.data) ? r.json.data : [];
  return { ok: true, id: (rows[0] && rows[0].id) || '' };
}

async function waitForIdle(sessionID, waitMs, sinceID, opts = {}) {
  const start = Date.now();
  const deadline = start + waitMs;
  const cancelSignal = opts.cancelSignal === undefined ? opts.signal : opts.cancelSignal;
  for (;;) {
    if (opts.signal && opts.signal.aborted) {
      if (!cancelSignal || !cancelSignal.aborted) return { ok: true, timedOut: true, waitedMs: Date.now() - start };
      return { ok: false, code: 'cancelled', detail: 'wait cancelled' };
    }
    const remaining = Math.max(0, deadline - Date.now());
    const timeout = deadlineSignal(Math.max(1, remaining));
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    const r = await runApi(['session.message.list', '--param', 'sessionID=' + sessionID, '--param', 'limit=1'], { signal });
    if (timeout.aborted && !(cancelSignal && cancelSignal.aborted)) {
      return { ok: true, timedOut: true, waitedMs: Date.now() - start };
    }
    if (opts.signal && opts.signal.aborted) {
      if (!cancelSignal || !cancelSignal.aborted) return { ok: true, timedOut: true, waitedMs: Date.now() - start };
      return { ok: false, code: 'cancelled', detail: 'wait cancelled' };
    }
    if (Date.now() >= deadline) return { ok: true, timedOut: true, waitedMs: Date.now() - start };
    if (!r.ok) return { ok: false, code: r.code || 'backend_error', detail: r.detail || 'read failed' };
    const rows = Array.isArray(r.json.data) ? r.json.data : [];
    const newest = rows[0];
    const fresh = !!newest && newest.id !== sinceID;
    if (fresh && newest.type === 'idle') return { ok: true, timedOut: false, waitedMs: Date.now() - start };
    if (Date.now() - start >= waitMs) return { ok: true, timedOut: true, waitedMs: Date.now() - start };
    await sleep(Math.min(POLL_INTERVAL_MS, Math.max(0, deadline - Date.now())), opts.signal);
  }
}

async function collectMessages(sessionID, perPage, maxPages, signal) {
  const asc = [];
  let cursor = null;
  for (let page = 0; page < maxPages; page++) {
    const args = ['session.message.list', '--param', 'sessionID=' + sessionID, '--param', 'limit=' + perPage];
    if (cursor) args.push('--param', 'cursor=' + cursor);
    else args.push('--param', 'order=asc');
    const r = await runApi(args, { signal });
    if (!r.ok) return r;
    const rows = Array.isArray(r.json.data) ? r.json.data : [];
    asc.push(...rows);
    const next = (r.json.cursor && r.json.cursor.next) || null;
    if (!next) break;
    cursor = next;
  }
  return { ok: true, messages: asc };
}

function dropRegistration(key) {
  const current = registrations.get(key);
  registrations.delete(key);
  if (current && typeof current.dispose === 'function') return current.dispose();
  return undefined;
}

async function ensureTools(ctx) {
  const installDir = (ctx && ctx.location && ctx.location.directory) || undefined;
  const optionFile = ctx && ctx.options && typeof ctx.options.boardFile === 'string' ? ctx.options.boardFile : undefined;
  const boardOptIn = !!(optionFile || (ctx && ctx.options && ctx.options.board === true));
  const canonical = (ctx && ctx.location && ctx.location.project && ctx.location.project.canonical) || undefined;
  const resolveBoard = () => boardFileOverride || optionFile || defaultBoardFile(canonical || installDir);
  const transform = ctx && ctx.tool && ctx.tool.transform;
  if (typeof transform !== 'function') return null;
  const sessionRunner = createSessionRunner(ctx);
  if (sessionRunner) apiRunner = sessionRunner;
  const key = locationKey(ctx);
  await dropRegistration(key);
  const registration = await transform((tools) => {
    tools.add({
      name: 'talk_send',
      description:
        'Send one text message into the live chat under this access matrix: parent→own child, parent→other parent, and child→own parent are allowed; all other pairs are refused. ' +
        'Subagents must address only their parent: a child never contacts other sessions directly; it asks its parent to relay. ' +
        'Discover the flat tools `talk_send` and `talk_inbox`; delivery is `steer` into the live chat.',
      input: {
        type: 'object',
        properties: {
          session: { type: 'string', description: 'Target id or title; a parent may address its child or any parent, and a child may address only its own parent' },
          text: { type: 'string', description: 'Message text; a leading [steer] or STEER: marker is stripped before delivery' },
          delivery: { type: 'string', enum: DELIVERY_VALUES, description: 'Always steer: the synthetic note is admitted with delivery "steer"; queue delivery is removed' },
          wait: { type: 'number', description: 'Seconds to return only messages newer than this send after admission; default 0 (never block)' },
        },
        required: ['session', 'text'],
        additionalProperties: false,
      },
      options: { codemode: false },
      execute: async (input, context) => {
        const args = input ?? {};
        if (typeof args.text !== 'string' || !args.text) {
          return fail('bad_request', 'text must be a non-empty string');
        }
        if (args.delivery !== undefined && (typeof args.delivery !== 'string' || !DELIVERY_VALUES.includes(args.delivery))) {
          if (args.delivery === 'queue') return fail('bad_request', 'queue removed; oc-talk is steer-only');
          return fail('bad_request', 'delivery must be steer; queue removed, oc-talk is steer-only');
        }
        const w = parseWait(args.wait, WAIT_DEFAULT_SECONDS);
        if (!w.ok) return fail(w.error, w.reason);
        const route = classifyDelivery(args.text, args.delivery);
        if (!route.text) return fail('bad_request', 'text is only a delivery marker, so there is nothing to deliver');
        const signal = context && context.signal;
        const callerID = context && typeof context.sessionID === 'string' && context.sessionID ? context.sessionID : '';
        const t = await resolveTarget(args.session, scanSessions, getSession, { signal, callerID });
        if (signal && signal.aborted) return fail('cancelled', 'request cancelled');
        if (!t.ok) return fail(t.error, t.reason, t.candidates, t.truncated);
        const access = await authorizeTarget(callerID, t, signal);
        if (!access.ok) return access.response;
        const callerTitle = access.caller.title || '';
        let baseline = '';
        if (w.value > 0) {
          const before = await newestMessageID(t.id, { signal });
          if (signal && signal.aborted) return fail('cancelled', 'request cancelled');
          if (!before.ok) {
            if (before.code === 'session_not_found') return fail('session_not_found', 'session ' + t.id + ' is gone: ' + before.detail);
            return fail(before.code, 'read failed: ' + before.detail);
          }
          baseline = before.id;
        }
        if (signal && signal.aborted) return fail('cancelled', 'request cancelled');
        const clientID = 'msg_' + randomUUID().replaceAll('-', '');
        const addressed = route.text.startsWith(ENVELOPE_PREFIX)
          ? route.text
          : callerID ? envelopeText(route.text, callerID, callerTitle) : route.text;
        const r = await runApi(['post', '/api/session/' + t.id + '/synthetic', '--data', JSON.stringify({
          text: addressed,
          delivery: route.delivery,
          metadata: { ocTalk: { from: callerID || null, replyTo: callerID || null, version: VERSION } },
          description: callerID ? 'oc-talk from ' + (callerTitle || callerID) : 'oc-talk',
          id: clientID,
        })], { signal });
        if (!r.ok) {
          if (r.code === 'session_not_found') return fail('session_not_found', 'session ' + t.id + ' is gone: ' + r.detail);
          return fail(r.code, 'send failed: ' + r.detail);
        }
        const d = r.json.data || {};
        const out = {
          id: d.id || '',
          sessionID: d.sessionID || t.id,
          title: t.title || '',
          from: callerID ? { sessionID: callerID, title: callerTitle } : null,
          replyTo: callerID || null,
          delivered: true,
          delivery: route.delivery,
          deliveryReason: route.reason,
        };
        if (w.value > 0) {
          const waitController = new AbortController();
          const waitTimer = setTimeout(() => waitController.abort(), w.value * 1000);
          try {
            const signal = context && context.signal
              ? AbortSignal.any([context.signal, waitController.signal])
              : waitController.signal;
            const waited = await waitForIdle(t.id, w.value * 1000, baseline, { signal, cancelSignal: (context && context.signal) || null });
            if (!waited.ok) {
              out.waitError = { code: waited.code, reason: waited.detail };
              out.timedOut = waited.code === 'timeout';
              out.waitedMs = waited.waitedMs;
              return done(out);
            }
            out.timedOut = waited.timedOut;
            out.waitedMs = waited.waitedMs;
            if (signal.aborted) {
              out.replyReadError = { code: context && context.signal && context.signal.aborted ? 'cancelled' : 'timeout', reason: 'message read did not complete within the wait deadline' };
            } else {
              const got = await runApi(['session.message.list', '--param', 'sessionID=' + t.id, '--param', 'limit=' + READ_MAX_LIMIT], { signal });
              if (got.ok) {
                const rows = Array.isArray(got.json.data) ? got.json.data : [];
                out.messages = replyRowsFromNewest(rows, baseline, new Set([clientID, d.id].filter(Boolean)));
              } else out.replyReadError = { code: got.code || 'backend_error', reason: got.detail || 'read failed' };
            }
          } finally {
            clearTimeout(waitTimer);
          }
        }
        return done(out);
      },
    });

    tools.add({
      name: 'talk_inbox',
      description:
        'Read one session\'s messages under this access matrix: parent→own child, parent→other parent, and child→own parent are allowed; all other pairs are refused. ' +
        'Subagents may read only their parent session and must name it explicitly, because the default target applies to parent callers only. ' +
        'A child never contacts other sessions directly and asks its parent to relay; the flat tools are `talk_send` and `talk_inbox`.',
      input: {
        type: 'object',
        properties: {
          session: { type: 'string', description: 'Target id or title; a parent may read its child or any parent, and a child may read only its own parent; the default target applies to parent callers only, so a child must name its parent explicitly' },
          since: { type: 'string', description: 'A message id to read newer than, or an opaque cursor from a previous talk_inbox' },
          limit: { type: 'number', description: 'Messages to return, default 20, max 100' },
          type: { type: 'string', description: 'Only messages of this type, e.g. assistant, user, idle' },
          wait: { type: 'number', description: 'Seconds to block until the session idles again before reading; default 0' },
        },
        additionalProperties: false,
      },
      options: { codemode: false },
      execute: async (input, context) => {
        const args = input ?? {};
        const caller = context && typeof context.sessionID === 'string' && context.sessionID ? context.sessionID : '';
        const target = args.session === undefined ? caller : args.session;
        if (!target) return forbidden(caller, '', 'caller session role could not be verified');
        const w = parseWait(args.wait, WAIT_DEFAULT_SECONDS);
        if (!w.ok) return fail(w.error, w.reason);
        let limit = args.limit === undefined ? READ_DEFAULT_LIMIT : Math.floor(args.limit);
        if (!Number.isFinite(limit)) return fail('bad_request', 'limit must be a number');
        limit = Math.min(Math.max(limit, 1), READ_MAX_LIMIT);
        if (args.type !== undefined && (typeof args.type !== 'string' || !args.type)) {
          return fail('bad_request', 'type must be a non-empty message type');
        }
        if (args.since !== undefined && (typeof args.since !== 'string' || !args.since)) {
          return fail('bad_request', 'since must be a message id or a cursor');
        }
        const signal = context && context.signal;
        const t = await resolveTarget(target, scanSessions, getSession, { signal, callerID: caller });
        if (signal && signal.aborted) return fail('cancelled', 'request cancelled');
        if (!t.ok) return fail(t.error, t.reason, t.candidates, t.truncated);
        const access = await authorizeTarget(caller, t, signal);
        if (!access.ok) return access.response;
        const out = {};
        let readSignal = signal;
        let inboxWaitTimer;
        try {
          if (w.value > 0) {
            const before = await newestMessageID(t.id, { signal });
            if (signal && signal.aborted) return fail('cancelled', 'request cancelled');
            if (!before.ok) {
              if (before.code === 'session_not_found') return fail('session_not_found', 'session ' + t.id + ' is gone: ' + before.detail);
              return fail(before.code, 'read failed: ' + before.detail);
            }
            const waitController = new AbortController();
            inboxWaitTimer = setTimeout(() => waitController.abort(), w.value * 1000);
            readSignal = context && context.signal
              ? AbortSignal.any([context.signal, waitController.signal])
              : waitController.signal;
            const waited = await waitForIdle(t.id, w.value * 1000, before.id, { signal: readSignal, cancelSignal: signal || null });
            if (!waited.ok) {
              if (waited.code === 'session_not_found') return fail('session_not_found', 'session ' + t.id + ' is gone: ' + waited.detail);
              return fail(waited.code, 'wait failed: ' + waited.detail);
            }
            out.timedOut = waited.timedOut;
            if (waited.timedOut) {
              out.sessionID = t.id;
              out.messages = [];
              return done(out);
            }
          }
          const isMessageID = args.since !== undefined && /^msg_/.test(args.since);
          const listArgs = ['session.message.list', '--param', 'sessionID=' + t.id, '--param', 'limit=' + limit];
          if (args.type !== undefined) listArgs.push('--param', 'type=' + args.type);
          const r = await runApi(listArgs, { signal });
          if (!r.ok) {
            if (r.code === 'session_not_found') return fail('session_not_found', 'session ' + t.id + ' is gone: ' + r.detail);
            return fail(r.code, 'read failed: ' + r.detail);
          }
          const rows = Array.isArray(r.json.data) ? r.json.data : [];
          let kept = rows;
          if (args.since !== undefined) {
            if (isMessageID) {
              const at = rows.findIndex((m) => m && m.id === args.since);
              if (at < 0) {
                return {
                  content: JSON.stringify({
                    error: 'since_not_on_page',
                    reason: 'message ' + args.since + ' is not in this page of ' + rows.length + ' message(s)',
                    hint: 'page further with cursor from a previous talk_inbox, or pass that cursor as since',
                  }),
                };
              }
              kept = rows.slice(0, at);
            } else {
              const pagedArgs = ['session.message.list', '--param', 'sessionID=' + t.id, '--param', 'limit=' + limit, '--param', 'cursor=' + args.since];
              if (args.type !== undefined) pagedArgs.push('--param', 'type=' + args.type);
              const paged = await runApi(pagedArgs, { signal: context && context.signal });
              if (!paged.ok) {
                if (paged.code === 'session_not_found') return fail('session_not_found', 'session ' + t.id + ' is gone: ' + paged.detail);
                return fail(paged.code, 'read failed: ' + paged.detail);
              }
              kept = Array.isArray(paged.json.data) ? paged.json.data : [];
              out.cursor = paged.json.cursor || {};
              out.sessionID = t.id;
              out.messages = kept.map((m) => messageRow(m));
              return done(out);
            }
          }
          out.sessionID = t.id;
          out.messages = kept.map((m) => messageRow(m));
          out.cursor = r.json.cursor || {};
          return done(out);
        } finally {
          if (inboxWaitTimer) clearTimeout(inboxWaitTimer);
        }
      },
    });

    const addBoardTool = (tool) => {
      if (boardOptIn) tools.add(tool);
    };
    addBoardTool({
      name: 'talk_board',
      description:
        'Read the nstack board at <repo>/.nstack/board.yaml as rows of session, state, ticket, seam and since; the file\'s `heartbeat` and `leaseUntil` are internal lease fields outside this row contract. ' +
        'A missing file returns an empty list and a clear message instead of an error. ' +
        'Read-only: it never claims a seam or changes the board.',
      input: {
        type: 'object',
        properties: {
          state: { type: 'string', enum: [...BOARD_STATES], description: 'Only rows in this state (active, parked, closed)' },
          seam: { type: 'string', description: 'Only rows for this seam' },
          session: { type: 'string', description: 'Only rows held by this session' },
          limit: { type: 'integer', description: 'Page size; ignored without cursor' },
          cursor: { type: 'string', description: 'Opaque offset cursor from a previous page' },
        },
        additionalProperties: false,
      },
      options: { codemode: false },
      execute: async (input, context) => {
        const signal = context && context.signal;
        if (signal && signal.aborted) return fail('cancelled', 'request cancelled');
        const args = input || {};
        const board = readBoard(resolveBoard());
        if (!board.ok) return fail(board.error, board.reason);
        if (signal && signal.aborted) return fail('cancelled', 'request cancelled');
        const filtered = ['state', 'seam', 'session', 'limit', 'cursor'].some((key) => args[key] !== undefined);
        if (!filtered) {
          const out = { rows: board.rows.map(boardRow), file: board.file, version: board.version };
          if (board.message) out.message = board.message;
          return done(out);
        }
        const view = viewBoard(board.rows, args);
        if (view.error) return fail(view.error, view.reason);
        const out = { rows: view.rows.map(boardRow), file: board.file, version: board.version, total: view.total, cursor: view.cursor };
        if (board.message) out.message = board.message;
        return done(out);
      },
    });

    addBoardTool({
      name: 'talk_claim',
      description:
        'Claim a seam for the calling session in <repo>/.nstack/board.yaml, writing a row with session, state, ticket, seam and an ISO-8601 since; state defaults to active and ticket is optional. ' +
        'A seam held by an active or parked row is refused with the holder named; a closed row is finished work and is taken over. ' +
        'Re-claiming your own seam updates that row instead of adding a duplicate.',
      input: {
        type: 'object',
        properties: {
          seam: { type: 'string', description: 'The seam to claim; one row per session per seam' },
          ticket: { type: 'string', description: 'Optional ticket written to the row' },
          state: { type: 'string', enum: [...BOARD_STATES], description: 'Row state, default active (also parked or closed)' },
          takeover: { type: 'boolean', description: 'Take over another session expired lease; needs reason' },
          reason: { type: 'string', description: 'Why this takeover is justified; recorded on the row' },
        },
        required: ['seam'],
        additionalProperties: false,
      },
      options: { codemode: false },
      execute: async (input, context) => {
        const args = input ?? {};
        const signal = context && context.signal;
        if (signal && signal.aborted) return fail('cancelled', 'request cancelled');
        const caller = context && typeof context.sessionID === 'string' && context.sessionID ? context.sessionID : '';
        if (!caller) return fail('bad_request', 'talk_claim needs the calling session id');
        if (typeof args.seam !== 'string' || !args.seam.trim()) return fail('bad_request', 'seam must be a non-empty string');
        const seam = args.seam.trim();
        if (args.ticket !== undefined && typeof args.ticket !== 'string') return fail('bad_request', 'ticket must be a string');
        const state = args.state === undefined ? 'active' : args.state;
        if (!BOARD_STATES.includes(state)) return fail('bad_request', 'state must be one of ' + BOARD_STATES.join(', ') + '; got ' + String(state));
        if (args.takeover !== undefined && typeof args.takeover !== 'boolean') return fail('bad_request', 'takeover must be a boolean');
        if (args.reason !== undefined && typeof args.reason !== 'string') return fail('bad_request', 'reason must be a string');
        const file = resolveBoard();
        if (signal && signal.aborted) return fail('cancelled', 'request cancelled');
        let liveness;
        if (args.takeover === true) {
          const pre = readBoard(file);
          if (!pre.ok) return fail(pre.error, pre.reason);
          const holder = pre.rows.find((row) => row.seam === seam && row.session !== caller && row.state !== 'closed');
          if (!holder) return fail('bad_request', 'takeover needs a held seam; ' + seam + ' is free');
          const looked = await getSession(holder.session, { signal });
          if (signal && signal.aborted) return fail('cancelled', 'request cancelled');
          liveness = { session: holder.session, live: looked.ok, code: looked.code || '' };
        }
        const result = await claim(file, (rows) => plan(rows, { caller, seam, state, ticket: args.ticket, takeover: args.takeover, reason: args.reason, liveness }));
        if (!result.ok) return fail(result.error, result.reason);
        return done(boardRow(result.row));
      },
    });
  });
  registrations.set(key, registration);
  return registration;
}

export {
  broadcastPlan,
  viewBoard,
  classifyDelivery,
  collectMessages,
  ensureTools,
  listSessions,
  messageRow,
  resolveTarget,
  setApiRunner,
  setBoardFile,
  waitForIdle,
};

export default Plugin.define({
  id: 'oc-talk',
  async setup(ctx) {
    await ensureTools(ctx);
    return () => dropRegistration(locationKey(ctx));
  },
});
