
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { connectDaemon, probeDaemon, startDaemon } from '../lib/daemon.js';
import { januaEnv } from './janua-home.js';

const here = dirname(fileURLToPath(import.meta.url));
const BIN = join(here, '..', 'bin', 'janua.js');
const NODE = process.execPath;

const LIVE_SCRIPT = "process.stdout.write('READY');"
  + "process.stdin.on('data', (d) => process.stdout.write('ECHO:' + d.toString()));"
  + 'setInterval(() => {}, 1000);';

function testEndpoint(t) {
  const id = `${process.pid}-${randomUUID()}`;
  if (process.platform === 'win32') {
    return { endpoint: `\\\\.\\pipe\\janua-test-${id}`, root: null };
  }
  const root = mkdtempSync(join(tmpdir(), 'janua-daemon-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { endpoint: join(root, 'daemon.sock'), root };
}

async function withDaemon(t, options = {}) {
  const { endpoint } = testEndpoint(t);
  const daemon = await startDaemon({ endpoint, ...options });
  t.after(async () => {
    await daemon.close();
  });
  return { daemon, endpoint };
}

function janua(args, endpoint) {
  const full = endpoint === undefined ? args : [...args, '--endpoint', endpoint];
  return spawnSync(process.execPath, [BIN, ...full], {
    encoding: 'utf8',
    timeout: 60000,
    env: januaEnv(),
  });
}

async function waitForDaemon(endpoint, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await probeDaemon(endpoint, { timeoutMs: 250 })) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`no daemon answered on ${endpoint} within ${timeoutMs}ms`);
}

test('daemon starts and lists empty', async (t) => {
  const { endpoint } = await withDaemon(t);
  const client = await connectDaemon(endpoint);
  t.after(() => client.close());

  assert.equal(client.info.protocolVersion, 1);
  assert.equal(typeof client.info.version, 'string');
  const listed = await client.call('list');
  assert.deepEqual(listed.sessions, []);
  assert.equal(listed.total, 0);
});

test('connecting with no daemon is a typed daemon_not_running refusal', async (t) => {
  const { endpoint } = testEndpoint(t);
  await assert.rejects(connectDaemon(endpoint, { timeoutMs: 2000 }), (err) => {
    assert.equal(err.code, 'daemon_not_running');
    assert.match(err.message, /janua serve/);
    return true;
  });
});

test('a second daemon on a live endpoint is refused', async (t) => {
  const { endpoint } = await withDaemon(t);
  await assert.rejects(startDaemon({ endpoint }), (err) => {
    assert.equal(err.code, 'daemon_already_running');
    return true;
  });
});

test('list shows a live session created through the daemon', async (t) => {
  const { endpoint } = await withDaemon(t);
  const client = await connectDaemon(endpoint);
  t.after(() => client.close());

  const spawned = await client.call('spawn', {
    command: NODE,
    args: ['-e', LIVE_SCRIPT],
    name: 'daemon-live',
  });
  assert.equal(spawned.name, 'daemon-live');
  assert.equal(spawned.reused, false);

  const listed = await client.call('list');
  assert.equal(listed.total, 1);
  assert.equal(listed.sessions[0].name, 'daemon-live');
  assert.equal(listed.sessions[0].sessionId, spawned.sessionId);
  assert.equal(listed.sessions[0].exited, false);
});

test('a session survives client disconnect and reconnect, shared by two clients', async (t) => {
  const { endpoint } = await withDaemon(t);

  const first = await connectDaemon(endpoint);
  const spawned = await first.call('spawn', {
    command: NODE,
    args: ['-e', LIVE_SCRIPT],
    name: 'daemon-survivor',
  });
  const ready = await first.call('read', {
    sessionId: 'daemon-survivor',
    waitMs: 5000,
    match: 'READY',
  });
  assert.match(ready.data, /READY/);
  first.close();

  const second = await connectDaemon(endpoint);
  t.after(() => second.close());
  const listed = await second.call('list');
  assert.equal(
    listed.sessions.some((session) => session.sessionId === spawned.sessionId),
    true,
    'the session is still there after the first client went away',
  );

  const third = await connectDaemon(endpoint);
  t.after(() => third.close());
  const attachedA = await second.call('attach', { name: 'daemon-survivor' });
  const attachedB = await third.call('attach', { name: 'daemon-survivor' });
  assert.equal(attachedA.session.sessionId, spawned.sessionId);
  assert.match(attachedA.data, /READY/);
  assert.equal(attachedB.data, attachedA.data, 'two clients read the same session output');

  assert.deepEqual(await second.call('write', { sessionId: 'daemon-survivor', data: 'ping' }), { ok: true });
  const echo = await third.call('read', {
    sessionId: 'daemon-survivor',
    cursor: attachedB.cursor,
    waitMs: 5000,
    match: 'ECHO:ping',
  });
  assert.match(echo.data, /ECHO:ping/, 'a write from one client is read by the other');

  const killed = await second.call('kill', { sessionId: 'daemon-survivor' });
  assert.equal(killed.exited, true);
});

