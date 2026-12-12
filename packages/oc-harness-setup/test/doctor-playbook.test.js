import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fakePath, makeDoctorFixture, PKG_ROOT, WIN_SKIP } from './helpers.js';

const LAW = 'playbooks carry the graded shape and match the router';

function writeV2FakeOpencode(binDir) {
  writeFileSync(
    path.join(binDir, 'fake-opencode.mjs'),
    [
      'const a = process.argv.slice(2);',
      "const out = (s) => process.stdout.write(s + '\\n');",
      "if (a[0] === '--version') out('opencode v2.4.1');",
      "else if (a[0] === 'debug' && a[1] === 'config') out(JSON.stringify([{ type: 'document', path: (process.env.FAKE_CONFIG ?? '') + '/opencode.jsonc' }]));",
      "else if (a[0] === 'debug' && a[1] === 'agents') out(JSON.stringify([{ id: 'orchestrator', name: 'Orchestrator', mode: 'primary' }]));",
      "else if (a[0] === 'plugin' && a[1] === 'list') { out('ID                 VERSION  SOURCE'); for (const n of (process.env.FAKE_PLUGINS ?? '').split(/[,\\s]+/).filter(Boolean)) out(n + '  2.4.1  ' + n); }",
      "else if (a[0] === 'mcp' && a[1] === 'list') { for (const r of JSON.parse(process.env.FAKE_MCP_JSON ?? '[]')) out(r); }",
      "else { process.stderr.write('fake opencode: unknown args ' + a.join(' ') + '\\n'); process.exitCode = 1; }",
    ].join('\n')
  );
  writeFileSync(path.join(binDir, 'opencode.cmd'), `@echo off\r\nnode "%~dp0fake-opencode.mjs" %*\r\n`);
}

function fixturePermissions() {
  const deny = (action, contains) => ({ action, resource: `*${contains}*`, effect: 'deny' });
  return [
    { action: 'skill', resource: '*', effect: 'deny' },
    { action: 'skill', resource: 'x', effect: 'allow' },
    deny('shell', 'Format-Volume'),
    deny('shell', 'Clear-Disk'),
    ...['secrets', '.env', 'service.json'].flatMap((s) =>
      ['read', 'edit', 'external_directory', 'shell'].map((action) => deny(action, s))),
  ];
}

function fixtureConfig(router) {
  const permissions = fixturePermissions();
  if (router) permissions.push({ action: 'skill', resource: 'playbook', effect: 'allow' });
  return {
    default_agent: 'orchestrator',
    permissions,
    mcp: { servers: { bladebro: { type: 'local', command: ['node', 'x'] } } },
    plugins: [{ package: 'bladebro-plugin', options: { strict: true } }],
  };
}

function writePlaybook(cfg, name, text) {
  mkdirSync(path.join(cfg, 'playbooks'), { recursive: true });
  writeFileSync(path.join(cfg, 'playbooks', `${name}.md`), text);
}

function validPlaybook(name) {
  return [
    `# ${name}`,
    '',
    'Entry criteria: a request arrives',
    '',
    '### Steps',
    '',
    '1. Read the request',
    '2. Grade the result',
    '',
    `**Reply:** ${name} complete`,
    '',
  ].join('\n');
}

function writeRouter(cfg, names) {
  mkdirSync(path.join(cfg, 'commands'), { recursive: true });
  writeFileSync(path.join(cfg, 'commands', 'playbook.md'), '---\ndescription: playbook router command\n---\n# playbook\n');
  mkdirSync(path.join(cfg, 'skills', 'playbook'), { recursive: true });
  writeFileSync(
    path.join(cfg, 'skills', 'playbook', 'SKILL.md'),
    [
      '---',
      'name: playbook',
      'description: playbook router',
      '---',
      '# playbook',
      '',
      '| Trigger | Playbook |',
      '| --- | --- |',
      ...names.map((name) => `| ${name} | playbooks/${name}.md |`),
      '',
    ].join('\n')
  );
}

function grade(base, arrange, router = false) {
  const cfg = makeDoctorFixture(base, fixtureConfig(router));
  mkdirSync(path.join(cfg, '.docs'), { recursive: true });
  writeFileSync(path.join(cfg, '.docs', 'unwired.md'), 'Model routing is currently unwired.\n');
  const fakeBin = path.join(base, 'fakebin');
  mkdirSync(fakeBin, { recursive: true });
  writeV2FakeOpencode(fakeBin);
  arrange(cfg);
  const r = spawnSync(process.execPath, [path.join(cfg, 'scripts', 'harness-doctor.mjs'), '-ConfigDir', cfg], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: fakePath(fakeBin),
      FAKE_CONFIG: cfg,
      FAKE_PLUGINS: 'bladebro-plugin',
      FAKE_MCP_JSON: JSON.stringify(['NAME                 STATUS', '○ bladebro  disabled']),
    },
  });
  return { status: r.status, out: `${r.stdout || ''}\n${r.stderr || ''}` };
}

