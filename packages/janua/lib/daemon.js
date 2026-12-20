
import { createRequire } from 'node:module';
import { connect as netConnect, createServer } from 'node:net';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  ERROR_CODES,
  JanuaError,
  describeCause,
  invalidArgs,
  sessionNotFound,
} from './errors.js';
import { SessionManager } from './sessions.js';
import { resolveHome } from './upgrade.js';

const require = createRequire(import.meta.url);
const { version: PACKAGE_VERSION } = require('../package.json');

export const PROTOCOL_VERSION = 1;

const DEFAULT_CONNECT_TIMEOUT_MS = 5000;
const DEFAULT_PROBE_TIMEOUT_MS = 1000;

function daemonFailed(message) {
  return new JanuaError(ERROR_CODES.DAEMON_FAILED, message);
}

function daemonNotRunning(endpoint) {
  return new JanuaError(
    ERROR_CODES.DAEMON_NOT_RUNNING,
    `no janua daemon is listening on ${endpoint}; start one with \`janua serve\``,
  );
}

function versionSkew(daemonProtocol, clientProtocol) {
  return new JanuaError(
    ERROR_CODES.VERSION_SKEW,
    `daemon protocol ${daemonProtocol} does not match client protocol ${clientProtocol}; `
    + 'stop the daemon with `janua stop` and start it again with `janua serve`',
  );
}

function homeHash(home) {
  let hash = 5381;
  for (const char of String(home)) {
    hash = ((hash * 33) ^ char.codePointAt(0)) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function defaultEndpoint(home = resolveHome(), platform = process.platform) {
  if (platform === 'win32') return `\\\\.\\pipe\\janua-${homeHash(home)}`;
  return join(home, 'daemon.sock');
}

export async function probeDaemon(endpoint, options = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (live) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(live);
    };
    const socket = netConnect(endpoint);
    const timer = setTimeout(() => {
      socket.destroy();
      finish(false);
    }, timeoutMs);
    socket.once('connect', () => {
      socket.end();
      finish(true);
    });
    socket.once('error', () => finish(false));
  });
}

function findSession(manager, reference) {
  const pageSize = 200;
  for (let offset = 0; ; offset += pageSize) {
    const page = manager.list({ limit: pageSize, offset });
    const found = page.sessions.find(
      (session) => session.sessionId === reference || session.name === reference,
    );
    if (found) return found;
    if (page.nextOffset === null) return null;
  }
}

async function attachSession(manager, payload) {
  const reference = payload.sessionId ?? payload.name;
  if (typeof reference !== 'string' || reference === '') {
    throw invalidArgs('attach needs a sessionId or name');
  }
  const session = findSession(manager, reference);
  if (!session) throw sessionNotFound(reference);
  const read = await manager.read(reference, {
    cursor: payload.cursor ?? 0,
    maxBytes: payload.maxBytes ?? 65536,
    waitMs: payload.waitMs ?? 0,
    match: payload.match,
    stripAnsi: payload.stripAnsi ?? false,
  });
  return { session, ...read };
}

function createDispatcher({ manager, endpoint, version, protocolVersion, onShutdown }) {
  return async function dispatch(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw invalidArgs('request must be a JSON object');
    }
    if (payload.protocolVersion !== undefined && payload.protocolVersion !== protocolVersion) {
      throw versionSkew(protocolVersion, payload.protocolVersion);
    }
    switch (payload.op) {
      case 'ping':
        return {
          version,
          protocolVersion,
          pid: process.pid,
          endpoint,
          sessions: manager.list().total,
        };
      case 'list':
        return manager.list({ limit: payload.limit, offset: payload.offset });
      case 'spawn':
        return manager.spawn({
          command: payload.command,
          args: payload.args,
          cwd: payload.cwd,
          env: payload.env,
          cols: payload.cols,
          rows: payload.rows,
          title: payload.title,
          description: payload.description,
          name: payload.name,
          reuse: payload.reuse,
        });
      case 'read':
        return manager.read(payload.sessionId, {
          cursor: payload.cursor,
          maxBytes: payload.maxBytes,
          waitMs: payload.waitMs,
          match: payload.match,
          stripAnsi: payload.stripAnsi,
        });
      case 'write':
        return manager.write(payload.sessionId, payload.data, payload.newline ?? true);
      case 'kill':
        return manager.kill(payload.sessionId, payload.signal ?? 'SIGTERM');
      case 'attach':
        return attachSession(manager, payload);
      case 'shutdown':
        onShutdown();
        return { ok: true, stopping: true };
      default:
        throw invalidArgs(`unknown daemon op "${payload.op}"`);
    }
  };
}

function errorReply(id, err) {
  const code = err instanceof JanuaError ? err.code : ERROR_CODES.INTERNAL;
  const message = err instanceof JanuaError ? err.message : describeCause(err);
  return { id, ok: false, error: { code, message } };
}

