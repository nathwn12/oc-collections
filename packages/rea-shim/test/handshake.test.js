'use strict';
//
// Spawned-binary MCP passthrough proof for the restored thin shim.
//
// The shim speaks no JSON-RPC of its own: it resolves the official pinned
// rea-agents dependency with npx at run time and hands stdio to the child.
// These tests drive the REAL CLI through initialize/tools/list with a stub
// npx first on PATH, so nothing is downloaded and no target is analyzed.
// Asserted: stdout purity, byte-identical passthrough, exit/status forwarding,
// a read-only --doctor, and no Craft Anything behavior in active sources.
//

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const PACKAGE_DIR = path.join(__dirname, '..');
const BIN = path.join(PACKAGE_DIR, 'bin', 'rea-shim.js');
const FIXTURES = path.join(__dirname, 'fixtures');
const PIN = '7.1.0';
const PROTOCOL_VERSION = '2025-06-18';
const TIMEOUT_MS = 15000;
const WINDOWS = process.platform === 'win32';
const START = WINDOWS
  ? /starting upstream: cmd\.exe \/d \/c npx -y rea-agents@7\.1\.0 mcp/
  : /starting upstream: npx -y rea-agents@7\.1\.0 mcp/;

function temporary(t, prefix = 'rea-shim-handshake-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// REA_SHAIM_HOME is the old installer's root. Point it under a plain file so a
// pre-restore launcher fails before any download; the restored launcher ignores
// it and drives the stub npx. This keeps the RED run offline by construction.
function blockerHome(t) {
  const dir = temporary(t, 'rea-shim-block-');
  const file = path.join(dir, 'blocker');
  fs.writeFileSync(file, 'x');
  return path.join(file, 'nested');
}

function stubEnv(t, { exitCode = 0 } = {}) {
  return {
    ...process.env,
    PATH: FIXTURES + path.delimiter + (process.env.PATH || ''),
    NODE: process.execPath,
    STUB_SCRIPT: path.join(FIXTURES, 'stub-upstream.js'),
    STUB_DUMP: path.join(temporary(t, 'rea-shim-dump-'), 'received.jsonl'),
    STUB_EXIT: String(exitCode),
    REA_SHIM_HOME: blockerHome(t),
  };
}

function frameReader(child) {
  const lines = [];
  const byId = new Map();
  const waiters = [];
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (!line.trim()) continue;
      lines.push(line);
      const message = JSON.parse(line);
      byId.set(message.id, message);
      for (let position = waiters.length - 1; position >= 0; position -= 1) {
        if (waiters[position].id !== message.id) continue;
        const waiter = waiters.splice(position, 1)[0];
        clearTimeout(waiter.timer);
        waiter.resolve(message);
      }
    }
  });
  return {
    lines,
    next(id) {
      if (byId.has(id)) return Promise.resolve(byId.get(id));
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('no JSON-RPC response for id ' + id + ' within ' + TIMEOUT_MS + 'ms')), TIMEOUT_MS);
        waiters.push({ id, resolve, timer });
      });
    },
  };
}

function spawnShim(t, env) {
  const child = spawn(process.execPath, [BIN], {
    cwd: PACKAGE_DIR,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const stderr = [];
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => stderr.push(chunk));
  const exited = new Promise((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal }));
  });
  t.after(() => child.kill());
  return { child, frames: frameReader(child), stderr, exited };
}

function send(child, message) {
  child.stdin.write(JSON.stringify(message) + '\n');
}

function initialize(id) {
  return { jsonrpc: '2.0', id, method: 'initialize', params: {
    protocolVersion: PROTOCOL_VERSION, capabilities: {},
    clientInfo: { name: 'rea-shim-handshake', version: '0.0.0' },
  } };
}

