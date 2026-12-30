import net from 'node:net';


const HEADER_BYTES = 8;
const MAX_PAYLOAD = 1024 * 1024;
const PIPE_SLOTS = 10;
const DEFAULT_MIN_INTERVAL_MS = 1000;
const MAX_INTERVAL_MS = 30000;
export const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15000;
const NO_PENDING = Symbol('no pending activity');
const TERMINAL_CLOSE_CODES = Object.freeze([4000, 4001, 4002, 4003, 4004]);

export const OP = Object.freeze({ HANDSHAKE: 0, FRAME: 1, CLOSE: 2, PING: 3, PONG: 4 });

function payloadText(payload) {
  if (typeof payload === 'string') return payload;
  if (payload === undefined || payload === null) return '';
  try {
    const text = JSON.stringify(payload);
    return typeof text === 'string' ? text : '';
  } catch {
    return '';
  }
}

export function encodeFrame(op, payload) {
  const bytes = Buffer.from(payloadText(payload), 'utf8');
  const frame = Buffer.allocUnsafe(HEADER_BYTES + bytes.length);
  frame.writeUInt32LE(op >>> 0, 0);
  frame.writeUInt32LE(bytes.length, 4);
  bytes.copy(frame, HEADER_BYTES);
  return frame;
}

export function createDecoder() {
  let buffered = Buffer.alloc(0);
  return {
    push(chunk) {
      const add = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk == null ? '' : String(chunk), 'utf8');
      buffered = buffered.length ? Buffer.concat([buffered, add]) : add;
      const frames = [];
      let at = 0;
      while (buffered.length - at >= HEADER_BYTES) {
        const op = buffered.readUInt32LE(at);
        const length = buffered.readUInt32LE(at + 4);
        if (length > MAX_PAYLOAD) {
          buffered = Buffer.alloc(0);
          throw new Error('frame payload length ' + length + ' exceeds the 1 MiB limit');
        }
        const total = HEADER_BYTES + length;
        if (buffered.length - at < total) break;
        const raw = buffered.toString('utf8', at + HEADER_BYTES, at + total);
        let json = null;
        if (raw.trim()) {
          try { json = JSON.parse(raw); } catch { json = null; }
        }
        frames.push({ op, json, raw });
        at += total;
      }
      if (at > 0) buffered = buffered.subarray(at);
      return frames;
    },
  };
}

export function handshakePayload(clientId) {
  return { v: 1, client_id: clientId == null ? '' : String(clientId) };
}

export function setActivityPayload({ pid, nonce, activity }) {
  const args = activity === undefined || activity === null ? { pid } : { pid, activity };
  return JSON.stringify({ cmd: 'SET_ACTIVITY', nonce: nonce == null ? '' : String(nonce), args });
}

function joinPath(base, leaf) {
  let root = String(base);
  while (root.endsWith('/')) root = root.slice(0, -1);
  return root + '/' + leaf;
}

export function pipeCandidates({ platform = process.platform, env = process.env } = {}) {
  const out = [];
  if (platform === 'win32') {
    const prefix = '\\\\?\\pipe\\discord-ipc-';
    for (let i = 0; i < PIPE_SLOTS; i++) out.push(prefix + i);
    return out;
  }
  const roots = [];
  for (const base of [env && env.XDG_RUNTIME_DIR, env && env.TMPDIR, env && env.TMP, '/tmp']) {
    if (typeof base === 'string' && base && !roots.includes(base)) roots.push(base);
  }
  const prefixes = [];
  for (const root of roots) {
    prefixes.push(root);
    prefixes.push(joinPath(root, 'app/com.discordapp.Discord'));
    prefixes.push(joinPath(root, 'snap.discord'));
  }
  for (const prefix of prefixes) {
    for (let i = 0; i < PIPE_SLOTS; i++) out.push(joinPath(prefix, 'discord-ipc-' + i));
  }
  return out;
}

function errorMessage(value) {
  if (value && typeof value === 'object') {
    if (typeof value.message === 'string' && value.message) return value.message;
    if (value.data && typeof value.data.message === 'string' && value.data.message) return value.data.message;
    if (typeof value.evt === 'string' && value.evt) return value.evt;
  }
  return value === undefined || value === null ? '' : String(value);
}

