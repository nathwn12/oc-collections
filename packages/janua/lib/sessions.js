
import { randomUUID } from 'node:crypto';
import { spawn as spawnProcess } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, extname, join } from 'node:path';
import { OutputRing } from './ring.js';
import { MatchRuntime, overlapTail } from './match-runtime.js';
import { stripAnsi, escapeSequenceEnd, incompleteEscapeStart } from './ansi.js';
import {
  ERROR_CODES,
  JanuaError,
  describeCause,
  invalidArgs,
  sessionNotFound,
} from './errors.js';

const require = createRequire(import.meta.url);

let ptyRuntime = null;

function loadPty() {
  if (ptyRuntime === null) ptyRuntime = require('@lydell/node-pty');
  return ptyRuntime;
}

export const DEFAULT_COLS = 80;
export const DEFAULT_ROWS = 24;
export const MAX_DIMENSION = 1000;
export const DEFAULT_MAX_SESSIONS = 32;
export const DEFAULT_MAX_BUFFER_BYTES = 1024 * 1024;
export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 200;

export const DEFAULT_RUN_TIMEOUT_MS = 120_000;
export const MAX_RUN_TIMEOUT_MS = 3_600_000;
export const MAX_RUN_BYTES = 1024 * 1024;
export const RUN_SLICE_MS = 250;
const RUN_READ_CHUNK = MAX_RUN_BYTES;

export const MAX_NAME_CHARS = 64;
export const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const MAX_SEQUENCE_OVERAGE_BYTES = 64 * 1024;

const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD';
const BATCH_EXTENSIONS = new Set(['.cmd', '.bat']);

function envInt(name, fallback) {
  const raw = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isInteger(raw) && raw > 0 ? raw : fallback;
}

export function mergeEnv(extra) {
  const env = { ...process.env };
  for (const [key, value] of Object.entries(extra ?? {})) {
    if (process.platform === 'win32') {
      const upper = key.toUpperCase();
      for (const existing of Object.keys(env)) {
        if (existing !== key && existing.toUpperCase() === upper) delete env[existing];
      }
    }
    env[key] = value;
  }
  return env;
}

