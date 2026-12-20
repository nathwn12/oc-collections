
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const OPENED_AT_MAX_AGE_MS = 12 * 60 * 60 * 1000;

export const DEFAULT_STORAGE_KEY = 'discord-rpc';

export const DEFAULT_STORAGE_TIMEOUT_MS = 1000;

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
    return null;
  }
}

function writeRecord(file, record) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(record), 'utf8');
    fs.renameSync(temporary, file);
  } catch {
  }
}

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
  const sameHost = finite(storedPid) && storedPid === hostPid;
  let openedAt;
  let source;
  if (sameHost && age >= 0 && age <= OPENED_AT_MAX_AGE_MS) {
    openedAt = stored;
    source = 'persisted record';
  } else {
    openedAt = at - Math.round(uptime() * 1000);
    source = 'host uptime';
  }

  if (finite(openedAt)) {
    try {
      write(stateFile, { openedAt, hostPid, updatedAt: at });
    } catch {  }
  }
  try {
    trace('presence clock from ' + source);
  } catch {  }
  return openedAt;
}

export async function resolveOpenedAtWithStorage(options = {}) {
  const cfg = options && typeof options === 'object' ? options : {};
  const storage = cfg.storage;
  if (!storage || typeof storage.get !== 'function') return resolveOpenedAt(cfg);

  const trace = typeof cfg.trace === 'function' ? cfg.trace : () => {};
  function noteStorageFailure(op, err) {
    try { trace('epoch storage ' + op + ' failed: ' + (err && err.message ? err.message : String(err))); } catch {  }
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
  } catch {  }
  finally { clearTimeout(timer); }

  if (!record) {
    let raw = null;
    try {
      raw = typeof cfg.read === 'function' ? cfg.read(stateFile) : readRecord(stateFile);
    } catch {  }
    if (usableRecord(raw)) {
      record = raw;
      if (typeof storage.set === 'function') {
        runBestEffort('set', () => storage.set(key, raw));
      }
    }
  }

  const hasStorageSet = typeof storage.set === 'function';
  const hasInjectedWrite = typeof cfg.write === 'function';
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
    } catch {  }
  }
  try {
    trace('presence clock from ' + source);
  } catch {  }
  return openedAt;
}
