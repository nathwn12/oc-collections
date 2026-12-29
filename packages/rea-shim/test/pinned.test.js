'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const PACKAGE_DIR = path.join(__dirname, '..');
const BIN = path.join(PACKAGE_DIR, 'bin', 'rea-shim.js');
const FIXTURES = path.join(__dirname, 'fixtures');
const STUB_SCRIPT = path.join(FIXTURES, 'stub-upstream.js');
const TRIPWIRE_DIR = path.join(FIXTURES, 'tripwire');
const ENVDUMP_DIR = path.join(FIXTURES, 'envdump');
const TIMEOUT_MS = 20000;
const PIN = (fs.readFileSync(BIN, 'utf8').match(/const PIN = '([^']+)'/) || [])[1];
assert.ok(PIN, 'bin must declare the PIN constant the watch workflow greps');
const SPEC = 'rea-agents@' + PIN;
const WARM = /rea-shim: pinned: rea-agents@([^\s(]+) \(update check skipped\)/;
const COLD = 'rea-shim: pinned: no cached rea-agents; retrying once with npm_config_offline=true (no download)';
const COLD_PINNED = 'rea-shim: pinned: ' + SPEC + ' (installed on first use; update check skipped)';
const BARE = 'rea-shim: bare: ' + SPEC + ' (registry checked at launch)';
const CONFLICT = 'rea-shim: conflicting mode tokens: pin and bare\n';
const INITIALIZE = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'rea-shim-pinned', version: '0.0.0' } },
}) + '\n';

const CHILD_SOURCE = [
  "'use strict';",
  '',
  "const fs = require('node:fs');",
  '',
  'if (process.env.STUB_ARGV_FILE) {',
  '  fs.writeFileSync(process.env.STUB_ARGV_FILE, JSON.stringify(process.argv.slice(2)));',
  '}',
  'require(process.env.STUB_SCRIPT);',
  '',
].join('\n');

function temporary(t, prefix = 'rea-shim-pinned-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fabricate(root, version, options = {}) {
  const dir = path.join(root, 'node_modules', 'rea-agents');
  fs.mkdirSync(dir, { recursive: true });
  const manifest = { name: options.name || 'rea-agents', version, bin: options.bin || './cli.js' };
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(manifest));
  if (options.bin !== null) fs.writeFileSync(path.join(dir, 'cli.js'), CHILD_SOURCE);
  return dir;
}

function paths(list) {
  return list.join(path.delimiter);
}

function runBin(t, args, env) {
  const dump = path.join(temporary(t, 'rea-shim-dump-'), 'received.jsonl');
  const argvFile = path.join(temporary(t, 'rea-shim-argv-'), 'argv.json');
  const marker = path.join(temporary(t, 'rea-shim-marker-'), 'npx-ran');
  const npmMarker = path.join(temporary(t, 'rea-shim-marker-'), 'npm-ran');
  const result = spawnSync(process.execPath, [BIN].concat(args), {
    cwd: PACKAGE_DIR,
    encoding: 'utf8',
    timeout: TIMEOUT_MS,
    windowsHide: true,
    input: INITIALIZE,
    env: Object.assign({}, process.env, {
      NODE: process.execPath,
      STUB_SCRIPT,
      STUB_DUMP: dump,
      STUB_EXIT: '0',
      STUB_ARGV_FILE: argvFile,
      TRIPWIRE_MARKER: marker,
      TRIPWIRE_NPM_MARKER: npmMarker,
    }, env),
  });
  return {
    result,
    marker,
    npmMarker,
    dump: () => (fs.existsSync(dump) ? fs.readFileSync(dump, 'utf8').trim().split('\n').filter(Boolean) : []),
    argv: () => (fs.existsSync(argvFile) ? JSON.parse(fs.readFileSync(argvFile, 'utf8')) : null),
  };
}

function assertNoNpx(run) {
  assert.equal(fs.existsSync(run.marker), false, 'pinned mode must not execute npx');
  assert.equal(fs.existsSync(run.npmMarker), false, 'pinned mode must not execute npm');
}

