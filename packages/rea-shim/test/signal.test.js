'use strict';
// Orphan-child proof: terminate the shim only, assert the stub upstream
// dies with it and the shim exits promptly (existing convention: code 1).
//
// Delivery: POSIX sends a real SIGTERM to the shim pid. On win32 an external
// kill is TerminateProcess and cannot reach JS signal handlers (verified
// empirically on node v26: handler marker never written for SIGTERM/SIGINT),
// so win32 emits the signal inside the shim via a --require preload.

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const PACKAGE_DIR = path.join(__dirname, '..');
const BIN = path.join(PACKAGE_DIR, 'bin', 'rea-shim.js');
const FIXTURES = path.join(__dirname, 'fixtures');
const PRELOAD = path.join(FIXTURES, 'signal-emit-preload.js');
const WINDOWS = process.platform === 'win32';
const EXIT_WAIT_MS = 5000;

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rea-shim-signal-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

async function waitFor(check, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return check();
}

function forceKillTree(pid) {
  if (!pid) return;
  if (WINDOWS) {
    spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
  } else {
    try { process.kill(pid, 'SIGKILL'); } catch {}
  }
}

test('SIGTERM to the shim only terminates the stub upstream (no orphan)', async (t) => {
  const dir = temporary(t);
  const pidFile = path.join(dir, 'stub.pid');
  const signalFile = path.join(dir, 'stub.signal');
  const triggerFile = path.join(dir, 'trigger');
  const env = {
    ...process.env,
    PATH: FIXTURES + path.delimiter + (process.env.PATH || ''),
    NODE: process.execPath,
    STUB_SCRIPT: path.join(FIXTURES, 'stub-signal-upstream.js'),
    STUB_EXIT: '0',
    STUB_PID_FILE: pidFile,
    STUB_SIGNAL_FILE: signalFile,
    REA_SHIM_TEST_TRIGGER_FILE: triggerFile,
    REA_SHIM_TEST_EMIT_SIGNAL: 'SIGTERM',
  };
  const args = WINDOWS ? ['--require', PRELOAD, BIN] : [BIN];
  const child = spawn(process.execPath, args, {
    cwd: PACKAGE_DIR,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stubPid = null;
  t.after(() => {
    forceKillTree(stubPid);
    forceKillTree(child.pid);
  });

  let stdout = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  const exited = new Promise((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal }));
  });

  child.stdin.write(JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'rea-shim-signal', version: '0.0.0' } },
  }) + '\n');

  const ready = await waitFor(() => stdout.includes('"id":1'), EXIT_WAIT_MS);
  assert.equal(ready, true, 'stub upstream never answered initialize');

  stubPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
  assert.ok(Number.isInteger(stubPid) && stubPid > 0, 'stub pid file missing');
  assert.notEqual(stubPid, child.pid);
  assert.equal(pidAlive(stubPid), true, 'stub upstream is not alive before signal');

  const sentAt = Date.now();
  if (WINDOWS) fs.writeFileSync(triggerFile, 'SIGTERM');
  else child.kill('SIGTERM');

  const shimExit = await Promise.race([
    exited,
    new Promise((resolve) => setTimeout(() => resolve(null), EXIT_WAIT_MS)),
  ]);
  const elapsed = Date.now() - sentAt;
  assert.ok(shimExit, 'shim did not exit promptly after SIGTERM (elapsed ' + elapsed + 'ms)');
  assert.ok(elapsed < EXIT_WAIT_MS, 'shim exit was not prompt: ' + elapsed + 'ms');
  assert.equal(shimExit.signal, null);
  assert.equal(shimExit.code, 1);

  const stubDead = await waitFor(() => !pidAlive(stubPid), EXIT_WAIT_MS);
  assert.equal(stubDead, true, 'stub upstream pid ' + stubPid + ' orphaned after shim SIGTERM');

  if (!WINDOWS) {
    assert.equal(fs.readFileSync(signalFile, 'utf8'), 'SIGTERM');
  }
});

