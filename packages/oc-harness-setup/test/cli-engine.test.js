/**
 * Engine fixes: evolve journaling, legacy plan listing, downgrade guard,
 * --purge-backups, doctor passthrough, exit-code header honesty.
 * Real CLI into temp config dirs only, hermetic fake opencode on PATH.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  EXPECTED_VERSION, fakePath, journalFor, makeDoctorFixture, PKG_ROOT, runCli,
  walkFiles, WIN_SKIP, writeFakeOpencode,
} from './helpers.js';

const shaFile = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const posix = (p) => String(p).replace(/\\/g, '/');

function snapshotTree(dir, excludeManifest = false) {
  const out = {};
  if (!existsSync(dir)) return out;
  for (const p of walkFiles(dir)) {
    const rel = posix(path.relative(dir, p));
    if (excludeManifest && rel === 'oc-harness-setup.manifest.json') continue;
    out[rel] = shaFile(p);
  }
  return out;
}

function fixture(prefix) {
  const base = mkdtempSync(path.join(os.tmpdir(), prefix));
  const cfg = path.join(base, 'cfg');
  mkdirSync(cfg, { recursive: true });
  const fakeBin = path.join(base, 'fakebin');
  mkdirSync(fakeBin, { recursive: true });
  writeFakeOpencode(fakeBin);
  const env = { OPENCODE_CONFIG_DIR: cfg, FAKE_OPENCODE_CONFIG: cfg, PATH: fakePath(fakeBin) };
  const bodyFile = path.join(base, 'body.md');
  writeFileSync(bodyFile, '1. Do the work.\n2. Verify the result.\n');
  return {
    base, cfg, fakeBin, bodyFile, env,
    run: (args, input = '') => runCli(args, { env, input, cwd: base }),
    install: () => runCli(['setup'], { env, input: 'y\n', cwd: base }),
  };
}

function cleanPermissions() {
  const deny = (action, contains) => ({ action, resource: `*${contains}*`, effect: 'deny' });
  return [
    { action: 'skill', resource: '*', effect: 'deny' },
    { action: 'skill', resource: 'x', effect: 'allow' },
    { action: 'skill', resource: 'playbook', effect: 'allow' },
    deny('shell', 'Format-Volume'), deny('shell', 'Clear-Disk'),
    ...['secrets', '.env', 'service.json'].flatMap((s) =>
      ['read', 'edit', 'external_directory', 'shell'].map((a) => deny(a, s))),
  ];
}

/* 1 — evolve journaling: uninstall restores the exact pre-evolve tree. */
test('evolve writes are journaled; uninstall restores the pre-evolve tree', { skip: WIN_SKIP, timeout: 300000 }, () => {
  const f = fixture('oc-engine-evolve-');
  try {
    const cfg = makeDoctorFixture(f.base, { permissions: cleanPermissions() });
    mkdirSync(path.join(cfg, '.docs'), { recursive: true });
    writeFileSync(path.join(cfg, '.docs', 'unwired.md'), 'Model routing is currently unwired.\n');
    mkdirSync(path.join(cfg, 'skills', 'playbook'), { recursive: true });
    writeFileSync(path.join(cfg, 'skills', 'playbook', 'SKILL.md'), [
      '---', 'name: playbook', 'description: "playbook router"', '---', '',
      '# playbook', '', '| Task | Playbook |', '|---|---|', '',
    ].join('\n'));
    writeFileSync(path.join(cfg, 'commands', 'playbook.md'), [
      '---', 'description: playbook command', '---', '# playbook', '',
    ].join('\n'));
    const before = snapshotTree(f.cfg, true);
    const skill = f.run(['evolve', 'skill', 'eng-x', '--title', 'Eng', '--description', 'Engine skill']);
    assert.equal(skill.status, 0, `evolve skill exit ${skill.status}\n${skill.stdout}\n${skill.stderr}`);
    const play = f.run(['evolve', 'playbook', 'eng-y', '--title', 'Eng Y', '--description', 'Engine playbook', '--body', f.bodyFile]);
    assert.equal(play.status, 0, `evolve playbook exit ${play.status}\n${play.stdout}\n${play.stderr}`);
    const skillEntry = journalFor(f.cfg, 'skills/eng-x/SKILL.md');
    assert.equal(skillEntry.length, 1, 'evolved skill file is journaled');
    assert.equal(skillEntry[0].hash, shaFile(path.join(f.cfg, 'skills', 'eng-x', 'SKILL.md')), 'journal hash matches evolved bytes');
    const cfgEntry = journalFor(f.cfg, 'opencode.jsonc');
    assert.ok(cfgEntry.some((e) => String(e.action).startsWith('evolved')), 'amended config is journaled as evolved');
    const un = f.run(['setup', '--uninstall']);
    assert.equal(un.status, 0, `uninstall exit ${un.status}\n${un.stdout}\n${un.stderr}`);
    assert.deepEqual(snapshotTree(f.cfg, true), before, 'tree equals the pre-evolve state exactly');
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

/* 2 — legacy listing in plan output, including --dry-run / --ci. */
test('plan names unlisted legacy paths under --dry-run and --ci, writes nothing', { skip: WIN_SKIP, timeout: 120000 }, () => {
  const f = fixture('oc-engine-legacy-');
  try {
    mkdirSync(path.join(f.cfg, 'agents'), { recursive: true });
    mkdirSync(path.join(f.cfg, 'skills', 'legacy-old'), { recursive: true });
    mkdirSync(path.join(f.cfg, 'commands'), { recursive: true });
    writeFileSync(path.join(f.cfg, 'agents', 'old-agent.md'), '# old\n');
    writeFileSync(path.join(f.cfg, 'skills', 'legacy-old', 'SKILL.md'), '# legacy\n');
    writeFileSync(path.join(f.cfg, 'commands', 'goal.md'), '# goal\n');
    writeFileSync(path.join(f.cfg, 'AGENTS.md'), '# adopter\n');
    const before = snapshotTree(f.cfg);
    for (const flag of ['--dry-run', '--ci']) {
      const r = f.run([flag]);
      assert.equal(r.status, 0, `${flag} exit ${r.status}\n${r.stdout}\n${r.stderr}`);
      const out = `${r.stdout || ''}\n${r.stderr || ''}`;
      for (const rel of ['agents/old-agent.md', 'skills/legacy-old/SKILL.md', 'commands/goal.md']) {
        assert.ok(out.includes(rel), `${flag} names ${rel}\n${out}`);
      }
      assert.deepEqual(snapshotTree(f.cfg), before, `${flag} wrote nothing`);
    }
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

/* 3 — downgrade guard. */
test('downgrade aborts pre-write naming both versions; --allow-downgrade proceeds', { skip: WIN_SKIP, timeout: 300000 }, () => {
  const f = fixture('oc-engine-downgrade-');
  try {
    writeFileSync(path.join(f.cfg, 'AGENTS.md'), '# mine\n');
    writeFileSync(path.join(f.cfg, 'oc-harness-setup.manifest.json'), JSON.stringify({
      package: 'oc-harness-setup', version: '99.0.0', created: new Date(0).toISOString(),
      configDir: f.cfg, files: [{ path: 'AGENTS.md', hash: 'deadbeef', action: 'written' }],
    }, null, 2));
    const before = snapshotTree(f.cfg);
    const blocked = f.run(['setup'], 'y\n');
    assert.equal(blocked.status, 1, `downgrade exit ${blocked.status}\n${blocked.stdout}\n${blocked.stderr}`);
    const out = `${blocked.stdout || ''}\n${blocked.stderr || ''}`;
    assert.ok(out.includes('99.0.0'), 'prior version named');
    assert.ok(out.includes(EXPECTED_VERSION), 'package version named');
    assert.ok(out.includes('--allow-downgrade'), 'override named');
    assert.deepEqual(snapshotTree(f.cfg), before, 'nothing was written');
    const siblings = readdirSync(f.base).filter((n) => n.includes('.bak-oc-harness-setup-'));
    assert.deepEqual(siblings, [], 'no backup was taken before the abort');
    const ok = f.run(['setup', '--allow-downgrade'], 'y\n');
    assert.equal(ok.status, 0, `override exit ${ok.status}\n${ok.stdout}\n${ok.stderr}`);
    const manifest = JSON.parse(readFileSync(path.join(f.cfg, 'oc-harness-setup.manifest.json'), 'utf8'));
    assert.equal(manifest.version, EXPECTED_VERSION, 'install proceeded at the package version');
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

function recordPriorBackup(cfg, recordedPath) {
  const manifestPath = path.join(cfg, 'oc-harness-setup.manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.priorBackup = recordedPath;
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

/* 4 — --purge-backups: recorded chain only, opt-in. */
test('--purge-backups deletes manifest-recorded backups only when flagged', { skip: WIN_SKIP, timeout: 300000 }, () => {
  for (const purge of [false, true]) {
    const f = fixture(purge ? 'oc-engine-purge-yes-' : 'oc-engine-purge-no-');
    try {
      assert.equal(f.install().status, 0, 'baseline install');
      const recorded = `${f.cfg}.bak-oc-harness-setup-20000101-000000`;
      mkdirSync(recorded, { recursive: true });
      writeFileSync(path.join(recorded, 'keep.txt'), 'x\n');
      recordPriorBackup(f.cfg, recorded);
      const unrecorded = `${f.cfg}.bak-oc-harness-setup-20010101-000000`;
      mkdirSync(unrecorded, { recursive: true });
      writeFileSync(path.join(unrecorded, 'keep.txt'), 'u\n');
      const otherSibling = `${f.cfg}.bak-other-keep`;
      mkdirSync(otherSibling, { recursive: true });
      writeFileSync(path.join(otherSibling, 'keep.txt'), 'y\n');
      const args = purge ? ['setup', '--uninstall', '--purge-backups'] : ['setup', '--uninstall'];
      const r = f.run(args);
      assert.equal(r.status, 0, `uninstall (purge=${purge}) exit ${r.status}\n${r.stdout}\n${r.stderr}`);
      assert.equal(existsSync(recorded), !purge, purge ? 'recorded backup purged with the flag' : 'recorded backup kept without the flag');
      assert.ok(existsSync(unrecorded), 'unrecorded prefixed dir survives even flagged');
      assert.equal(readFileSync(path.join(unrecorded, 'keep.txt'), 'utf8'), 'u\n', 'unrecorded contents intact');
      assert.ok(existsSync(otherSibling), 'non-matching sibling is never purged');
    } finally { rmSync(f.base, { recursive: true, force: true }); }
  }
});

/* 4b — purge never rmSyncs through a junction (choice: skip + warn). */
test('--purge-backups skips a junction backup and warns; sentinel survives', { skip: WIN_SKIP, timeout: 300000 }, () => {
  const f = fixture('oc-engine-purge-junction-');
  try {
    assert.equal(f.install().status, 0, 'baseline install');
    const sentinel = path.join(f.base, 'sentinel');
    mkdirSync(sentinel, { recursive: true });
    writeFileSync(path.join(sentinel, 'keep.txt'), 'alive\n');
    const junction = `${f.cfg}.bak-oc-harness-setup-junction`;
    symlinkSync(sentinel, junction, 'junction');
    recordPriorBackup(f.cfg, junction);
    const r = f.run(['setup', '--uninstall', '--purge-backups']);
    assert.equal(r.status, 0, `uninstall exit ${r.status}\n${r.stdout}\n${r.stderr}`);
    assert.equal(readFileSync(path.join(sentinel, 'keep.txt'), 'utf8'), 'alive\n', 'linked tree outside the parent survives');
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

/* 5 — doctor passthrough: exit 0 clean / 1 FAIL / 2 DRIFT, writes nothing. */
test('doctor subcommand propagates 0/1/2 and writes nothing', { skip: WIN_SKIP, timeout: 300000 }, () => {
  const f = fixture('oc-engine-doctor-');
  try {
    const deny = (action, contains) => ({ action, resource: `*${contains}*`, effect: 'deny' });
    const permissions = [
      { action: 'skill', resource: '*', effect: 'deny' },
      { action: 'skill', resource: 'x', effect: 'allow' },
      deny('shell', 'Format-Volume'), deny('shell', 'Clear-Disk'),
      ...['secrets', '.env', 'service.json'].flatMap((s) =>
        ['read', 'edit', 'external_directory', 'shell'].map((a) => deny(a, s))),
    ];
    const cfg = makeDoctorFixture(f.base, { permissions });
    rmSync(path.join(cfg, 'scripts'), { recursive: true, force: true });
    mkdirSync(path.join(cfg, '.docs'), { recursive: true });
    writeFileSync(path.join(cfg, '.docs', 'unwired.md'), 'Model routing is currently unwired.\n');
    const env = { OPENCODE_CONFIG_DIR: cfg, FAKE_OPENCODE_CONFIG: cfg, PATH: fakePath(f.fakeBin) };
    const runDoctor = () => runCli(['doctor', '-ConfigDir', cfg], { env, cwd: f.base });
    const before = snapshotTree(cfg);
    const clean = runDoctor();
    assert.equal(clean.status, 0, `clean exit ${clean.status}\n${clean.stdout}\n${clean.stderr}`);
    assert.deepEqual(snapshotTree(cfg), before, 'doctor wrote nothing');
    rmSync(path.join(cfg, 'AGENTS.md'));
    const fail = runDoctor();
    assert.equal(fail.status, 1, `missing AGENTS.md exit ${fail.status}\n${fail.stdout}\n${fail.stderr}`);
    writeFileSync(path.join(cfg, 'AGENTS.md'), '# test contract\n');
    // DRIFT: the delegated CLI answers an unrecognised shape.
    const driftBin = path.join(f.base, 'driftbin');
    mkdirSync(driftBin, { recursive: true });
    writeFileSync(path.join(driftBin, 'fake-drift.mjs'), [
      'const a = process.argv.slice(2);',
      "const out = (s) => process.stdout.write(s + '\\n');",
      "if (a[0] === 'debug' && a[1] === 'config') out('not-json-shape');",
      "else if (a[0] === 'debug' && a[1] === 'agents') out(JSON.stringify([{ id: 'orchestrator', name: 'Orchestrator', mode: 'primary' }]));",
      "else if (a[0] === 'plugin') out('No plugins found');",
      "else if (a[0] === 'mcp') out('No MCP servers configured');",
      "else out('opencode v2.2.0');",
      '',
    ].join('\n'));
    writeFileSync(path.join(driftBin, 'opencode.cmd'), '@echo off\r\nnode "%~dp0fake-drift.mjs" %*\r\n');
    const drift = runCli(['doctor', '-ConfigDir', cfg], {
      env: { ...env, PATH: fakePath(driftBin) }, cwd: f.base,
    });
    assert.equal(drift.status, 2, `drift exit ${drift.status}\n${drift.stdout}\n${drift.stderr}`);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

/* 1b — evolve downgrade guard + journal entry merge. */
function cleanTree(f) {
  const cfg = makeDoctorFixture(f.base, { permissions: cleanPermissions() });
  mkdirSync(path.join(cfg, '.docs'), { recursive: true });
  writeFileSync(path.join(cfg, '.docs', 'unwired.md'), 'Model routing is currently unwired.\n');
  mkdirSync(path.join(cfg, 'skills', 'playbook'), { recursive: true });
  writeFileSync(path.join(cfg, 'skills', 'playbook', 'SKILL.md'), [
    '---', 'name: playbook', 'description: "playbook router"', '---', '',
    '# playbook', '', '| Task | Playbook |', '|---|---|', '',
  ].join('\n'));
  writeFileSync(path.join(cfg, 'commands', 'playbook.md'), [
    '---', 'description: playbook command', '---', '# playbook', '',
  ].join('\n'));
  return cfg;
}
function writeManifestFile(cfg, version, files) {
  writeFileSync(path.join(cfg, 'oc-harness-setup.manifest.json'), JSON.stringify({
    package: 'oc-harness-setup', version, created: new Date(0).toISOString(), configDir: cfg, files,
  }, null, 2));
}

test('evolve aborts on a newer manifest version; --allow-downgrade writes at package version', { skip: WIN_SKIP, timeout: 300000 }, () => {
  const f = fixture('oc-engine-evolve-guard-');
  try {
    cleanTree(f);
    writeManifestFile(f.cfg, '99.0.0', []);
    const before = snapshotTree(f.cfg);
    const blocked = f.run(['evolve', 'skill', 'guard-x', '--title', 'Guard', '--description', 'Guard skill']);
    assert.equal(blocked.status, 1, `evolve exit ${blocked.status}\n${blocked.stdout}\n${blocked.stderr}`);
    const out = `${blocked.stdout || ''}\n${blocked.stderr || ''}`;
    assert.ok(out.includes('99.0.0'), 'prior version named');
    assert.ok(out.includes(EXPECTED_VERSION), 'package version named');
    assert.ok(out.includes('--allow-downgrade'), 'override named');
    assert.deepEqual(snapshotTree(f.cfg), before, 'zero writes on the abort');
    const ok = f.run(['evolve', 'skill', 'guard-x', '--title', 'Guard', '--description', 'Guard skill', '--allow-downgrade']);
    assert.equal(ok.status, 0, `override exit ${ok.status}\n${ok.stdout}\n${ok.stderr}`);
    const manifest = JSON.parse(readFileSync(path.join(f.cfg, 'oc-harness-setup.manifest.json'), 'utf8'));
    assert.equal(manifest.version, EXPECTED_VERSION, 'journal claims the writing pack version, not 99.0.0');
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('evolve journal merge preserves prior entry fields (newPath/archivedTo/prevHash)', { skip: WIN_SKIP, timeout: 300000 }, () => {
  const f = fixture('oc-engine-evolve-merge-');
  try {
    cleanTree(f);
    writeManifestFile(f.cfg, EXPECTED_VERSION, [{
      path: 'opencode.jsonc', hash: 'oldhash', action: 'merged',
      prevHash: 'prevhash123', newPath: 'opencode.jsonc.new',
      archivedTo: 'state/archive/legacy-0.3.x/opencode.jsonc',
    }]);
    const r = f.run(['evolve', 'skill', 'merge-x', '--title', 'Merge', '--description', 'Merge skill']);
    assert.equal(r.status, 0, `evolve exit ${r.status}\n${r.stdout}\n${r.stderr}`);
    const entries = journalFor(f.cfg, 'opencode.jsonc');
    assert.equal(entries.length, 1, 'one journal entry for the amended config');
    assert.equal(entries[0].action, 'evolved-merged', 'amend journaled as evolved-merged');
    assert.equal(entries[0].prevHash, 'prevhash123', 'prior prevHash preserved');
    assert.equal(entries[0].newPath, 'opencode.jsonc.new', 'prior newPath preserved');
    assert.equal(entries[0].archivedTo, 'state/archive/legacy-0.3.x/opencode.jsonc', 'prior archivedTo preserved');
    assert.equal(entries[0].hash, shaFile(path.join(f.cfg, 'opencode.jsonc')), 'hash updated to evolved bytes');
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

/* 2b — doctor -ConfigDir=<path> form and trailing valueless form. */
test('doctor honors -ConfigDir=<path> and rejects a trailing valueless -ConfigDir with exit 2', { skip: WIN_SKIP, timeout: 300000 }, () => {
  const f = fixture('oc-engine-doctor-forms-');
  try {
    const cfg = cleanTree(f);
    const wrong = path.join(f.base, 'wrongcfg');
    mkdirSync(wrong, { recursive: true });
    const binDir = path.join(f.base, 'formbin');
    mkdirSync(binDir, { recursive: true });
    writeFileSync(path.join(binDir, 'fake-form.mjs'), [
      'const a = process.argv.slice(2);',
      "const out = (s) => process.stdout.write(s + '\\n');",
      "if (a[0] === '--version') out('opencode v2.2.0');",
      "else if (a[0] === 'debug' && a[1] === 'paths') out('config = ' + (process.env.FAKE_WRONG ?? ''));",
      "else if (a[0] === 'debug' && a[1] === 'config') out(JSON.stringify([{ type: 'document', path: (process.env.FAKE_RIGHT ?? '') + '/opencode.jsonc' }]));",
      "else if (a[0] === 'debug' && a[1] === 'agents') out(JSON.stringify([{ id: 'orchestrator', name: 'Orchestrator', mode: 'primary' }]));",
      "else if (a[0] === 'plugin') out('No plugins found');",
      "else if (a[0] === 'mcp') out('No MCP servers configured');",
      "else { process.stderr.write('fake: unknown ' + a.join(' ') + '\\n'); process.exitCode = 1; }",
      '',
    ].join('\n'));
    writeFileSync(path.join(binDir, 'opencode.cmd'), '@echo off\r\nnode "%~dp0fake-form.mjs" %*\r\n');
    const env = { PATH: fakePath(binDir), FAKE_WRONG: wrong, FAKE_RIGHT: cfg, OPENCODE_CONFIG_DIR: wrong };
    const eqForm = runCli(['doctor', `-ConfigDir=${cfg}`], { env, cwd: f.base });
    assert.equal(eqForm.status, 0, `=-form exit ${eqForm.status}\n${eqForm.stdout}\n${eqForm.stderr}`);
    const trailing = runCli(['doctor', '-ConfigDir'], { env, cwd: f.base });
    assert.equal(trailing.status, 2, `trailing valueless exit ${trailing.status}\n${trailing.stdout}\n${trailing.stderr}`);
    assert.ok(`${trailing.stdout || ''}\n${trailing.stderr || ''}`.includes('-ConfigDir'), 'usage error names -ConfigDir');
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

/* 7 — atomicInstall rollback failure names the surviving aside copy. */
test('rollback rename failure names aside path + original cause; aside bytes intact, dest missing', { skip: WIN_SKIP, timeout: 300000 }, () => {
  const f = fixture('oc-engine-rollback-');
  try {
    const seeded = '{\n  "model": "keep-me"\n}\n';
    writeFileSync(path.join(f.cfg, 'opencode.jsonc'), seeded);
    const shim = path.join(f.base, 'rollback-fault.cjs');
    writeFileSync(shim, [
      "const fs = require('node:fs');",
      'const orig = fs.renameSync;',
      'let tmpFailed = false;',
      'let asideFailed = false;',
      'fs.renameSync = function (p, ...rest) {',
      "  const dest = String(rest[0] ?? '');",
      "  if (!tmpFailed && String(p).includes('.oc-harness-setup-tmp-') && dest.endsWith('opencode.jsonc')) {",
      '    tmpFailed = true;',
      "    const err = new Error('EACCES: injected tmp rename failure');",
      "    err.code = 'EACCES';",
      '    throw err;',
      '  }',
      "  if (!asideFailed && String(p).includes('.oc-harness-setup-aside-') && dest.endsWith('opencode.jsonc')) {",
      '    asideFailed = true;',
      "    const err = new Error('EPERM: injected rollback rename failure');",
      "    err.code = 'EPERM';",
      '    throw err;',
      '  }',
      '  return orig.call(fs, p, ...rest);',
      '};',
      '',
    ].join('\n'));
    const r = runCli(['setup'], { env: f.env, input: 'y\n', cwd: f.base, nodeArgs: ['--require', shim] });
    assert.equal(r.status, 1, `setup exit ${r.status}\n${r.stdout}\n${r.stderr}`);
    const out = `${r.stdout || ''}\n${r.stderr || ''}`;
    assert.ok(out.includes('injected tmp rename failure'), 'original failure preserved in the thrown error');
    assert.ok(out.includes('.oc-harness-setup-aside-'), 'surviving aside copy is named');
    assert.ok(!existsSync(path.join(f.cfg, 'opencode.jsonc')), 'dest is stated/left missing after the failed rollback');
    const aside = walkFiles(f.cfg).find((x) => x.includes('.oc-harness-setup-aside-'));
    assert.ok(aside, 'aside copy exists on disk');
    assert.equal(readFileSync(aside, 'utf8'), seeded, 'aside bytes are the intact original');
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

/* 6 — exit-code semantics by executed behavior (no header-text asserts).
 * Mapping: usage surfaces (unknown stage id, unknown argument) exit 2;
 * abort/failure surfaces (uninstall with no manifest) exit 1;
 * doctor surfaces (0/1/2) are asserted in the doctor tests above. */
test('exit codes by behavior: usage errors 2, aborts 1, version 0', { skip: WIN_SKIP, timeout: 120000 }, () => {
  const f = fixture('oc-engine-exitcodes-');
  try {
    const stage = f.run(['setup', '--stage', 'nope']);
    assert.equal(stage.status, 2, `unknown stage exit ${stage.status}\n${stage.stdout}\n${stage.stderr}`);
    assert.ok(`${stage.stdout || ''}\n${stage.stderr || ''}`.includes('preflight'), 'usage error names the valid stage ids');
    const unknown = f.run(['--bogus-arg']);
    assert.equal(unknown.status, 2, `unknown argument exit ${unknown.status}\n${unknown.stdout}\n${unknown.stderr}`);
    assert.ok(`${unknown.stdout || ''}\n${unknown.stderr || ''}`.includes('unknown argument: --bogus-arg'), 'abort surface names the argument');
    const noManifest = f.run(['setup', '--uninstall']);
    assert.equal(noManifest.status, 1, `uninstall-without-manifest exit ${noManifest.status}\n${noManifest.stdout}\n${noManifest.stderr}`);
    assert.ok(`${noManifest.stdout || ''}\n${noManifest.stderr || ''}`.includes('nothing to uninstall'), 'abort surface names the reason');
    const version = f.run(['--version']);
    assert.equal(version.status, 0, `version exit ${version.status}`);
    assert.equal(String(version.stdout || '').trim(), EXPECTED_VERSION, 'version surface prints the package version');
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});