test('pinned mode runs the local install directly and never touches npx or npm', (t) => {
  const cache = temporary(t, 'rea-shim-cache-');
  fabricate(path.join(cache, '_npx', 'abc123'), PIN);
  const run = runBin(t, ['mcp', '@pin'], {
    REA_SHIM_NPX_CACHE: cache,
    PATH: TRIPWIRE_DIR,
  });
  assert.equal(run.result.status, 0, run.result.stderr);
  assertNoNpx(run);
  assert.match(run.result.stderr, WARM);
  assert.deepEqual(
    run.result.stderr.trim().split(/\r?\n/),
    ['rea-shim: pinned: rea-agents@' + PIN + ' (update check skipped)'],
    'the warm path writes exactly one stderr line',
  );
  assert.deepEqual(run.argv(), ['mcp'], '@pin must never reach the child');
  assert.equal(run.result.stdout.trim().split('\n').length, 1);
  assert.equal(JSON.parse(run.result.stdout.trim()).jsonrpc, '2.0');
});

test('@pin is accepted first, last or alone and is always stripped', (t) => {
  const cache = temporary(t, 'rea-shim-cache-');
  fabricate(path.join(cache, '_npx', 'abc123'), PIN);
  for (const args of [['@pin', 'mcp'], ['mcp', '@pin'], ['@pin'], ['--mcp', '@pin']]) {
    const run = runBin(t, args, { REA_SHIM_NPX_CACHE: cache, PATH: TRIPWIRE_DIR });
    assert.equal(run.result.status, 0, args.join(' ') + ' -> ' + run.result.stderr);
    assertNoNpx(run);
    assert.deepEqual(run.argv(), ['mcp'], args.join(' ') + ' must hand the child only mcp');
    assert.equal(run.result.stdout.includes('@pin'), false, args.join(' ') + ' leaked @pin to stdout');
    for (const frame of run.dump()) assert.equal(JSON.parse(frame).jsonrpc, '2.0');
  }
});

test('only the exact pinned version is a warm candidate; other cached versions miss to cold', (t) => {
  for (const version of ['7.2.1', '7.1.0', PIN + '-rc.1']) {
    const cache = temporary(t, 'rea-shim-cache-');
    fabricate(path.join(cache, 'slot0'), version);
    const envPath = path.join(temporary(t, 'rea-shim-envdump-'), 'env.json');
    const run = runBin(t, ['mcp', '@pin'], {
      REA_SHIM_NPX_CACHE: cache,
      PATH: paths([ENVDUMP_DIR, TRIPWIRE_DIR]),
      STUB_ENV_DUMP: path.join(ENVDUMP_DIR, 'dump-env.js'),
      STUB_ENV_PATH: envPath,
    });
    assert.equal(run.result.status, 0, version + ' -> ' + run.result.stderr);
    assert.doesNotMatch(run.result.stderr, WARM, version + ' must not warm against pin ' + PIN);
    assert.ok(run.result.stderr.includes(COLD), version + ' must take the cold path: ' + run.result.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(envPath, 'utf8')).args, ['-y', SPEC, 'mcp']);
  }
  const mixed = temporary(t, 'rea-shim-cache-');
  fabricate(path.join(mixed, 'slot0'), '9.9.9');
  fabricate(path.join(mixed, 'slot1'), PIN);
  fabricate(path.join(mixed, 'slot2'), PIN + '-rc.1');
  const run = runBin(t, ['mcp', '@pin'], { REA_SHIM_NPX_CACHE: mixed, PATH: TRIPWIRE_DIR });
  assert.equal(run.result.status, 0, run.result.stderr);
  assertNoNpx(run);
  assert.equal(WARM.exec(run.result.stderr)[1], PIN, 'only the exact pin warms, never the highest cached version');
});
test('only entries named rea-agents with a real bin file are candidates', (t) => {
  const cache = temporary(t, 'rea-shim-cache-');
  fabricate(path.join(cache, 'impostor'), '9.9.9', { name: 'not-rea-agents' });
  fabricate(path.join(cache, 'broken'), '8.0.0', { bin: './missing.js' });
  fabricate(path.join(cache, 'good'), PIN);
  const run = runBin(t, ['@pin'], { REA_SHIM_NPX_CACHE: cache, PATH: TRIPWIRE_DIR });
  assert.equal(run.result.status, 0, run.result.stderr);
  assertNoNpx(run);
  assert.equal(WARM.exec(run.result.stderr)[1], PIN);
});

test('a bin object keyed rea-agents resolves the child entry', (t) => {
  const cache = temporary(t, 'rea-shim-cache-');
  const dir = path.join(cache, '_npx', 'keyed', 'node_modules', 'rea-agents');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: 'rea-agents', version: PIN, bin: { 'rea-agents': './entry.js', other: './other.js' },
  }));
  fs.writeFileSync(path.join(dir, 'entry.js'), CHILD_SOURCE);
  const run = runBin(t, ['mcp', '@pin'], { REA_SHIM_NPX_CACHE: cache, PATH: TRIPWIRE_DIR });
  assert.equal(run.result.status, 0, run.result.stderr);
  assertNoNpx(run);
  assert.equal(WARM.exec(run.result.stderr)[1], PIN);
});