test('real doctor fails a playbook missing its Reply line', { skip: WIN_SKIP, timeout: 120000 }, () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'oc-doctor-playbook-reply-'));
  try {
    const { status, out } = grade(base, (cfg) => {
      writePlaybook(cfg, 'alpha', validPlaybook('alpha').replace('**Reply:** alpha complete\n', ''));
      writeRouter(cfg, ['alpha']);
    }, true);
    assert.equal(status, 1, `a playbook missing its Reply line must be a real regression:\n${out}`);
    assert.ok(out.includes(`[FAIL] ${LAW} - alpha.md: missing **Reply:** line`), `names file and missing element:\n${out}`);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('real doctor passes with no playbooks shipped', { skip: WIN_SKIP, timeout: 120000 }, () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'oc-doctor-playbook-none-'));
  try {
    const { status, out } = grade(base, () => {});
    assert.equal(status, 0, `no playbooks must grade clean:\n${out}`);
    assert.ok(out.includes(`[PASS] ${LAW} - no playbooks shipped`), `fail-closed PASS detail:\n${out}`);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('real doctor passes a well-formed playbook and router', { skip: WIN_SKIP, timeout: 120000 }, () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'oc-doctor-playbook-ok-'));
  try {
    const { status, out } = grade(base, (cfg) => {
      writePlaybook(cfg, 'alpha', validPlaybook('alpha'));
      writeRouter(cfg, ['alpha']);
    }, true);
    assert.equal(status, 0, `a well-formed playbook and router must grade clean:\n${out}`);
    assert.ok(out.includes(`[PASS] ${LAW} - `), `playbook law passes:\n${out}`);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('real doctor fails a dangling router row', { skip: WIN_SKIP, timeout: 120000 }, () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'oc-doctor-playbook-dangling-'));
  try {
    const { status, out } = grade(base, (cfg) => {
      writePlaybook(cfg, 'alpha', validPlaybook('alpha'));
      writeRouter(cfg, ['alpha', 'ghost']);
    }, true);
    assert.equal(status, 1, `a dangling router row must be a real regression:\n${out}`);
    assert.ok(out.includes('dangling router rows with no playbook: ghost.md'), `names the dangling file:\n${out}`);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('real doctor fails an orphan playbook', { skip: WIN_SKIP, timeout: 120000 }, () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'oc-doctor-playbook-orphan-'));
  try {
    const { status, out } = grade(base, (cfg) => {
      writePlaybook(cfg, 'alpha', validPlaybook('alpha'));
      writeRouter(cfg, []);
    }, true);
    assert.equal(status, 1, `an orphan playbook must be a real regression:\n${out}`);
    assert.ok(out.includes('orphan playbooks with no router row: alpha.md'), `names the orphan file:\n${out}`);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('repo fixture tree passes the playbook law', { skip: WIN_SKIP, timeout: 120000 }, () => {
  const root = path.join(PKG_ROOT, 'test', 'fixtures', 'doctor-tree');
  const base = mkdtempSync(path.join(os.tmpdir(), 'oc-doctor-fixture-'));
  try {
    const fakeBin = path.join(base, 'fakebin');
    mkdirSync(fakeBin, { recursive: true });
    writeV2FakeOpencode(fakeBin);
    const r = spawnSync(process.execPath, [path.join(PKG_ROOT, 'scripts', 'harness-doctor.mjs'), '-ConfigDir', root], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: fakePath(fakeBin),
        FAKE_CONFIG: root,
        FAKE_PLUGINS: 'bladebro-plugin',
        FAKE_MCP_JSON: JSON.stringify(['NAME                 STATUS', '○ bladebro  disabled']),
      },
    });
    const out = `${r.stdout || ''}\n${r.stderr || ''}`;
    assert.equal(r.status, 0, `the fixture tree must grade clean:\n${out}`);
    assert.ok(out.includes(`[PASS] ${LAW} - `), `the fixture tree must pass the playbook law:\n${out}`);
    assert.ok(!out.includes(`[FAIL] ${LAW} - `), `the fixture tree must not fail the playbook law:\n${out}`);
    assert.ok(!out.includes('[FAIL]'), `no law may fail on the fixture tree:\n${out}`);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
