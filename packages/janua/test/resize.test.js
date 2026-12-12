import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager } from '../lib/sessions.js';

async function readUntil(manager, sessionId, pattern, cursor, { timeoutMs = 8000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let text = '';
  while (Date.now() < deadline) {
    const chunk = await manager.read(sessionId, { cursor, maxBytes: 65536, waitMs: 200 });
    cursor = chunk.cursor;
    text += chunk.data;
    if (pattern.test(text)) return { text, cursor };
  }
  throw new Error(`timed out waiting for ${pattern} in ${JSON.stringify(text)}`);
}

const REPORT_GEOMETRY = [
  '-e',
  'let n = 0;'
  + 'const report = () => {'
  + 'n += 1;'
  + 'process.stdout._refreshSize();'
  + "process.stdout.write('GEOM#' + n + '=' + process.stdout.columns + 'x' + process.stdout.rows + '\\r\\n');"
  + '};'
  + 'report();'
  + "process.stdin.on('data', report);"
  + 'setInterval(() => {}, 1000);',
];

test('pty_resize applies a new size and pty_list reports it', async (t) => {
  const manager = new SessionManager();
  t.after(() => manager.killAll());

  const { sessionId } = manager.spawn({
    command: process.execPath,
    args: ['-e', 'setInterval(() => {}, 1000)'],
    description: 'idle child whose geometry is only ever resized',
  });

  await manager.read(sessionId, { waitMs: 2000 });

  const before = manager.list().sessions[0];
  assert.equal(before.cols, 80);
  assert.equal(before.rows, 24);

  const resized = manager.resize(sessionId, { cols: 120, rows: 40 });
  assert.deepEqual(resized, { ok: true, cols: 120, rows: 40 });

  const after = manager.list().sessions[0];
  assert.equal(after.cols, 120, 'pty_list must report the resized columns');
  assert.equal(after.rows, 40, 'pty_list must report the resized rows');

  const half = manager.resize(sessionId, { cols: 90 });
  assert.deepEqual(half, { ok: true, cols: 90, rows: 40 });
  assert.deepEqual(
    { cols: manager.list().sessions[0].cols, rows: manager.list().sessions[0].rows },
    { cols: 90, rows: 40 },
  );

  const tall = manager.resize(sessionId, { rows: 12 });
  assert.deepEqual(tall, { ok: true, cols: 90, rows: 12 });
});

test('a child sees the terminal width after a resize', async (t) => {
  const manager = new SessionManager();
  t.after(() => manager.killAll());

  const { sessionId } = manager.spawn({
    command: process.execPath,
    args: REPORT_GEOMETRY,
    description: 'child that prints its terminal geometry on demand',
  });

  const first = await readUntil(manager, sessionId, /GEOM#1=\d+x\d+/, undefined);
  assert.match(first.text, /GEOM#1=80x24/, 'the child must start at the spawned geometry');

  manager.resize(sessionId, { cols: 100, rows: 30 });

  manager.write(sessionId, 'again');
  const second = await readUntil(manager, sessionId, /GEOM#2=\d+x\d+/, first.cursor);
  const seen = second.text.match(/GEOM#2=(\d+)x(\d+)/);
  console.log(`child geometry after resize -> ${seen[0]}`);
  assert.equal(Number(seen[1]), 100, 'the child must read the resized column count, not the spawn-time one');
  assert.equal(Number(seen[2]), 30, 'the child must read the resized row count too');
});

test('a size outside 1..1000 is a typed invalid_args', async (t) => {
  const manager = new SessionManager();
  t.after(() => manager.killAll());

  const { sessionId } = manager.spawn({
    command: process.execPath,
    args: ['-e', 'setInterval(() => {}, 1000)'],
    description: 'idle child for resize validation',
  });

  const rejected = [
    { cols: 0 },
    { cols: -1 },
    { cols: 1001 },
    { rows: 0 },
    { rows: 1001 },
    { cols: 1.5 },
    { rows: 2.25 },
    { cols: '100' },
    { rows: true },
  ];
  for (const input of rejected) {
    assert.throws(
      () => manager.resize(sessionId, input),
      (err) => err.name === 'JanuaError' && err.code === 'invalid_args',
      `resize ${JSON.stringify(input)} must be rejected as invalid_args`,
    );
  }

  assert.throws(
    () => manager.resize(sessionId, {}),
    (err) => err.code === 'invalid_args' && /give cols, rows, or both/.test(err.message),
  );

  assert.deepEqual(
    { cols: manager.list().sessions[0].cols, rows: manager.list().sessions[0].rows },
    { cols: 80, rows: 24 },
  );
});

test('resizing an exited session is a typed error, not a crash', async (t) => {
  const manager = new SessionManager();
  t.after(() => manager.killAll());

  const { sessionId } = manager.spawn({
    command: process.execPath,
    args: ['-e', 'process.exit(3)'],
    description: 'child that exits immediately',
  });

  const deadline = Date.now() + 8000;
  let state = await manager.read(sessionId, { waitMs: 1000 });
  while (!state.exited && Date.now() < deadline) {
    state = await manager.read(sessionId, { cursor: state.cursor, waitMs: 1000 });
  }
  assert.equal(state.exited, true, 'the child must be gone before the resize is attempted');

  assert.throws(
    () => manager.resize(sessionId, { cols: 100, rows: 30 }),
    (err) => err.name === 'JanuaError'
      && err.code === 'pty_resize_failed'
      && /there is no terminal left to resize/.test(err.message),
  );

  assert.deepEqual(
    { cols: manager.list().sessions[0].cols, rows: manager.list().sessions[0].rows },
    { cols: 80, rows: 24 },
  );
  assert.equal(manager.list().sessions[0].exitCode, 3);
});