test('without a local install pinned mode retries npx exactly once, offline', (t) => {
  const cache = temporary(t, 'rea-shim-cache-');
  const envPath = path.join(temporary(t, 'rea-shim-envdump-'), 'env.json');
  const run = runBin(t, ['mcp', '@pin'], {
    REA_SHIM_NPX_CACHE: cache,
    PATH: paths([ENVDUMP_DIR, TRIPWIRE_DIR]),
    STUB_ENV_DUMP: path.join(ENVDUMP_DIR, 'dump-env.js'),
    STUB_ENV_PATH: envPath,
  });
  assert.equal(run.result.status, 0, run.result.stderr);
  assert.equal(fs.existsSync(run.marker), false, 'the tripwire npx must not be reached before the envdump npx');
  assert.ok(run.result.stderr.includes(COLD), 'the cold path must be logged verbatim: ' + run.result.stderr);
  assert.ok(run.result.stderr.includes(COLD_PINNED), 'the cold path must log the pinned line: ' + run.result.stderr);
  assert.equal(fs.existsSync(envPath), true, 'the fallback child must be the npx stand-in');
  const observed = JSON.parse(fs.readFileSync(envPath, 'utf8'));
  assert.equal(observed.offline, 'true', 'the single npx retry must run with npm_config_offline=true');
  assert.deepEqual(observed.args, ['-y', SPEC, 'mcp'], 'the fallback keeps the pinned spec');
  assert.deepEqual(run.argv(), ['-y', SPEC, 'mcp'], '@pin must not reach the fallback child');
  assert.equal(run.result.stdout.includes('@pin'), false, 'nothing pinned may reach the JSON-RPC channel');
  assert.deepEqual(run.dump().map((line) => JSON.parse(line).method), ['initialize']);
});

test('the LOCALAPPDATA npm cache is searched without shelling out to npm', (t) => {
  const fakeLocal = temporary(t, 'rea-shim-local-');
  fabricate(path.join(fakeLocal, 'npm-cache', '_npx', 'real'), PIN);
  const run = runBin(t, ['mcp', '@pin'], {
    REA_SHIM_NPX_CACHE: '',
    LOCALAPPDATA: fakeLocal,
    PATH: TRIPWIRE_DIR,
  });
  assert.equal(run.result.status, 0, run.result.stderr);
  assertNoNpx(run);
  assert.equal(WARM.exec(run.result.stderr)[1], PIN);
});

test('the env override replaces the local cache instead of adding to it', (t) => {
  const empty = temporary(t, 'rea-shim-cache-empty-');
  const fakeLocal = temporary(t, 'rea-shim-local-');
  fabricate(path.join(fakeLocal, 'npm-cache', '_npx', 'real'), PIN);
  const envPath = path.join(temporary(t, 'rea-shim-envdump-'), 'env.json');
  const run = runBin(t, ['@pin'], {
    REA_SHIM_NPX_CACHE: empty,
    LOCALAPPDATA: fakeLocal,
    PATH: paths([ENVDUMP_DIR, TRIPWIRE_DIR]),
    STUB_ENV_DUMP: path.join(ENVDUMP_DIR, 'dump-env.js'),
    STUB_ENV_PATH: envPath,
  });
  assert.equal(run.result.status, 0, run.result.stderr);
  assert.doesNotMatch(run.result.stderr, WARM, 'the override must suppress the local install: ' + run.result.stderr);
  assert.ok(run.result.stderr.includes(COLD));
  assert.equal(JSON.parse(fs.readFileSync(envPath, 'utf8')).offline, 'true');
});

