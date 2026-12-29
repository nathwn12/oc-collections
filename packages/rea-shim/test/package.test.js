'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const PACKAGE_DIR = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_DIR, 'package.json'), 'utf8'));
const DEPENDENCY_FIELDS = ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies', 'bundledDependencies', 'bundleDependencies'];
const BIN = path.join(PACKAGE_DIR, 'bin', 'rea-shim.js');

function runBin(args, env = {}) {
  return spawnSync(process.execPath, [BIN].concat(args), {
    cwd: PACKAGE_DIR,
    encoding: 'utf8',
    env: Object.assign({}, process.env, env),
  });
}

test('the launcher declares no runtime dependency and no install-time hook', () => {
  for (const field of DEPENDENCY_FIELDS) {
    const value = pkg[field];
    assert.ok(value === undefined || Object.keys(value).length === 0, 'package.json must not declare ' + field);
  }
  for (const hook of ['install', 'postinstall', 'preinstall', 'prepare', 'prepack']) {
    assert.equal(pkg.scripts[hook], undefined, 'package.json must not declare ' + hook);
  }
});

test('no dependency field names an MCP client package', () => {
  for (const field of DEPENDENCY_FIELDS) {
    const value = pkg[field];
    if (!value) continue;
    for (const name of Object.keys(value)) {
      assert.ok(!name.startsWith('@opencode/'), 'package.json must not depend on ' + name + ' in ' + field);
    }
  }
});

test('package.json declares the Node range npm must enforce', () => {
  assert.ok(pkg.engines && typeof pkg.engines === 'object', 'package.json must carry an engines block');
  assert.equal(typeof pkg.engines.node, 'string', 'engines.node must be a range string');
  assert.notEqual(pkg.engines.node.trim(), '', 'engines.node must not be empty');
});

test('the manifest no longer markets Craft Anything', () => {
  const haystack = JSON.stringify(pkg).toLowerCase();
  for (const word of ['craft', 'storytold']) {
    assert.equal(haystack.includes(word), false, 'manifest still names ' + word);
  }
  assert.ok(pkg.keywords.includes('rea') || pkg.keywords.includes('reverse-engineering'), 'keywords must name REA');
});

test('every shipped source file parses and the package check script passes', () => {
  const shipped = [];
  for (const dir of ['bin', 'lib']) {
    const full = path.join(PACKAGE_DIR, dir);
    if (!fs.existsSync(full)) continue;
    for (const name of fs.readdirSync(full)) {
      if (name.endsWith('.js')) shipped.push(path.join(full, name));
    }
  }
  assert.ok(shipped.length > 0, 'the launcher source must exist');
  for (const file of shipped) {
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    assert.equal(result.status, 0, 'node --check must pass for ' + path.relative(PACKAGE_DIR, file) + ': ' + result.stderr);
  }
  const check = spawnSync('npm', ['run', 'check'], {
    cwd: PACKAGE_DIR,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  assert.equal(check.status, 0, 'npm run check must pass: ' + check.stdout + check.stderr);
});

test('--help and -h print usage to stdout and exit 0', () => {
  for (const flag of ['--help', '-h']) {
    const result = runBin([flag]);
    assert.equal(result.status, 0, flag + ' must exit 0: ' + result.stderr);
    assert.match(result.stdout, /usage: rea-shim/, flag + ' must print usage to stdout');
    assert.equal(result.stderr, '', flag + ' must not write to stderr');
  }
});

test('--version prints the package version and exits 0', () => {
  const result = runBin(['--version']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), pkg.version);
});

test('unknown and combined flags print usage to stderr and exit 2', () => {
  for (const args of [['--nope'], ['--help', '--doctor'], ['--version', '--doctor']]) {
    const result = runBin(args);
    assert.equal(result.status, 2, args.join(' ') + ' must exit 2');
    assert.match(result.stderr, /usage: rea-shim/, args.join(' ') + ' must print usage to stderr');
    assert.equal(result.stdout, '', args.join(' ') + ' must not write to stdout');
  }
});

test('--doctor reports the pinned child resolved through ComSpec', () => {
  const result = runBin(['--doctor'], { ComSpec: 'custom-cmd.exe' });
  assert.equal(result.status, 0, result.stderr);
  if (process.platform === 'win32') {
    assert.ok(result.stdout.includes('custom-cmd.exe'), 'doctor must name the ComSpec-resolved command: ' + result.stdout);
    assert.ok(result.stdout.includes('/d /c'), 'doctor must show the cmd.exe flags: ' + result.stdout);
  }
  assert.ok(result.stdout.includes('npx -y rea-agents@7.2.0 mcp'), 'doctor must name the pinned child: ' + result.stdout);
  assert.ok(result.stdout.includes('transport: stdio'), 'doctor must describe the transport: ' + result.stdout);
  assert.ok(result.stdout.includes('cached:'), 'doctor must report the pinned-cache probe: ' + result.stdout);
  assert.ok(result.stdout.includes('pin available'), 'doctor must describe pin mode: ' + result.stdout);
});