function envValue(env, name) {
  if (env[name] !== undefined) return env[name];
  const key = Object.keys(env).find((candidate) => candidate.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
}

function onDiskName(directory, candidate) {
  const wanted = basename(candidate).toLowerCase();
  try {
    const actual = readdirSync(directory).find((entry) => entry.toLowerCase() === wanted);
    if (actual !== undefined) return join(directory, actual);
  } catch {
  }
  return candidate;
}

function findOnPath(command, env) {
  const pathValue = envValue(env, 'PATH');
  if (!pathValue) return null;
  const extensions = (envValue(env, 'PATHEXT') || DEFAULT_PATHEXT)
    .split(';')
    .map((entry) => entry.trim())
    .filter(Boolean);
  const lower = command.toLowerCase();
  const suffixes = extensions.some((entry) => lower.endsWith(entry.toLowerCase()))
    ? ['']
    : extensions;
  for (const entry of pathValue.split(';')) {
    const directory = entry.trim().replace(/^"(.*)"$/, '$1');
    if (!directory) continue;
    for (const suffix of suffixes) {
      const candidate = join(directory, `${command}${suffix}`);
      try {
        if (statSync(candidate).isFile()) return onDiskName(directory, candidate);
      } catch {
      }
    }
  }
  return null;
}

function quoteForCmd(value) {
  const text = String(value);
  if (text === '') return '""';
  if (!/[\s"&|<>^()]/.test(text)) return text;
  return `"${text.replace(/"/g, '""')}"`;
}

export function resolveSpawn(command, args, options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const direct = { file: command, args, viaShell: false, resolved: null };
  if (platform !== 'win32') return direct;
  if (/[\\/]/.test(command)) return direct;

  const resolved = findOnPath(command, env);
  if (!resolved) return direct;
  const extension = extname(resolved).toLowerCase();
  if (!BATCH_EXTENSIONS.has(extension)) {
    return { file: resolved, args, viaShell: false, resolved };
  }

  if (args.some((arg) => arg.includes('^'))) {
    throw invalidArgs(
      `${command} is a batch shim and an argument contains "^", which cmd consumes even inside quotes; `
      + 'run it through a cmd.exe session instead',
    );
  }
  const comspec = envValue(env, 'COMSPEC') || 'cmd.exe';
  const line = [quoteForCmd(resolved), ...args.map(quoteForCmd)].join(' ');
  return {
    file: comspec,
    args: `/d /s /c "${line}"`,
    viaShell: true,
    resolved,
  };
}

export const MAX_DESCRIPTION_CHARS = 200;
export const KILL_TIMEOUT_MS = 2000;
const KILL_POLL_MS = 50;

function resolveDescription(description, fallback) {
  if (description === undefined || description === null) return fallback;
  if (typeof description !== 'string') throw invalidArgs('description must be a string');
  const text = description.trim();
  if (text === '') throw invalidArgs('description must not be empty when given; omit it to use the title');
  if (text.length > MAX_DESCRIPTION_CHARS) {
    throw invalidArgs(
      `description must be at most ${MAX_DESCRIPTION_CHARS} characters, got ${text.length}`,
    );
  }
  return text;
}

function resolveCwd(cwd) {
  if (cwd === undefined || cwd === null || cwd === '') return process.cwd();
  if (typeof cwd !== 'string') throw invalidArgs('cwd must be a string');
  let stats;
  try {
    stats = statSync(cwd);
  } catch {
    throw invalidArgs(`cwd does not exist: ${cwd}`);
  }
  if (!stats.isDirectory()) throw invalidArgs(`cwd is not a directory: ${cwd}`);
  return cwd;
}

export function resolveName(name) {
  if (name === undefined || name === null) return null;
  if (typeof name !== 'string') throw invalidArgs('name must be a string');
  if (!NAME_PATTERN.test(name)) {
    throw invalidArgs(
      `name must be 1-${MAX_NAME_CHARS} characters matching ${NAME_PATTERN.source}`
      + ` (a letter or digit first, then letters, digits, ".", "_" or "-"), got ${describeCause(name)}`,
    );
  }
  return name;
}

function boolOption(name, value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw invalidArgs(`${name} must be a boolean`);
  return value;
}

function resolveRunTimeout(timeoutMs) {
  if (timeoutMs === undefined || timeoutMs === null) return DEFAULT_RUN_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_RUN_TIMEOUT_MS) {
    throw invalidArgs(
      `timeoutMs must be an integer between 1 and ${MAX_RUN_TIMEOUT_MS}, got ${describeCause(timeoutMs)}`,
    );
  }
  return timeoutMs;
}

function resolveRunMaxBytes(maxBytes) {
  if (maxBytes === undefined || maxBytes === null) return MAX_RUN_BYTES;
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_RUN_BYTES) {
    throw invalidArgs(
      `maxBytes must be an integer between 1 and ${MAX_RUN_BYTES}, got ${describeCause(maxBytes)}`,
    );
  }
  return maxBytes;
}

function shellPlan(command, env) {
  if (process.platform !== 'win32') {
    return { file: '/bin/sh', args: ['-c', command], viaShell: false, resolved: null };
  }
  const comspec = envValue(env, 'COMSPEC') || 'cmd.exe';
  return {
    file: comspec,
    args: `/d /s /c "${command}"`,
    viaShell: true,
    resolved: null,
  };
}

function takeUtf8Prefix(text, maxBytes) {
  if (maxBytes <= 0) return '';
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.length <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && (buffer[end] & 0xc0) === 0x80) end -= 1;
  return buffer.subarray(0, end).toString('utf8');
}

function resolveDimension(name, given, current) {
  if (given === undefined || given === null) return current;
  if (!Number.isInteger(given) || given < 1 || given > MAX_DIMENSION) {
    throw invalidArgs(`${name} must be an integer between 1 and ${MAX_DIMENSION}, got ${describeCause(given)}`);
  }
  return given;
}

function releasePtyInternals(term) {
  const worker = term?._agent?._conoutSocketWorker;
  if (worker && typeof worker.dispose === 'function') {
    try {
      worker.dispose();
    } catch {
    }
  }
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const TASKKILL_TIMEOUT_MS = 5_000;

function taskkillTree(pid, { spawn = spawnProcess, timeoutMs = TASKKILL_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    let child;
    const timer = setTimeout(() => {
      try {
        child?.kill();
      } catch {
      }
      finish({ status: null, stdout: '', stderr: 'taskkill timed out' });
    }, timeoutMs);
    try {
      child = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
      let stdout = '';
      let stderr = '';
      child.stdout?.setEncoding('utf8').on('data', (data) => { stdout += data; });
      child.stderr?.setEncoding('utf8').on('data', (data) => { stderr += data; });
      child.once('error', (error) => finish({ status: null, stdout, stderr: `${stderr}${error.message}` }));
      child.once('close', (status) => finish({ status, stdout, stderr }));
    } catch (error) {
      finish({ status: null, stdout: '', stderr: error.message });
    }
  });
}