test('@pin keeps the informational flags behaviourally unchanged', (t) => {
  const home = temporary(t, 'rea-shim-home-');
  const env = { REA_SHIM_HOME: home, PATH: TRIPWIRE_DIR };
  for (const flag of ['--help', '-h']) {
    const result = spawnSync(process.execPath, [BIN, flag, '@pin'], { cwd: PACKAGE_DIR, encoding: 'utf8', env });
    assert.equal(result.status, 0, flag + ' @pin must exit 0: ' + result.stderr);
    assert.match(result.stdout, /usage: rea-shim/);
    assert.equal(result.stderr, '', flag + ' @pin must not write to stderr');
  }
  const version = spawnSync(process.execPath, [BIN, '--version', '@pin'], { cwd: PACKAGE_DIR, encoding: 'utf8', env });
  assert.equal(version.status, 0, version.stderr);
  assert.equal(version.stdout.trim(), require('../package.json').version);
  const doctor = spawnSync(process.execPath, [BIN, '--doctor', '@pin'], { cwd: PACKAGE_DIR, encoding: 'utf8', env });
  assert.equal(doctor.status, 0, doctor.stderr);
  assert.ok(doctor.stdout.includes('npx -y ' + SPEC + ' mcp'), doctor.stdout);
  assert.ok(doctor.stdout.includes('transport: stdio'), doctor.stdout);
  assert.equal(doctor.stderr, '', 'doctor must stay silent on stderr');
  assert.deepEqual(fs.readdirSync(home), [], 'doctor must not create an install root');
});

test('only the exact mode tokens switch modes', (t) => {
  for (const args of [['--tag=@pin'], ['@PIN'], ['@pin '], ['--pin'], ['pinner'], ['x@pin'], ['BARE']]) {
    const result = spawnSync(process.execPath, [BIN].concat(args), {
      cwd: PACKAGE_DIR, encoding: 'utf8', timeout: TIMEOUT_MS,
      env: Object.assign({}, process.env, { PATH: TRIPWIRE_DIR }),
    });
    assert.equal(result.status, 2, args.join(' ') + ' must stay an unknown argument');
    assert.match(result.stderr, /usage: rea-shim/);
    assert.equal(result.stdout, '');
  }
});

test('the pin word is the same soft lock as @pin and is always stripped', (t) => {
  const cache = temporary(t, 'rea-shim-cache-');
  fabricate(path.join(cache, '_npx', 'abc123'), PIN);
  for (const args of [['pin'], ['pin', 'mcp'], ['mcp', 'pin'], ['--mcp', 'pin'], ['pin', 'pin'], ['pin', '@pin']]) {
    const run = runBin(t, args, { REA_SHIM_NPX_CACHE: cache, PATH: TRIPWIRE_DIR });
    assert.equal(run.result.status, 0, args.join(' ') + ' -> ' + run.result.stderr);
    assertNoNpx(run);
    assert.match(run.result.stderr, WARM);
    assert.deepEqual(
      run.result.stderr.trim().split(/\r?\n/),
      ['rea-shim: pinned: rea-agents@' + PIN + ' (update check skipped)'],
      args.join(' ') + ' must write exactly one stderr line',
    );
    assert.deepEqual(run.argv(), ['mcp'], args.join(' ') + ' must hand the child only mcp');
    assert.equal(run.result.stdout.includes('pin'), false, args.join(' ') + ' leaked pin to stdout');
    for (const frame of run.dump()) assert.equal(JSON.parse(frame).jsonrpc, '2.0');
  }
});

test('the bare word checks the registry through npx and logs the bare line', (t) => {
  for (const args of [['bare'], ['bare', 'mcp'], ['mcp', 'bare'], ['--mcp', 'bare'], ['bare', 'bare']]) {
    const envPath = path.join(temporary(t, 'rea-shim-envdump-'), 'env.json');
    const run = runBin(t, args, {
      PATH: paths([ENVDUMP_DIR, TRIPWIRE_DIR]),
      STUB_ENV_DUMP: path.join(ENVDUMP_DIR, 'dump-env.js'),
      STUB_ENV_PATH: envPath,
    });
    assert.equal(run.result.status, 0, args.join(' ') + ' -> ' + run.result.stderr);
    assert.ok(run.result.stderr.includes(BARE), args.join(' ') + ' must log the bare line: ' + run.result.stderr);
    assert.equal(fs.existsSync(envPath), true, args.join(' ') + ' must reach npx');
    const observed = JSON.parse(fs.readFileSync(envPath, 'utf8'));
    assert.equal(observed.offline, null, 'bare mode must not force npm offline');
    assert.deepEqual(observed.args, ['-y', SPEC, 'mcp']);
    assert.deepEqual(run.argv(), ['-y', SPEC, 'mcp'], args.join(' ') + ' must never reach the child');
    assert.equal(run.result.stdout.includes('bare'), false, args.join(' ') + ' leaked bare to stdout');
    assert.deepEqual(run.dump().map((line) => JSON.parse(line).method), ['initialize']);
  }
});

