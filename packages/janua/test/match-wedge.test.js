import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SessionManager } from '../lib/sessions.js';

const NODE = process.execPath;
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SESSIONS_URL = new URL('../lib/sessions.js', import.meta.url).href;

// A child owns the wedged run and answers plain HTTP on a known port. The
// parent measures that answer while the child's run is in flight, so a blocked
// event loop is visible as a timed-out request rather than a stuck assertion.
const WEDGE_CHILD = `
import { createServer } from 'node:http';
import { SessionManager } from ${JSON.stringify(SESSIONS_URL)};
const manager = new SessionManager();
const server = createServer((_req, res) => { res.end('ok'); });
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
process.send({ port: server.address().port });
void manager.run({
  command: process.execPath,
  args: ['-e', 'let i=0; const t=setInterval(()=>{ process.stdout.write("a".repeat(3000)+"!"); if (++i===20) clearInterval(t); }, 300); setTimeout(()=>{},8000)'],
  match: '(a+)+$',
  timeoutMs: 15000,
}).catch(() => {});
`;

test('a catastrophic match leaves concurrent RPC answering within 1s', async (t) => {
  const child = spawn(NODE, ['--input-type=module', '-e', WEDGE_CHILD], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  t.after(() => child.kill('SIGKILL'));
  child.stdout.resume();
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });

  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`child did not start: ${stderr}`)), 8000);
    child.once('message', (message) => { clearTimeout(timer); resolve(message.port); });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`child exited ${code}: ${stderr}`)); });
  });

  // Let the run reach its matcher before asking the child for an answer.
  await new Promise((resolve) => setTimeout(resolve, 600));
  const started = Date.now();
  let answered = false;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/`, {
      signal: AbortSignal.timeout(1000),
    });
    answered = response.ok;
  } catch {
    answered = false;
  }
  const elapsed = Date.now() - started;

  assert.equal(answered, true,
    `RPC must answer while a match is in flight (waited ${elapsed}ms; stderr=${stderr})`);
  assert.ok(elapsed < 1000, `RPC took ${elapsed}ms, over the 1s box`);
});

test('run detects a plain match in pipe output', async (t) => {
  const manager = new SessionManager();
  t.after(() => manager.killAll());

  const result = await manager.run({
    command: NODE,
    args: ['-e', 'process.stdout.write("SIMPLE_OK"); process.exit(0)'],
    match: 'SIMPLE_OK',
    timeoutMs: 5000,
  });

  assert.equal(result.matched, true);
  assert.match(result.data, /SIMPLE_OK/);
});

test('run detects a match spanning two output slices', async (t) => {
  const manager = new SessionManager();
  t.after(() => manager.killAll());

  // Two writes 500ms apart land in different 250ms slices. The second slice
  // carries only "Y>", so the first slice's tail must be kept for this match.
  const result = await manager.run({
    command: NODE,
    args: [
      '-e',
      'process.stdout.write("READ");'
      + 'setTimeout(() => process.stdout.write("Y>"), 500);'
      + 'setInterval(() => {}, 1000);',
    ],
    match: 'READY>',
    timeoutMs: 10000,
  });

  assert.equal(result.matched, true, 'a match across the delta boundary must fire');
  assert.match(result.data, /READY>/);
});

test('worker load failure degrades to sync matching with a warning', async (t) => {
  const warnings = [];
  const original = process.stderr.write;
  process.stderr.write = (chunk, ...rest) => {
    warnings.push(String(chunk));
    return true;
  };
  t.after(() => { process.stderr.write = original; });

  const manager = new SessionManager({
    matchWorkerFactory: () => { throw new Error('simulated worker load failure'); },
  });
  t.after(() => manager.killAll());

  const result = await manager.run({
    command: NODE,
    args: ['-e', 'process.stdout.write("FALLBACK_OK"); process.exit(0)'],
    match: 'FALLBACK_OK',
    timeoutMs: 5000,
  });

  assert.equal(result.matched, true);
  assert.ok(
    warnings.some((line) => /worker/i.test(line) && /sync|fallback/i.test(line)),
    `expected a logged sync fallback warning, got ${JSON.stringify(warnings)}`,
  );
});
test('match timeout logs, keeps the session alive, and respawns the worker', async (t) => {
  const warnings = [];
  const original = process.stderr.write;
  process.stderr.write = (chunk, ...rest) => {
    warnings.push(String(chunk));
    return true;
  };
  t.after(() => { process.stderr.write = original; });

  const manager = new SessionManager({ matchTimeoutMs: 50 });
  t.after(() => manager.killAll());

  const first = await manager.run({
    command: NODE,
    args: ['-e', 'process.stdout.write("a".repeat(4000)+"!"); setTimeout(()=>{},1500)'],
    match: '(a+)+$',
    timeoutMs: 4000,
  });

  assert.equal(first.matched, false, 'a timed-out match is a no-match for that slice');
  assert.equal(first.timedOut, false, 'the run itself must not hit its own deadline');
  assert.ok(
    warnings.some((line) => /match timed out after 50ms/.test(line)),
    `expected a timeout warning on the stderr log path, got ${JSON.stringify(warnings)}`,
  );

  const after = await manager.run({
    command: NODE,
    args: ['-e', 'process.stdout.write("AFTER_OK"); process.exit(0)'],
    match: 'AFTER_OK',
    timeoutMs: 3000,
  });
  assert.equal(after.matched, true, 'a respawned worker must still match normally');
});