async function terminate(term, signal, killTree = taskkillTree) {
  if (process.platform === 'win32') {
    if (!isProcessAlive(term.pid)) return true;
    const result = await killTree(term.pid);
    if (result.status === 0) return true;
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.toLowerCase();
    if (output.includes('not found') || output.includes('not running')) return true;
    term.kill();
    return false;
  }
  term.kill(signal ?? 'SIGTERM');
  return true;
}

async function killPipe(session, signal, killTree = taskkillTree) {
  const child = session.child;
  if (!Number.isInteger(child.pid) || child.pid <= 0) return true;
  if (process.platform === 'win32') {
    if (!isProcessAlive(child.pid)) return true;
    const result = await killTree(child.pid);
    if (result.status === 0) return true;
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.toLowerCase();
    if (output.includes('not found') || output.includes('not running')) return true;
    try {
      child.kill();
    } catch {
    }
    return false;
  }
  try {
    process.kill(-child.pid, signal ?? 'SIGTERM');
    return true;
  } catch {
  }
  try {
    child.kill(signal ?? 'SIGTERM');
    return false;
  } catch {
    return !isProcessAlive(child.pid);
  }
}

export const MAX_MATCH_PATTERN = 200;

async function waitForGone(isGone, timeoutMs, pollMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (isGone()) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => {
      setTimeout(resolve, pollMs);
    });
  }
}

function compileMatch(match) {
  if (match === undefined || match === null) return null;
  if (typeof match !== 'string') {
    throw invalidArgs('match must be a string holding a regular expression');
  }
  if (match === '') throw invalidArgs('match must not be empty');
  if (match.length > MAX_MATCH_PATTERN) {
    throw invalidArgs(`match must be at most ${MAX_MATCH_PATTERN} characters, got ${match.length}`);
  }
  try {
    return new RegExp(match);
  } catch (err) {
    throw invalidArgs(`match is not a valid regular expression: ${describeCause(err)}`);
  }
}

function flushResize(session) {
  const pending = session.pendingResize;
  session.pendingResize = null;
  if (!pending || session.exited) return;
  try {
    session.term.resize(pending.cols, pending.rows);
  } catch {
  }
}

function waitForChange(session, ms) {
  return new Promise((resolve) => {
    const done = () => {
      session.waiters.delete(done);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, Math.max(0, ms));
    session.waiters.add(done);
  });
}

export class SessionManager {
  #sessions = new Map();
  #maxSessions;
  #maxBufferBytes;
  #killTree;
  #matchRuntime;