function closeError(frame) {
  const body = frame && frame.json && typeof frame.json === 'object' ? frame.json : null;
  if (!body || (body.code === undefined && typeof body.message !== 'string')) return null;
  const message = typeof body.message === 'string' ? body.message : '';
  return body.code === undefined ? { message } : { code: body.code, message };
}

function isTerminalRefusal(code) {
  const value = Number(code);
  return Number.isInteger(value) && TERMINAL_CLOSE_CODES.includes(value);
}

export function createClient({
  clientId,
  pid,
  connect = (target) => net.connect(target),
  now = Date.now,
  log = () => {},
  minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
  handshakeTimeoutMs = DEFAULT_HANDSHAKE_TIMEOUT_MS,
  setTimeout: schedule = globalThis.setTimeout,
  clearTimeout: cancel = globalThis.clearTimeout,
} = {}) {
  const paths = pipeCandidates();
  const givenMin = Number(minIntervalMs);
  const min = Math.min(Math.max(givenMin > 0 ? givenMin : DEFAULT_MIN_INTERVAL_MS, 1), MAX_INTERVAL_MS);
  const givenHandshake = Number(handshakeTimeoutMs);
  const handshakeMs = givenHandshake > 0 && Number.isFinite(givenHandshake)
    ? givenHandshake : DEFAULT_HANDSHAKE_TIMEOUT_MS;

  let status = 'stopped';
  let pipe = '';
  let attempts = 0;
  let reconnects = 0;
  let sent = 0;
  let lastError = null;
  let pending = NO_PENDING;
  let active = null;
  let timer = null;
  let handshakeTimer = null;
  let index = 0;
  let delay = min;
  let halt = false;
  let stopped = false;
  let backoffPending = false;
  let stopPromise = null;
  let currentFail = () => {};
  let currentAbort = () => {};

  function safeLog(...args) {
    try { log(...args); } catch {  }
  }

  function noteError(value) {
    const message = errorMessage(value) || 'unknown error';
    lastError = { message };
    safeLog('discord rpc:', message);
  }

  function clearHandshakeTimer() {
    if (handshakeTimer === null) return;
    try { cancel(handshakeTimer); } catch {  }
    handshakeTimer = null;
  }

  function abortActive() {
    clearHandshakeTimer();
    const socket = active;
    active = null;
    currentFail = () => {};
    currentAbort = () => {};
    if (!socket) return;
    try { socket.destroy(); } catch {  }
  }

  function send(socket, op, payload) {
    try {
      socket.write(encodeFrame(op, payload));
      sent++;
      return null;
    } catch (err) {
      noteError(err);
      return err;
    }
  }

  function publish(socket, activity) {
    try {
      return send(socket, OP.FRAME, setActivityPayload({ pid, nonce: String(now()), activity }));
    } catch (err) {
      noteError(err);
      return err;
    }
  }

  function enterBackoff() {
    if (stopped || status === 'refused' || backoffPending) return;
    backoffPending = true;
    halt = true;
    status = 'backoff';
    const wait = delay;
    delay = Math.min(delay * 2, MAX_INTERVAL_MS);
    reconnects++;
    try {
      timer = schedule(() => {
        timer = null;
        backoffPending = false;
        if (stopped) return;
        beginWalk();
      }, wait);
    } catch (err) {
      noteError(err);
      backoffPending = false;
      status = 'stopped';
    }
  }

  function handleFrame(frame, socket, fail) {
    if (frame.op === OP.PING) {
      const err = send(socket, OP.PONG, frame.raw);
      if (err) fail(err);
      return;
    }
    if (frame.op === OP.CLOSE) {
      halt = true;
      const error = closeError(frame);
      if (error && isTerminalRefusal(error.code)) {
        lastError = error;
        safeLog('discord rpc: refused on', pipe, error.code, error.message);
        status = 'refused';
        currentAbort();
        return;
      }
      if (error) {
        lastError = error;
        safeLog('discord rpc: close', error.code, error.message);
        fail(new Error(error.message || 'discord closed the pipe'), true);
      } else {
        fail(new Error('discord closed the pipe'));
      }
      return;
    }
    if (frame.op === OP.PONG) return;
    if (frame.op !== OP.FRAME || !frame.json || typeof frame.json !== 'object') return;
    if (frame.json.evt === 'READY') {
      clearHandshakeTimer();
      delay = min;
      status = 'ready';
      halt = true;
      safeLog('discord rpc: ready on', pipe);
      if (pending !== NO_PENDING) {
        const activity = pending;
        pending = NO_PENDING;
        const err = publish(socket, activity);
        if (err) fail(err);
      }
      return;
    }
    if (frame.json.evt === 'ERROR') {
      noteError(frame.json);
      halt = true;
      fail(frame.json);
    }
  }

  function walk() {
    if (stopped || halt || index >= paths.length) {
      if (!stopped && index >= paths.length && !halt) enterBackoff();
      return;
    }
    const target = paths[index++];
    attempts++;
    const decoder = createDecoder();
    let socket;
    try {
      socket = connect(target);
    } catch (err) {
      noteError(err);
      walk();
      return;
    }
    if (!socket || typeof socket.on !== 'function' || typeof socket.write !== 'function') {
      noteError(new Error('connect returned no usable socket'));
      walk();
      return;
    }
    active = socket;
    let done = false;

    function fail(err, alreadyNoted = false) {
      if (done) return;
      done = true;
      if (!alreadyNoted) noteError(err);
      abortActive();
      if (stopped) return;
      if (status === 'connecting' && !halt) walk();
      else enterBackoff();
    }
    currentFail = fail;

    function stopAttempt() {
      if (done) return;
      done = true;
      abortActive();
    }
    currentAbort = stopAttempt;

    clearHandshakeTimer();
    try {
      handshakeTimer = schedule(() => {
        handshakeTimer = null;
        fail(new Error('handshake timed out after ' + handshakeMs + 'ms'));
      }, handshakeMs);
    } catch (err) { noteError(err); }

    function onConnect() {
      try {
        if (done || stopped || halt) return;
        pipe = target;
        const err = send(socket, OP.HANDSHAKE, handshakePayload(clientId));
        if (err) fail(err);
      } catch (err) { noteError(err); }
    }
    function onData(chunk) {
      try {
        if (done || stopped) return;
        const frames = decoder.push(chunk);
        for (const frame of frames) {
          if (done) break;
          handleFrame(frame, socket, fail);
        }
      } catch (err) { fail(err); }
    }
    function onError(err) { fail(err || new Error('socket error')); }
    function onClose() { fail(new Error('socket closed')); }

    try {
      socket.on('connect', onConnect);
      socket.on('data', onData);
      socket.on('error', onError);
      socket.on('close', onClose);
    } catch (err) {
      fail(err);
    }
  }

  function beginWalk() {
    if (stopped) return;
    halt = false;
    backoffPending = false;
    index = 0;
    pipe = '';
    status = 'connecting';
    walk();
  }

  return {
    start() {
      try {
        if (status !== 'stopped' && status !== 'refused') return;
        stopped = false;
        halt = false;
        backoffPending = false;
        attempts = 0;
        reconnects = 0;
        lastError = null;
        delay = min;
        stopPromise = null;
        beginWalk();
      } catch (err) { noteError(err); }
    },

    stop() {
      try {
        stopped = true;
        halt = true;
        clearHandshakeTimer();
        if (timer !== null) {
          try { cancel(timer); } catch {  }
          timer = null;
        }
        status = 'stopped';
        const socket = active;
        active = null;
        currentFail = () => {};
        currentAbort = () => {};
        if (!socket) {
          if (!stopPromise) stopPromise = Promise.resolve();
          return stopPromise;
        }
        if (!stopPromise) {
          stopPromise = new Promise((resolve) => {
            let resolved = false;
            function done() {
              if (resolved) return;
              resolved = true;
              try { socket.removeListener('close', done); } catch {  }
              resolve();
            }
            try { socket.once('close', done); } catch { done(); return; }
            if (socket.destroyed || socket.closed) done();
            else {
              try { socket.destroy(); } catch { done(); }
            }
          });
        }
        return stopPromise;
      } catch (err) {
        noteError(err);
        return Promise.resolve();
      }
    },

    setActivity(activity) {
      try {
        if (status === 'ready' && active) {
          const err = publish(active, activity);
          if (err) currentFail(err);
          return;
        }
        pending = activity;
      } catch (err) { noteError(err); }
    },

    clearActivity() {
      try { this.setActivity(null); } catch (err) { noteError(err); }
    },

    state() {
      return {
        status,
        pipe,
        attempts,
        reconnects,
        sent,
        lastError: lastError ? { ...lastError } : null,
      };
    },
  };
}
