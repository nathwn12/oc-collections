// The stable epoch behind timestamps.start.
//
// OpenCode re-evaluates a plugin on /reload, so a per-load Date.now() restarts
// the Discord timer from zero. Discord draws elapsed time from the epoch second
// we send, so re-sending the same epoch keeps the card's clock running. The
// epoch is resolved once at setup, from a persisted record only when it is
// fresh and was written by this host process (a /reload keeps the pid, a real
// restart does not); otherwise it comes from the host process start time.
// Resolution never uses a bare per-load now. Every dependency is injectable,
// so the whole decision is provable offline without touching the real state
// file. Host storage reads are bounded by DEFAULT_STORAGE_TIMEOUT_MS.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A fresh record is trusted for half a day, but only from this host process.
// Older means the machine slept or the app was closed long ago, and a record
// from another pid belongs to a previous service instance: both re-derive the
// clock from uptime.
export const OPENED_AT_MAX_AGE_MS = 12 * 60 * 60 * 1000;

// ctx.storage is keyed and scoped to the plugin; the raw state file remains a
// fallback for hosts that expose no storage context.
export const DEFAULT_STORAGE_KEY = 'discord-rpc';

// A host store is an RPC: a get that never settles must not hold setup hostage.
export const DEFAULT_STORAGE_TIMEOUT_MS = 1000;

// The host state home used elsewhere in this repo is ~/.local/state/opencode
// (oc-talk publishes service.json there). Reuse it; do not invent a new root.
export function defaultStateFile() {
  return path.join(os.homedir(), '.local', 'state', 'opencode', 'discord-rpc.json');
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function usableRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && finite(value.openedAt);
}

function readRecord(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    // Missing, corrupt or unreadable: all the same answer to the resolver.
    return null;
  }
}

function writeRecord(file, record) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(record), 'utf8');
    // Atomic replace: a crash mid-write must leave the previous record intact.
    fs.renameSync(temporary, file);
  } catch {
    // Persistence is best effort. An unwritable state home never blocks setup.
  }
}

/**
 * Resolve the epoch that anchors timestamps.start.
 * @param {{now?: () => number, uptime?: () => number, pid?: number,
 *   stateFile?: string, read?: (file: string) => any,
 *   write?: (file: string, record: object) => void,
 *   trace?: (message: string) => void}} [options]
 * @returns {number} epoch ms; may be non-finite when every clock source is
 *   broken, in which case presence.mjs omits the timestamps key.
 */
export function resolveOpenedAt(options = {}) {
  const cfg = options && typeof options === 'object' ? options : {};
  const now = typeof cfg.now === 'function' ? cfg.now : Date.now;
  const uptime = typeof cfg.uptime === 'function' ? cfg.uptime : () => process.uptime();
  const hostPid = finite(cfg.pid) ? cfg.pid : process.pid;
  const stateFile = typeof cfg.stateFile === 'string' && cfg.stateFile
    ? cfg.stateFile : defaultStateFile();
  const read = typeof cfg.read === 'function' ? cfg.read : readRecord;
  const write = typeof cfg.write === 'function' ? cfg.write : writeRecord;
  const trace = typeof cfg.trace === 'function' ? cfg.trace : () => {};

  const at = now();
  let record = null;
  try { record = read(stateFile); } catch { record = null; }

  const stored = record && record.openedAt;
  const storedPid = record && record.hostPid;
  const age = finite(stored) && finite(at) ? at - stored : NaN;
  // A record only belongs to this service instance when it names the same
  // host pid: a real restart (new pid) restarts the clock, a soft /reload
  // keeps the pid and still reuses the epoch. An incomplete or corrupt record
  // cannot prove the same host, so it re-derives from uptime like a stale one.
  const sameHost = finite(storedPid) && storedPid === hostPid;
  let openedAt;
  let source;
  if (sameHost && age >= 0 && age <= OPENED_AT_MAX_AGE_MS) {
    // NaN and a future timestamp both fail this comparison, so a broken
    // clock or a hostile record re-derives instead.
    openedAt = stored;
    source = 'persisted record';
  } else {
    openedAt = at - Math.round(uptime() * 1000);
    source = 'host uptime';
  }

  if (finite(openedAt)) {
    try {
      // On reuse this refreshes hostPid/updatedAt while keeping the epoch; on
      // re-derive it writes the new epoch. Either way it happens once, here.
      write(stateFile, { openedAt, hostPid, updatedAt: at });
    } catch { /* best effort: never throw into the host */ }
  }
  try {
    trace('presence clock from ' + source);
  } catch { /* best effort: a broken logger never blocks setup */ }
  return openedAt;
}