test('attach to a missing session is a typed session_not_found refusal', async (t) => {
  const { endpoint } = await withDaemon(t);
  const client = await connectDaemon(endpoint);
  t.after(() => client.close());

  await assert.rejects(client.call('attach', { name: 'no-such-session' }), (err) => {
    assert.equal(err.code, 'session_not_found');
    assert.match(err.message, /no-such-session/);
    return true;
  });
});

test('a client protocol mismatch is a typed version_skew refusal', async (t) => {
  const { endpoint } = await withDaemon(t, { protocolVersion: 999 });
  await assert.rejects(connectDaemon(endpoint), (err) => {
    assert.equal(err.code, 'version_skew');
    return true;
  });
});

test('a stale socket is detected and cleaned', async (t) => {
  const { endpoint } = testEndpoint(t);

  if (process.platform === 'win32') {
    // A named pipe has no file to go stale: occupy the name, free it, and
    // prove the daemon binds the same name cleanly afterwards.
    const dummy = createServer(() => {});
    await new Promise((resolve, reject) => {
      dummy.once('error', reject);
      dummy.listen(endpoint, () => resolve());
    });
    await new Promise((resolve) => dummy.close(() => resolve()));
    await new Promise((resolve) => setTimeout(resolve, 50));
  } else {
    mkdirSync(dirname(endpoint), { recursive: true });
    writeFileSync(endpoint, 'stale socket left by a crashed daemon\n');
    assert.equal(existsSync(endpoint), true);
  }

  const daemon = await startDaemon({ endpoint });
  t.after(async () => {
    await daemon.close();
  });
  const client = await connectDaemon(endpoint);
  t.after(() => client.close());
  assert.deepEqual((await client.call('list')).sessions, [], 'the cleaned endpoint serves a fresh daemon');

  await daemon.close();
  if (process.platform !== 'win32') {
    assert.equal(existsSync(endpoint), false, 'stopping removes the socket file');
  }
});

test('the CLI serve, list, attach and stop commands talk to the daemon', async (t) => {
  const { endpoint } = testEndpoint(t);

  const refused = janua(['list'], endpoint);
  assert.equal(refused.status, 1, 'list without a daemon fails instead of hanging');
  assert.match(refused.stderr, /daemon_not_running/);

  const child = spawn(process.execPath, [BIN, 'serve', '--endpoint', endpoint], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: januaEnv(),
  });
  t.after(() => {
    try {
      child.kill();
    } catch {
    }
  });
  const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  await waitForDaemon(endpoint);

  const listed = janua(['list'], endpoint);
  assert.equal(listed.status, 0, listed.stderr);
  assert.equal(listed.stdout.trim(), 'no sessions');

  const missing = janua(['attach', 'no-such-session'], endpoint);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /session_not_found: .*no-such-session/);

  const noName = janua(['attach'], endpoint);
  assert.equal(noName.status, 2, 'attach without a name is a usage error');
  assert.match(noName.stderr, /attach needs a session name/);

  const stopped = janua(['stop'], endpoint);
  assert.equal(stopped.status, 0, stopped.stderr);
  assert.match(stopped.stdout, /daemon stopped/);
  assert.equal(await Promise.race([
    exited,
    new Promise((resolve) => setTimeout(() => resolve('timeout'), 10000)),
  ]), 0, 'janua serve exits 0 after janua stop');
});
