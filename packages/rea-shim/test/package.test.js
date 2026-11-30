'use strict';
//
// Manifest guard: the restored shim is a builtins-only launcher. It ships no
// upstream code, no install hook and no third-party dependency; the official
// pinned rea-agents is resolved by npx at run time.
//

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const PACKAGE_DIR = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_DIR, 'package.json'), 'utf8'));
const DEPENDENCY_FIELDS = ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies', 'bundledDependencies', 'bundleDependencies'];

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

test('the package check script syntax-checks every shipped source file', () => {
  assert.match(pkg.scripts.check, /node --check/);
  for (const dir of ['bin', 'lib']) {
    const full = path.join(PACKAGE_DIR, dir);
    if (!fs.existsSync(full)) continue;
    for (const name of fs.readdirSync(full)) {
      if (!name.endsWith('.js')) continue;
      assert.ok(pkg.scripts.check.includes('node --check ' + dir + '/' + name), 'scripts.check must syntax-check ' + dir + '/' + name);
    }
  }
});