export async function startDaemon(options = {}) {
  const manager = options.manager ?? new SessionManager();
  const home = options.home ?? resolveHome();
  const platform = options.platform ?? process.platform;
  const isWindows = platform === 'win32';
  const endpoint = options.endpoint ?? defaultEndpoint(home, platform);
  const version = options.version ?? PACKAGE_VERSION;
  const protocolVersion = options.protocolVersion ?? PROTOCOL_VERSION;

  if (!isWindows) mkdirSync(dirname(endpoint), { recursive: true });

  if (await probeDaemon(endpoint, { timeoutMs: options.probeTimeoutMs })) {
    throw new JanuaError(
      ERROR_CODES.DAEMON_ALREADY_RUNNING,
      `a janua daemon is already listening on ${endpoint}; `
      + 'stop it with `janua stop` or pass a different --endpoint',
    );
  }
  if (!isWindows && existsSync(endpoint)) {
    rmSync(endpoint, { force: true });
  }

  const state = { shuttingDown: false };
  const sockets = new Set();
  let handle;
  const dispatch = createDispatcher({
    manager,
    endpoint,
    version,
    protocolVersion,
    onShutdown: () => {
      state.shuttingDown = true;
    },
  });

  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.setEncoding('utf8');
    let buffer = '';
    let chain = Promise.resolve();
    const serveLine = async (line) => {
      let payload;
      try {
        payload = JSON.parse(line);
      } catch {
        socket.write(`${JSON.stringify(errorReply(null, invalidArgs('request is not valid JSON')))}\n`);
        return;
      }
      const id = payload && typeof payload === 'object' ? payload.id ?? null : null;
      let reply;
      try {
        reply = { id, ok: true, result: await dispatch(payload) };
      } catch (err) {
        reply = errorReply(id, err);
      }
      if (state.shuttingDown) {
        socket.write(`${JSON.stringify(reply)}\n`, () => {
          socket.end();
          void handle.close();
        });
        return;
      }
      socket.write(`${JSON.stringify(reply)}\n`);
    };
    socket.on('data', (chunk) => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (line.trim() === '') continue;
        chain = chain.then(() => serveLine(line)).catch(() => {});
      }
    });
  });

  let closing = null;
  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });
  handle = {
    endpoint,
    manager,
    version,
    protocolVersion,
    done,
    close() {
      if (closing) return closing;
      closing = (async () => {
        for (const socket of sockets) socket.destroy();
        await new Promise((resolve) => {
          if (!server.listening) return resolve();
          server.close(() => resolve());
        });
        await manager.killAll().catch(() => {});
        if (!isWindows && existsSync(endpoint)) {
          try {
            rmSync(endpoint, { force: true });
          } catch {
          }
        }
        resolveDone();
      })();
      return closing;
    },
  };

  await new Promise((resolve, reject) => {
    server.once('error', (err) => {
      if (err && err.code === 'EADDRINUSE') {
        reject(new JanuaError(
          ERROR_CODES.DAEMON_ALREADY_RUNNING,
          `a janua daemon is already listening on ${endpoint}; `
          + 'stop it with `janua stop` or pass a different --endpoint',
        ));
        return;
      }
      reject(daemonFailed(`cannot listen on ${endpoint}: ${describeCause(err)}`));
    });
    server.listen(endpoint, () => resolve());
  });

  return handle;
}

function connectSocket(endpoint, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const socket = netConnect(endpoint);
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(daemonFailed(`timed out connecting to the janua daemon on ${endpoint}`));
    }, timeoutMs);
    socket.once('connect', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err && (err.code === 'ENOENT' || err.code === 'ECONNREFUSED')) {
        reject(daemonNotRunning(endpoint));
        return;
      }
      reject(daemonFailed(`cannot connect to the janua daemon on ${endpoint}: ${describeCause(err)}`));
    });
  });
}

function makeClient(socket, endpoint, protocolVersion) {
  let nextId = 0;
  let buffer = '';
  let closed = false;
  const pending = new Map();

  const failAll = (err) => {
    for (const entry of pending.values()) entry.reject(err);
    pending.clear();
  };

  socket.setEncoding('utf8');
  socket.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (line.trim() === '') continue;
      let reply;
      try {
        reply = JSON.parse(line);
      } catch {
        continue;
      }
      const entry = pending.get(reply.id);
      if (!entry) continue;
      pending.delete(reply.id);
      if (reply.ok) {
        entry.resolve(reply.result);
      } else {
        const code = reply.error?.code ?? ERROR_CODES.INTERNAL;
        const message = reply.error?.message ?? 'daemon request failed';
        entry.reject(new JanuaError(code, message));
      }
    }
  });
  socket.on('error', (err) => {
    if (closed) return;
    failAll(daemonFailed(`connection to the janua daemon on ${endpoint} failed: ${describeCause(err)}`));
  });
  socket.on('close', () => {
    closed = true;
    failAll(daemonFailed(`connection to the janua daemon on ${endpoint} closed`));
  });

  return {
    endpoint,
    info: null,
    call(op, args = {}) {
      if (closed) {
        return Promise.reject(daemonFailed(`connection to the janua daemon on ${endpoint} is closed`));
      }
      const id = ++nextId;
      const payload = { id, op, protocolVersion, ...args };
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        socket.write(`${JSON.stringify(payload)}\n`, (err) => {
          if (!err) return;
          pending.delete(id);
          reject(daemonFailed(`cannot write to the janua daemon on ${endpoint}: ${describeCause(err)}`));
        });
      });
    },
    close() {
      closed = true;
      socket.end();
      socket.destroy();
    },
  };
}

export async function connectDaemon(endpoint, options = {}) {
  const resolved = endpoint ?? defaultEndpoint(options.home, options.platform);
  const protocolVersion = options.protocolVersion ?? PROTOCOL_VERSION;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const socket = await connectSocket(resolved, timeoutMs);
  const client = makeClient(socket, resolved, protocolVersion);
  try {
    const info = await client.call('ping');
    if (info.protocolVersion !== protocolVersion) {
      client.close();
      throw versionSkew(info.protocolVersion, protocolVersion);
    }
    client.info = info;
    return client;
  } catch (err) {
    client.close();
    throw err;
  }
}