async function spawnStubShim(t, action) {
  const dir = temporary(t);
  const pidFile = path.join(dir, 'stub.pid');
  const signalFile = path.join(dir, 'stub.signal');
  const triggerFile = path.join(dir, 'trigger');
  const taskkillLog = path.join(dir, 'taskkill.log');
  const env = {
    ...process.env,
    PATH: FIXTURES + path.delimiter + (process.env.PATH || ''),
    NODE: process.execPath,
    STUB_SCRIPT: path.join(FIXTURES, 'stub-signal-upstream.js'),
    STUB_EXIT: '0',
    STUB_PID_FILE: pidFile,
    STUB_SIGNAL_FILE: signalFile,
    REA_SHIM_TEST_TRIGGER_FILE: triggerFile,
    REA_SHIM_TEST_EMIT_SIGNAL: 'SIGTERM',
    REA_SHIM_TEST_ACTION: action,
    REA_SHIM_TEST_TASKKILL_LOG: taskkillLog,
  };
  const child = spawn(process.execPath, ['--require', PRELOAD, BIN], {
    cwd: PACKAGE_DIR,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const holder = { stubPid: null };
  t.after(() => {
    forceKillTree(holder.stubPid);
    forceKillTree(child.pid);
  });
  let stdout = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  const exited = new Promise((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal }));
  });
  child.stdin.write(JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'rea-shim-signal', version: '0.0.0' } },
  }) + '\n');
  const ready = await waitFor(() => stdout.includes('"id":1'), EXIT_WAIT_MS);
  assert.equal(ready, true, 'stub upstream never answered initialize');
  holder.stubPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
  assert.ok(Number.isInteger(holder.stubPid) && holder.stubPid > 0, 'stub pid file missing');
  assert.equal(pidAlive(holder.stubPid), true, 'stub upstream is not alive before trigger');
  return { child, exited, holder, triggerFile, taskkillLog };
}

test('exit backstop does not taskkill after the child already exited', async (t) => {
  const { child, exited, holder, taskkillLog } = await spawnStubShim(t, 'emit');
  child.stdin.end();
  const shimExit = await Promise.race([
    exited,
    new Promise((resolve) => setTimeout(() => resolve(null), EXIT_WAIT_MS)),
  ]);
  assert.ok(shimExit, 'shim did not exit after normal child exit');
  assert.equal(shimExit.signal, null);
  assert.equal(shimExit.code, 0);
  const stubDead = await waitFor(() => !pidAlive(holder.stubPid), EXIT_WAIT_MS);
  assert.equal(stubDead, true, 'stub upstream did not exit on stdin end');
  const logged = fs.existsSync(taskkillLog) ? fs.readFileSync(taskkillLog, 'utf8') : '';
  assert.equal(logged, '', 'backstop must not taskkill a child already observed exited: ' + logged);
});

test('exit backstop taskkills a still-live child when the shim exits', { skip: !WINDOWS }, async (t) => {
  const { exited, holder, triggerFile, taskkillLog } = await spawnStubShim(t, 'exit');
  fs.writeFileSync(triggerFile, 'exit');
  const shimExit = await Promise.race([
    exited,
    new Promise((resolve) => setTimeout(() => resolve(null), EXIT_WAIT_MS)),
  ]);
  assert.ok(shimExit, 'shim did not exit on trigger');
  assert.equal(shimExit.code, 0);
  const stubDead = await waitFor(() => !pidAlive(holder.stubPid), EXIT_WAIT_MS);
  assert.equal(stubDead, true, 'backstop left the stub upstream alive');
  const logged = fs.existsSync(taskkillLog) ? fs.readFileSync(taskkillLog, 'utf8') : '';
  assert.match(logged, /taskkill \/pid \d+ \/t \/f/, 'backstop must tree-kill the live child: ' + logged);
});