  constructor(options = {}) {
    this.#maxSessions = options.maxSessions ?? envInt('JANUA_MAX_SESSIONS', DEFAULT_MAX_SESSIONS);
    this.#maxBufferBytes = options.maxBufferBytes
      ?? envInt('JANUA_MAX_BUFFER_BYTES', DEFAULT_MAX_BUFFER_BYTES);
    this.#killTree = options.killTree
      ?? ((pid) => taskkillTree(pid, options.taskkill ?? {}));
    this.#matchRuntime = new MatchRuntime({
      workerFactory: options.matchWorkerFactory,
      timeoutMs: options.matchTimeoutMs,
    });
  }

  get maxSessions() {
    return this.#maxSessions;
  }

  get maxBufferBytes() {
    return this.#maxBufferBytes;
  }

  spawn(input = {}) {
    const command = typeof input.command === 'string' ? input.command.trim() : '';
    if (!command) throw invalidArgs('command must be a non-empty string');
    if (input.args !== undefined && !Array.isArray(input.args)) {
      throw invalidArgs('args must be an array of strings');
    }
    const args = (input.args ?? []).map((arg) => String(arg));
    const cwd = resolveCwd(input.cwd);
    const name = resolveName(input.name);
    const reuse = boolOption('reuse', input.reuse) !== false;
    let stale = null;

    if (name !== null) {
      const existing = this.#byName(name);
      if (existing) {
        if (!existing.exited) {
          if (!reuse) {
            throw invalidArgs(
              `name_taken: "${name}" is already used by live session ${existing.sessionId}; `
              + 'kill it first or omit reuse:false',
            );
          }
          return {
            sessionId: existing.sessionId,
            pid: existing.pid,
            title: existing.title,
            name,
            reused: true,
          };
        }
        stale = existing;
      }
    }

    const title = (typeof input.title === 'string' && input.title.trim()) || basename(command) || command;
    const description = resolveDescription(input.description, title);
    const session = this.#create({
      command,
      args,
      cwd,
      name,
      env: input.env,
      cols: input.cols ?? DEFAULT_COLS,
      rows: input.rows ?? DEFAULT_ROWS,
      title,
      description,
    });
    if (stale) stale.name = null;
    return {
      sessionId: session.sessionId,
      pid: session.pid,
      title: session.title,
      name: session.name,
      reused: false,
    };
  }

  async run(input = {}) {
    const startedAt = Date.now();
    const command = typeof input.command === 'string' ? input.command.trim() : '';
    if (!command) throw invalidArgs('command must be a non-empty string');
    if (input.args !== undefined && !Array.isArray(input.args)) {
      throw invalidArgs('args must be an array of strings');
    }
    const args = (input.args ?? []).map((arg) => String(arg));
    const shell = boolOption('shell', input.shell) === true;
    if (shell && args.length > 0) {
      throw invalidArgs('with shell:true the whole command line goes in command; args must be empty');
    }
    const cwd = resolveCwd(input.cwd);
    const timeoutMs = resolveRunTimeout(input.timeoutMs);
    const maxBytes = resolveRunMaxBytes(input.maxBytes);
    const keepAnsi = boolOption('stripAnsi', input.stripAnsi) === false;
    const keep = boolOption('keep', input.keep) === true;
    const tty = boolOption('tty', input.tty) === true;
    if (input.stdin !== undefined && typeof input.stdin !== 'string') {
      throw invalidArgs('stdin must be a string');
    }
    const pattern = compileMatch(input.match);
    const name = resolveName(input.name);
    let stale = null;

    if (name !== null) {
      const existing = this.#byName(name);
      if (existing) {
        if (!existing.exited) {
          throw invalidArgs(
            `name_taken: "${name}" is already used by live session ${existing.sessionId}; `
            + 'run never reuses a live session, so pick another name or kill that one',
          );
        }
        stale = existing;
      }
    }

    const label = shell ? command.split(/\s+/)[0] : basename(command);
    const title = name ?? label ?? command;
    const description = `one-shot: ${label}`.slice(0, MAX_DESCRIPTION_CHARS);
    const sessionInput = {
      command,
      args,
      cwd,
      name,
      shell,
      env: input.env,
      cols: DEFAULT_COLS,
      rows: DEFAULT_ROWS,
      title,
      description,
    };
    const session = tty ? this.#create(sessionInput) : this.#createPipe(sessionInput);
    if (stale) stale.name = null;

    try {
      const hasStdin = typeof input.stdin === 'string' && input.stdin !== '';
      if (session.pipe) {
        try {
          if (hasStdin) session.stdin.write(input.stdin);
          if (!keep) session.stdin.end();
        } catch (err) {
          throw new JanuaError(
            ERROR_CODES.PTY_WRITE_FAILED,
            `could not write stdin to session ${session.sessionId}: ${describeCause(err)}`,
          );
        }
      } else if (hasStdin) {
        try {
          session.term.write(input.stdin);
        } catch (err) {
          throw new JanuaError(
            ERROR_CODES.PTY_WRITE_FAILED,
            `could not write stdin to session ${session.sessionId}: ${describeCause(err)}`,
          );
        }
      }

      const deadline = startedAt + timeoutMs;
      let cursor = session.ring.base;
      let data = '';
      let dataBytes = 0;
      let truncated = false;
      let dropped = 0;
      const overlapChars = pattern === null ? 0 : Math.max(0, pattern.source.length - 1);
      let tail = '';
      let matched = false;
      let timedOut = false;

      for (;;) {
        const remaining = deadline - Date.now();
        const waitMs = remaining > 0 ? Math.min(RUN_SLICE_MS, remaining) : 0;
        const reply = await this.read(session.sessionId, {
          cursor,
          maxBytes: RUN_READ_CHUNK,
          waitMs,
          stripAnsi: !keepAnsi,
        });
        cursor = reply.cursor;
        dropped += reply.dropped;
        if (reply.truncated) truncated = true;

        if (reply.data !== '') {
          const produced = Buffer.byteLength(reply.data, 'utf8');
          if (dataBytes < maxBytes) {
            const room = maxBytes - dataBytes;
            const piece = produced <= room ? reply.data : takeUtf8Prefix(reply.data, room);
            data += piece;
            dataBytes += Buffer.byteLength(piece, 'utf8');
            if (piece.length !== reply.data.length) truncated = true;
          } else {
            truncated = true;
          }
        }

        if (pattern !== null && reply.data !== '') {
          const candidate = tail + reply.data;
          if (await this.#matchRuntime.test(pattern.source, candidate)) {
            matched = true;
            break;
          }
          tail = overlapTail(candidate, overlapChars);
        }
        if (reply.exited) {
          if (cursor < session.ring.total) continue;
          break;
        }
        if (Date.now() >= deadline) {
          timedOut = true;
          break;
        }
      }

      if (session.spawnError) throw session.spawnError;

      if (!keep && (matched || timedOut)) {
        await this.kill(session.sessionId);
      }

      return {
        data,
        exitCode: session.exitCode,
        timedOut,
        matched: pattern === null ? true : matched,
        sessionId: session.sessionId,
        name: session.name,
        cursor,
        dropped,
        bytes: session.ring.total,
        truncated,
        durationMs: Date.now() - startedAt,
      };
    } catch (err) {
      if (!keep) {
        try {
          await this.kill(session.sessionId);
        } catch {
        }
      }
      throw err;
    }
  }

  #create(input) {
    this.#reserveSlot();

    const env = mergeEnv(input.env);
    const plan = input.shell
      ? shellPlan(input.command, env)
      : resolveSpawn(input.command, input.args, { env });
    const sessionId = randomUUID();

    let term;
    try {
      term = loadPty().spawn(plan.file, plan.args, {
        cols: input.cols,
        rows: input.rows,
        cwd: input.cwd,
        env,
      });
    } catch (err) {
      const target = plan.resolved ? `${input.command} (resolved to ${plan.resolved})` : input.command;
      throw new JanuaError(
        ERROR_CODES.SPAWN_FAILED,
        `could not start ${target}: ${describeCause(err)}`,
      );
    }

    const session = {
      sessionId,
      pipe: false,
      term,
      pid: term.pid,
      name: input.name ?? null,
      title: input.title,
      command: input.command,
      args: input.args,
      description: input.description,
      cwd: input.cwd,
      cols: input.cols,
      rows: input.rows,
      createdAt: new Date().toISOString(),
      exited: false,
      exitCode: null,
      ring: new OutputRing(this.#maxBufferBytes),
      waiters: new Set(),
      pendingResize: null,
      spawnError: null,
    };

    term.onData((chunk) => {
      if (session.pendingResize) flushResize(session);
      session.ring.append(chunk);
      this.#notify(session);
    });
    term.onExit(({ exitCode }) => {
      session.exited = true;
      session.exitCode = typeof exitCode === 'number' ? exitCode : null;
      releasePtyInternals(term);
      this.#notify(session);
    });

    this.#sessions.set(sessionId, session);
    return session;
  }

  #createPipe(input) {
    this.#reserveSlot();
    const env = mergeEnv(input.env);
    const sessionId = randomUUID();

    let child;
    let target = input.command;
    try {
      if (input.shell) {
        child = spawnProcess(input.command, {
          cwd: input.cwd,
          env,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          detached: process.platform !== 'win32',
          shell: true,
        });
      } else {
        const plan = resolveSpawn(input.command, input.args, { env });
        target = plan.resolved ? `${input.command} (resolved to ${plan.resolved})` : input.command;
        child = spawnProcess(
          plan.file,
          Array.isArray(plan.args) ? plan.args : [plan.args],
          {
            cwd: input.cwd,
            env,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
            detached: process.platform !== 'win32',
            windowsVerbatimArguments: plan.viaShell,
          },
        );
      }
    } catch (err) {
      throw new JanuaError(
        ERROR_CODES.SPAWN_FAILED,
        `could not start ${target}: ${describeCause(err)}`,
      );
    }

    const session = {
      sessionId,
      pipe: true,
      term: null,
      child,
      stdin: child.stdin,
      pid: child.pid,
      name: input.name ?? null,
      title: input.title,
      command: input.command,
      args: input.args,
      description: input.description,
      cwd: input.cwd,
      cols: 0,
      rows: 0,
      createdAt: new Date().toISOString(),
      exited: false,
      exitCode: null,
      ring: new OutputRing(this.#maxBufferBytes),
      waiters: new Set(),
      pendingResize: null,
      spawnError: null,
      stdinError: null,
    };

    const append = (chunk) => {
      session.ring.append(chunk);
      this.#notify(session);
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    child.stdin.on('error', (err) => {
      session.stdinError = err;
    });
    child.on('error', (err) => {
      session.spawnError = new JanuaError(
        ERROR_CODES.SPAWN_FAILED,
        `could not start ${target}: ${describeCause(err)}`,
      );
      session.exited = true;
      this.#notify(session);
    });
    child.on('exit', (code) => {
      session.exited = true;
      session.exitCode = typeof code === 'number' ? code : null;
      this.#notify(session);
    });
    child.on('close', (code) => {
      if (session.exited) {
        if (session.exitCode === null && typeof code === 'number') session.exitCode = code;
        return;
      }
      session.exited = true;
      session.exitCode = typeof code === 'number' ? code : null;
      this.#notify(session);
    });

    this.#sessions.set(sessionId, session);
    return session;
  }

  #reserveSlot() {
    this.#purgeExited();
    if (this.#sessions.size >= this.#maxSessions) {
      throw new JanuaError(
        ERROR_CODES.TOO_MANY_SESSIONS,
        `session limit reached (${this.#maxSessions}); kill a session with pty_kill before spawning another`,
      );
    }
  }

  write(sessionId, data, newline = true) {
    const session = this.#get(sessionId);
    if (typeof data !== 'string') throw invalidArgs('data must be a string');
    if (session.exited) {
      throw new JanuaError(
        ERROR_CODES.PTY_WRITE_FAILED,
        `session ${sessionId} has exited (exit code ${session.exitCode}); nothing is listening`,
      );
    }
    if (session.pipe) {
      if (session.stdin.destroyed || session.stdin.writableEnded) {
        throw new JanuaError(
          ERROR_CODES.PTY_WRITE_FAILED,
          `session ${sessionId} stdin is closed; nothing is listening`,
        );
      }
      try {
        session.stdin.write(newline ? `${data}\n` : data);
      } catch (err) {
        throw new JanuaError(
          ERROR_CODES.PTY_WRITE_FAILED,
          `write to session ${sessionId} failed: ${describeCause(err)}`,
        );
      }
      return { ok: true };
    }
    try {
      session.term.write(newline ? `${data}\r` : data);
    } catch (err) {
      throw new JanuaError(
        ERROR_CODES.PTY_WRITE_FAILED,
        `write to session ${sessionId} failed: ${describeCause(err)}`,
      );
    }
    return { ok: true };
  }

  resize(sessionId, input = {}) {
    const session = this.#get(sessionId);
    if (session.pipe) {
      throw new JanuaError(
        ERROR_CODES.PTY_RESIZE_FAILED,
        `session ${sessionId} runs with pipes and has no terminal to resize; `
        + 'rerun it with tty:true (or use pty_spawn) when it needs a PTY',
      );
    }
    if ((input.cols === undefined || input.cols === null)
      && (input.rows === undefined || input.rows === null)) {
      throw invalidArgs(
        `give cols, rows, or both: an omitted dimension keeps the current one, `
        + `but a resize with neither has nothing to apply (session is ${session.cols}x${session.rows})`,
      );
    }
    const cols = resolveDimension('cols', input.cols, session.cols);
    const rows = resolveDimension('rows', input.rows, session.rows);
    if (session.exited) {
      throw new JanuaError(
        ERROR_CODES.PTY_RESIZE_FAILED,
        `session ${sessionId} has exited (exit code ${session.exitCode}); there is no terminal left to resize`,
      );
    }
    try {
      if (session.term._isReady === false) {
        session.pendingResize = { cols, rows };
      } else {
        session.term.resize(cols, rows);
      }
    } catch (err) {
      throw new JanuaError(
        ERROR_CODES.PTY_RESIZE_FAILED,
        `resize of session ${sessionId} to ${cols}x${rows} failed: ${describeCause(err)}`,
      );
    }
    session.cols = cols;
    session.rows = rows;
    return { ok: true, cols, rows };
  }

  async read(sessionId, options = {}) {
    const session = this.#get(sessionId);
    const maxBytes = options.maxBytes ?? 8000;
    const waitMs = Math.min(Math.max(0, options.waitMs ?? 0), 10000);
    const requested = Number.isInteger(options.cursor) ? options.cursor : session.ring.base;
    if (requested < 0) throw invalidArgs('cursor must be a non-negative byte offset');

    const pattern = compileMatch(options.match);
    const raw = options.stripAnsi === false;
    const deadline = Date.now() + waitMs;
    for (;;) {
      while (session.ring.total <= requested && !session.exited && Date.now() < deadline) {
        await waitForChange(session, deadline - Date.now());
      }

      const reply = this.#readReply(session, requested, maxBytes, raw);
      const atDeadline = Date.now() >= deadline;
      const windowFullAtReply = reply.cursor < session.ring.total && !reply.incomplete;
      const matched = pattern === null
        ? true
        : await this.#matchRuntime.test(pattern.source, reply.data);
      const result = {
        data: reply.data,
        cursor: reply.cursor,
        exited: session.exited,
        exitCode: session.exitCode,
        dropped: reply.dropped,
        matched,
        incomplete: reply.incomplete === true,
        truncated: reply.truncated === true,
      };

      if (pattern !== null) {
        if (result.matched || result.exited || atDeadline || windowFullAtReply) return result;
        if (!reply.incomplete && session.ring.total > reply.cursor) continue;
        await waitForChange(session, deadline - Date.now());
        continue;
      }

      if (raw || result.data !== '' || (reply.cursor < session.ring.total && !reply.incomplete)
        || result.exited || atDeadline) {
        return result;
      }
      await waitForChange(session, deadline - Date.now());
    }
  }

  #readReply(session, from, maxBytes, raw) {
    const limit = Math.min(
      session.ring.total,
      from + maxBytes + MAX_SEQUENCE_OVERAGE_BYTES,
    );
    const atEnd = session.exited;
    let cursor = from;
    let data = '';
    let dropped = 0;
    let incomplete = false;
    let truncated = false;

    for (;;) {
      const room = limit - cursor;
      if (room <= 0) {
        return { data, cursor: Math.min(cursor, session.ring.total), dropped, incomplete, truncated };
      }
      const width = Math.min(maxBytes, room);
      if (!(width >= 1)) return { data, cursor, dropped, incomplete, truncated };
      let slice = session.ring.read(cursor, width, { atEnd });
      if (cursor === from) dropped = slice.dropped;
      let text = slice.data.toString('utf8');
      let heldBack = raw ? -1 : incompleteEscapeStart(text);

      if (!raw && heldBack === 0 && slice.end < session.ring.total) {
        let end = slice.end;
        let step = Math.max(16, end - cursor);
        while (end < limit) {
          end = Math.min(limit, end + step);
          step *= 2;
          slice = session.ring.read(cursor, end - cursor, { atEnd });
          text = slice.data.toString('utf8');
          const sequenceEnd = escapeSequenceEnd(text, 0);
          if (sequenceEnd !== -1) {
            const width = Buffer.byteLength(text.slice(0, sequenceEnd), 'utf8');
            slice = session.ring.read(cursor, width, { atEnd });
            text = slice.data.toString('utf8');
            break;
          }
        }
        heldBack = incompleteEscapeStart(text);
      }

      if (raw) {
        return {
          data: data + text,
          cursor: slice.end,
          dropped,
          incomplete: slice.incomplete,
          truncated: slice.truncated,
        };
      }

      if (session.exited) {
        const tail = incompleteEscapeStart(text);
        data += stripAnsi(text, { dropIncompleteTail: true });
        if (slice.truncated || tail !== -1) truncated = true;
        cursor = slice.end;
        if (data !== '' || cursor >= limit) return { data, cursor, dropped, incomplete, truncated };
        continue;
      }

      if (heldBack === -1) {
        data += stripAnsi(text);
        cursor = slice.end;
        incomplete = slice.incomplete;
        if (data !== '' || cursor >= limit || incomplete) {
          return { data, cursor, dropped, incomplete, truncated };
        }
        continue;
      }

      if (heldBack > 0) {
        const visible = text.slice(0, heldBack);
        const prefix = stripAnsi(visible);
        const nextCursor = slice.start + Buffer.byteLength(visible, 'utf8');
        if (data + prefix === '' && slice.end < session.ring.total) {
          cursor = nextCursor;
          continue;
        }
        return {
          data: data + prefix,
          cursor: nextCursor,
          dropped,
          incomplete: slice.incomplete || data + prefix === '',
          truncated,
        };
      }

      if (limit < session.ring.total) {
        data += stripAnsi(text);
        return { data, cursor: slice.end, dropped, incomplete, truncated };
      }

      if (heldBack === 0) {
        data += stripAnsi(text);
        return { data, cursor: slice.end, dropped, incomplete: false, truncated };
      }

      return { data, cursor, dropped, incomplete: true, truncated };
    }
  }

  async kill(sessionId, signal = 'SIGTERM') {
    const session = this.#get(sessionId);
    if (session.exited) {
      return { ok: true, exited: true, exitCode: session.exitCode, pid: session.pid };
    }
    try {
      session.treeTerminated = session.pipe
        ? await killPipe(session, signal, this.#killTree)
        : await terminate(session.term, signal, this.#killTree);
    } catch (err) {
      throw new JanuaError(
        ERROR_CODES.INTERNAL,
        `kill of session ${sessionId} failed: ${describeCause(err)}`,
      );
    }
    const gone = await waitForGone(
      () => session.exited || !isProcessAlive(session.pid),
      KILL_TIMEOUT_MS,
      KILL_POLL_MS,
    );
    if (gone) {
      if (session.treeTerminated === false) {
        return {
          ok: false,
          exited: true,
          exitCode: session.exitCode,
          pid: session.pid,
          error: `${ERROR_CODES.PTY_KILL_FAILED}: process ${session.pid} exited after the fallback, `
            + 'but termination of its descendant tree could not be confirmed',
        };
      }
      return { ok: true, exited: true, exitCode: session.exitCode, pid: session.pid };
    }
    const fallback = process.platform === 'win32'
      ? `kill it yourself with taskkill /pid ${session.pid} /T /F`
      : `send SIGKILL to ${session.pid} yourself`;
    return {
      ok: false,
      exited: false,
      exitCode: null,
      pid: session.pid,
      error: `${ERROR_CODES.PTY_KILL_FAILED}: process ${session.pid} is still alive `
        + `${KILL_TIMEOUT_MS} ms after the kill request; ${fallback}, or close it from its own UI`,
    };
  }

  list(options = {}) {
    const limit = options.limit ?? DEFAULT_LIST_LIMIT;
    const offset = options.offset ?? 0;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST_LIMIT) {
      throw invalidArgs(`limit must be an integer between 1 and ${MAX_LIST_LIMIT}`);
    }
    if (!Number.isInteger(offset) || offset < 0) {
      throw invalidArgs('offset must be an integer >= 0');
    }
    const all = [...this.#sessions.values()].map((session) => ({
      sessionId: session.sessionId,
      name: session.name ?? null,
      pid: session.pid,
      title: session.title,
      command: session.command,
      args: [...session.args],
      cwd: session.cwd,
      description: session.description,
      cols: session.cols,
      rows: session.rows,
      pipe: session.pipe === true,
      exited: session.exited,
      exitCode: session.exitCode,
      bytes: session.ring.total,
      createdAt: session.createdAt,
    }));
    const sessions = all.slice(offset, offset + limit);
    const nextOffset = offset + sessions.length < all.length ? offset + sessions.length : null;
    return { sessions, total: all.length, nextOffset };
  }

  async killAll() {
    const live = [...this.#sessions.values()].filter((session) => !session.exited);
    await Promise.allSettled(live.map((session) => this.kill(session.sessionId)));
  }

  #get(reference) {
    if (typeof reference !== 'string' || reference === '') {
      throw invalidArgs('sessionId must be a session id or a session name');
    }
    const direct = this.#sessions.get(reference);
    if (direct) return direct;
    const named = this.#byName(reference);
    if (named) return named;
    throw sessionNotFound(reference);
  }

  #byName(name) {
    for (const session of this.#sessions.values()) {
      if (session.name === name) return session;
    }
    return null;
  }

  #notify(session) {
    for (const waiter of [...session.waiters]) waiter();
  }

  #purgeExited() {
    if (this.#sessions.size < this.#maxSessions) return;
    for (const [id, session] of this.#sessions) {
      if (session.exited) this.#sessions.delete(id);
    }
  }
}