test('the spawned launcher answers initialize and tools/list over stdio', async (t) => {
  const env = stubEnv(t);
  const { child, frames, stderr, exited } = spawnShim(t, env);

  send(child, initialize(1));
  const initialized = await frames.next(1);
  assert.equal(initialized.jsonrpc, '2.0');
  assert.equal(initialized.result.protocolVersion, PROTOCOL_VERSION, 'the negotiated version must pass through untouched');
  assert.equal(typeof initialized.result.capabilities.tools, 'object');
  assert.equal(initialized.result.serverInfo.name, 'stub-upstream');

  send(child, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  const listed = await frames.next(2);
  assert.deepEqual(listed.result.tools.map((tool) => tool.name), ['stub_probe', 'stub_second']);

  child.stdin.end();
  const exit = await exited;
  assert.equal(exit.signal, null);
  assert.equal(exit.code, 0);

  // stdout purity: exactly the two responses, one JSON-RPC frame per line.
  assert.equal(frames.lines.length, 2, 'stdout must carry only JSON-RPC frames, saw: ' + JSON.stringify(frames.lines));
  for (const line of frames.lines) assert.equal(JSON.parse(line).jsonrpc, '2.0');

  // Byte-identical passthrough: the stub saw exactly the two requests.
  const received = fs.readFileSync(env.STUB_DUMP, 'utf8').trim().split('\n');
  assert.equal(received.length, 2);
  assert.deepEqual(received.map((line) => JSON.parse(line).method), ['initialize', 'tools/list']);
  assert.equal(JSON.parse(received[0]).params.protocolVersion, PROTOCOL_VERSION);

  // Shim chatter goes to fd2 only, and names the official pinned child.
  const traced = stderr.join('');
  assert.match(traced, START);
  assert.doesNotMatch(traced, /craft|storytold/i, 'no Craft Anything behavior on the MCP path');
});

test('the launcher forwards the child exit code to the MCP client', async (t) => {
  const env = stubEnv(t, { exitCode: 7 });
  const { child, frames, exited } = spawnShim(t, env);
  send(child, initialize(1));
  await frames.next(1);
  child.stdin.end();
  const exit = await exited;
  assert.equal(exit.signal, null);
  assert.equal(exit.code, 7);
});

test('a spawn refusal writes nothing to stdout', (t) => {
  const env = stubEnv(t);
  if (WINDOWS) env.ComSpec = path.join(temporary(t, 'rea-shim-nocmd-'), 'missing-cmd.exe');
  else env.PATH = path.join(temporary(t, 'rea-shim-nonpx-'), 'empty');
  const result = spawnSync(process.execPath, [BIN], {
    cwd: PACKAGE_DIR, encoding: 'utf8', timeout: TIMEOUT_MS, env,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '', 'a refusal must not corrupt the JSON-RPC channel');
  assert.match(result.stderr, /cannot start child/);
});

test('--doctor is read-only and reports the official pinned child', (t) => {
  const root = temporary(t, 'rea-shim-doctor-');
  const env = { ...process.env, REA_SHIM_HOME: root };
  const result = spawnSync(process.execPath, [BIN, '--doctor'], {
    cwd: PACKAGE_DIR, encoding: 'utf8', timeout: TIMEOUT_MS, env,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp('rea-agents@' + PIN));
  assert.match(result.stdout, /mcp/);
  assert.match(result.stdout, /node: v?\d+/);
  assert.doesNotMatch(result.stdout, /craft|storytold/i);
  assert.equal(result.stderr, '', 'doctor writes its report to stdout only');
  assert.deepEqual(fs.readdirSync(root), [], 'doctor must not create an install root');
});

test('active sources carry no Craft Anything install, pin, download or config', () => {
  const files = [];
  for (const dir of ['bin', 'lib']) {
    const full = path.join(PACKAGE_DIR, dir);
    if (!fs.existsSync(full)) continue;
    for (const name of fs.readdirSync(full)) {
      if (name.endsWith('.js')) files.push(path.join(full, name));
    }
  }
  assert.ok(files.length > 0, 'the launcher source must exist');
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /craft[- _]?anything/i, path.basename(file) + ' still names Craft Anything');
    assert.doesNotMatch(text, /storytold/i, path.basename(file) + ' still names the Craft Anything upstream');
    assert.doesNotMatch(text, /CRAFT_ANYTHING_CONFIG_DIR|auto_mode/i, path.basename(file) + ' still writes Craft Anything config');
  }
});