/**
 * Resolve the epoch through ctx.storage when the host provides it. A storage
 * record wins; an empty store migrates a usable raw record once. The sync
 * resolver keeps its contract: get is raced against a finite deadline, so a
 * hung store is treated as empty, and write/remove are best effort.
 * @param {{storage?: {get?: Function, set?: Function, remove?: Function},
 *   storageKey?: string, storageTimeoutMs?: number, read?: (file: string) => any,
 *   write?: (file: string, record: object) => void, [key: string]: any}} [options]
 * @returns {Promise<number>}
 */
export async function resolveOpenedAtWithStorage(options = {}) {
  const cfg = options && typeof options === 'object' ? options : {};
  const storage = cfg.storage;
  if (!storage || typeof storage.get !== 'function') return resolveOpenedAt(cfg);

  const trace = typeof cfg.trace === 'function' ? cfg.trace : () => {};
  function noteStorageFailure(op, err) {
    try { trace('epoch storage ' + op + ' failed: ' + (err && err.message ? err.message : String(err))); } catch { /* a broken logger never blocks setup */ }
  }
  function runBestEffort(op, run) {
    try { Promise.resolve(run()).catch((err) => noteStorageFailure(op, err)); }
    catch (err) { noteStorageFailure(op, err); }
  }
  const key = typeof cfg.storageKey === 'string' && cfg.storageKey
    ? cfg.storageKey : DEFAULT_STORAGE_KEY;
  const timeoutMs = finite(cfg.storageTimeoutMs) && cfg.storageTimeoutMs > 0
    ? cfg.storageTimeoutMs : DEFAULT_STORAGE_TIMEOUT_MS;
  const stateFile = typeof cfg.stateFile === 'string' && cfg.stateFile
    ? cfg.stateFile : defaultStateFile();
  let record = null;
  let timer;
  const expired = new Promise((resolve) => {
    timer = setTimeout(() => resolve(undefined), timeoutMs);
  });
  try {
    const value = await Promise.race([
      Promise.resolve().then(() => storage.get(key)),
      expired,
    ]);
    if (usableRecord(value)) record = value;
  } catch { /* an unreadable store is the same as an empty one */ }
  finally { clearTimeout(timer); }

  if (!record) {
    let raw = null;
    try {
      raw = typeof cfg.read === 'function' ? cfg.read(stateFile) : readRecord(stateFile);
    } catch { /* an unreadable raw file is the same as a missing one */ }
    if (usableRecord(raw)) {
      record = raw;
      if (typeof storage.set === 'function') {
        // One-time upgrade: the old raw epoch becomes the storage record so a
        // later /reload finds it there without touching the state file again.
        runBestEffort('set', () => storage.set(key, raw));
      }
    }
  }

  const hasStorageSet = typeof storage.set === 'function';
  const hasInjectedWrite = typeof cfg.write === 'function';
  // Storage must never go stale just because a raw writer was also injected.
  const write = hasStorageSet || hasInjectedWrite
    ? (_file, value) => {
        if (hasStorageSet) {
          runBestEffort('set', () => storage.set(key, value));
        }
        if (hasInjectedWrite) {
          runBestEffort('write', () => cfg.write(_file, value));
        }
      }
    : writeRecord;
  const openedAt = resolveOpenedAt({ ...cfg, read: () => record, write });
  if (!finite(openedAt) && typeof storage.remove === 'function') {
    // A broken clock must not leave an unusable record behind.
    runBestEffort('remove', () => storage.remove(key));
  }
  return openedAt;
}

export const OPENED_AT_MEMORY_KEY = Symbol.for('oc-discord-rpc.openedAt.v1');

export function resolveOpenedAtMemory(options = {}) {
  const cfg = options && typeof options === 'object' ? options : {};
  const now = typeof cfg.now === 'function' ? cfg.now : Date.now;
  const uptime = typeof cfg.uptime === 'function' ? cfg.uptime : () => process.uptime();
  const hostPid = finite(cfg.pid) ? cfg.pid : process.pid;
  const stateFile = typeof cfg.stateFile === 'string' && cfg.stateFile
    ? cfg.stateFile : defaultStateFile();
  const write = typeof cfg.write === 'function' ? cfg.write : writeRecord;
  const trace = typeof cfg.trace === 'function' ? cfg.trace : () => {};
  const holder = cfg.memoryStore && typeof cfg.memoryStore === 'object'
    ? cfg.memoryStore
    : (globalThis[OPENED_AT_MEMORY_KEY] ??= {});
  const at = now();
  let openedAt;
  let source;
  if (finite(holder.openedAt)) {
    openedAt = holder.openedAt;
    source = 'process memory';
  } else {
    openedAt = at - Math.round(uptime() * 1000);
    source = 'host uptime';
  }
  if (finite(openedAt)) {
    holder.openedAt = openedAt;
    holder.pid = hostPid;
    try {
      write(stateFile, { openedAt, hostPid, updatedAt: at, source });
    } catch { /* mirror is best effort: never throw into the host */ }
  }
  try {
    trace('presence clock from ' + source);
  } catch { /* best effort: a broken logger never blocks setup */ }
  return openedAt;
}
