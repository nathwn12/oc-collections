// The stable epoch behind timestamps.start.
//
// OpenCode re-evaluates a plugin on /reload, so a per-load Date.now() restarts
// the Discord timer from zero. Discord draws elapsed time from the epoch second
// we send, so re-sending the same epoch keeps the card's clock running. The
// epoch is resolved once at setup, from a persisted record when it is fresh and
// from the host process start time otherwise; resolution never uses a bare
// per-load now. Every dependency is injectable, so the whole decision is
// provable offline without touching the real state file.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A fresh record is trusted for half a day. Older means the machine slept or
// the app was closed long ago, so the clock is re-derived from uptime.
export const OPENED_AT_MAX_AGE_MS = 12 * 60 * 60 * 1000;

// The host state home used elsewhere in this repo is ~/.local/state/opencode
// (oc-talk publishes service.json there). Reuse it; do not invent a new root.
export function defaultStateFile() {
  return path.join(os.homedir(), '.local', 'state', 'opencode', 'discord-rpc.json');
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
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
  const age = finite(stored) && finite(at) ? at - stored : NaN;
  let openedAt;
  let source;
  if (age <= OPENED_AT_MAX_AGE_MS) {
    // NaN fails this comparison, so a broken clock re-derives instead.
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
  trace('presence clock from ' + source);
  return openedAt;
}