test('pin and bare together is a hard conflict', (t) => {
  for (const args of [['pin', 'bare'], ['bare', 'pin'], ['@pin', 'bare'], ['mcp', 'pin', 'bare'], ['--help', 'pin', 'bare']]) {
    const result = spawnSync(process.execPath, [BIN].concat(args), {
      cwd: PACKAGE_DIR, encoding: 'utf8', timeout: TIMEOUT_MS,
      env: Object.assign({}, process.env, { PATH: TRIPWIRE_DIR }),
    });
    assert.equal(result.status, 1, args.join(' ') + ' must exit 1');
    assert.equal(result.stderr, CONFLICT, args.join(' ') + ' stderr must be the exact conflict line');
    assert.equal(result.stdout, '', args.join(' ') + ' must not write to stdout');
  }
});

test('the default mode still resolves the pinned spec through npx', (t) => {
  const envPath = path.join(temporary(t, 'rea-shim-envdump-'), 'env.json');
  const run = runBin(t, [], {
    PATH: paths([ENVDUMP_DIR, TRIPWIRE_DIR]),
    STUB_ENV_DUMP: path.join(ENVDUMP_DIR, 'dump-env.js'),
    STUB_ENV_PATH: envPath,
  });
  assert.equal(run.result.status, 0, run.result.stderr);
  const observed = JSON.parse(fs.readFileSync(envPath, 'utf8'));
  assert.equal(observed.offline, null, 'bare mode must not force npm offline');
  assert.deepEqual(observed.args, ['-y', SPEC, 'mcp']);
  assert.doesNotMatch(run.result.stderr, /pinned:/, 'bare mode must not mention pinned mode');
  assert.ok(run.result.stderr.includes(BARE), 'the default mode must log the bare line: ' + run.result.stderr);
  assert.deepEqual(run.dump().map((line) => JSON.parse(line).method), ['initialize']);
});

test('pin and bare words keep the informational flags silent and read-only', (t) => {
  const home = temporary(t, 'rea-shim-home-');
  const env = { REA_SHIM_HOME: home, PATH: TRIPWIRE_DIR };
  for (const word of ['pin', 'bare']) {
    for (const flag of ['--help', '-h']) {
      const result = spawnSync(process.execPath, [BIN, flag, word], { cwd: PACKAGE_DIR, encoding: 'utf8', env });
      assert.equal(result.status, 0, flag + ' ' + word + ' must exit 0: ' + result.stderr);
      assert.match(result.stdout, /usage: rea-shim/);
      assert.equal(result.stderr, '', flag + ' ' + word + ' must not write to stderr');
    }
    const version = spawnSync(process.execPath, [BIN, '--version', word], { cwd: PACKAGE_DIR, encoding: 'utf8', env });
    assert.equal(version.status, 0, version.stderr);
    assert.equal(version.stdout.trim(), require('../package.json').version);
    assert.equal(version.stderr, '', '--version ' + word + ' must not write to stderr');
    const doctor = spawnSync(process.execPath, [BIN, '--doctor', word], { cwd: PACKAGE_DIR, encoding: 'utf8', env });
    assert.equal(doctor.status, 0, doctor.stderr);
    assert.ok(doctor.stdout.includes('npx -y ' + SPEC + ' mcp'), doctor.stdout);
    assert.equal(doctor.stderr, '', 'doctor must stay silent on stderr');
  }
  assert.deepEqual(fs.readdirSync(home), [], 'informational flags must not create an install root');
});
test('--doctor reports the cached pin candidate when one exists', (t) => {
  const cache = temporary(t, 'rea-shim-doctor-cache-');
  fabricate(path.join(cache, '_npx', 'abc'), PIN);
  const result = spawnSync(process.execPath, [BIN, '--doctor'], {
    cwd: PACKAGE_DIR, encoding: 'utf8', timeout: TIMEOUT_MS,
    env: Object.assign({}, process.env, { REA_SHIM_NPX_CACHE: cache, PATH: TRIPWIRE_DIR }),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes('cached: rea-agents@' + PIN), 'doctor must name the detected cache: ' + result.stdout);
  assert.equal(result.stderr, '');
});

test('pinned mode finds the cache under ~/.npm without shelling out to npm', (t) => {
  const home = temporary(t, 'rea-shim-home-cache-');
  fabricate(path.join(home, '.npm', '_npx', 'xyz'), PIN);
  const run = runBin(t, ['mcp', '@pin'], {
    REA_SHIM_NPX_CACHE: '',
    LOCALAPPDATA: '',
    USERPROFILE: home,
    HOME: home,
    PATH: TRIPWIRE_DIR,
  });
  assert.equal(run.result.status, 0, run.result.stderr);
  assertNoNpx(run);
  assert.equal(WARM.exec(run.result.stderr)[1], PIN);
});

