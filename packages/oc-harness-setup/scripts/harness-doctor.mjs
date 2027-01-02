#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';


const argv = process.argv.slice(2);
let fix = false;
let json = false;
let configDirArg = '';
for (let i = 0; i < argv.length; i++) {
  const flag = argv[i].toLowerCase();
  if (flag === '-fix') fix = true;
  else if (flag === '-json') json = true;
  else if (flag === '-configdir') configDirArg = argv[++i] ?? '';
}

if (process.platform !== 'win32') {
  console.error('harness-doctor supports Windows 10/11 only — macOS and Linux are not supported.');
  process.exit(2);
}
if (!(process.env.USERPROFILE ?? '').trim()) {
  console.error('USERPROFILE is not set — cannot resolve the Windows config home.');
  process.exit(2);
}

const root = configDirArg || path.join(process.env.USERPROFILE, '.config', 'opencode');

const requiredPaths = [
  { name: 'config (opencode.jsonc)', path: 'opencode.jsonc', kind: 'file' },
  { name: 'AGENTS.md', path: 'AGENTS.md', kind: 'file' },
  { name: 'agents', path: 'agents', kind: 'dir' },
  { name: 'commands', path: 'commands', kind: 'dir' },
  { name: 'skills', path: 'skills', kind: 'dir' },
  { name: 'reference', path: 'reference', kind: 'dir' },
  { name: 'state/lessons.md', path: 'state/lessons.md', kind: 'file' },
  { name: 'state/template.md', path: 'state/template.md', kind: 'file' },
  { name: 'Git exclusion policy', path: '.gitignore', kind: 'file' },
];

const remoteCatalogKeys = ['plugin', 'mcpServers', 'mcp_servers', 'skill_catalog', 'skills_catalog', 'remote_skills', 'skills_remote'];

const denyGates = [
  { action: 'shell', contains: 'Format-Volume' },
  { action: 'shell', contains: 'Clear-Disk' },
  { action: 'read', contains: 'secrets' },
  { action: 'edit', contains: 'secrets' },
  { action: 'external_directory', contains: 'secrets' },
  { action: 'shell', contains: 'secrets' },
  { action: 'read', contains: '.env' },
  { action: 'edit', contains: '.env' },
  { action: 'external_directory', contains: '.env' },
  { action: 'shell', contains: '.env' },
  { action: 'read', contains: 'service.json' },
  { action: 'edit', contains: 'service.json' },
  { action: 'external_directory', contains: 'service.json' },
  { action: 'shell', contains: 'service.json' },
];

const secretNamePattern = /(apikey|api_key|secret|password|bearer|credential)/i;


const eqCI = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const hasCI = (list, value) => list.some((item) => eqCI(item, value));
const sortUnique = (list) => [...new Set(list)].sort();

function isFile(p) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function listFiles(dir, filter = null) {
  if (!isDir(dir)) return [];
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((ent) => ent.isFile() && (!filter || filter.test(ent.name)))
      .map((ent) => ent.name);
  } catch {
    return [];
  }
}

function listDirs(dir) {
  if (!isDir(dir)) return [];
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((ent) => ent.isDirectory())
      .map((ent) => ent.name);
  } catch {
    return [];
  }
}

function safeText(p) {
  const normalized = String(p).replace(/\\/g, '/');
  if (/(^|\/)([.]secrets|\.env)(\/|$)|(^|\/)[^/]*\.env(\.|$)/i.test(normalized)) {
    const refusal = new Error(`refused to read secret-bearing path: ${p}`);
    refusal.code = 'SECRET_GUARD_REFUSED';
    throw refusal;
  }
  const text = readFileSync(p, 'utf8');
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function parseJsonc(text) {
  let out = '';
  let inString = false;
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === '\\') {
        i++;
        if (i < text.length) out += text[i];
      } else if (c === '"') {
        inString = false;
      }
      i++;
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
      i++;
      continue;
    }
    if (c === '/' && i + 1 < text.length) {
      const n = text[i + 1];
      if (n === '/') {
        while (i < text.length && text[i] !== '\n') i++;
        continue;
      }
      if (n === '*') {
        i += 2;
        while (i + 1 < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
        i += 2;
        continue;
      }
    }
    out += c;
    i++;
  }
  let stripped = '';
  let commaInString = false;
  let commaEscape = false;
  for (let i = 0; i < out.length; i++) {
    const c = out[i];
    if (commaInString) {
      stripped += c;
      if (commaEscape) commaEscape = false;
      else if (c === '\\') commaEscape = true;
      else if (c === '"') commaInString = false;
      continue;
    }
    if (c === '"') {
      commaInString = true;
      stripped += c;
      continue;
    }
    if (c === ',') {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j += 1;
      if (out[j] === '}' || out[j] === ']') continue;
    }
    stripped += c;
  }
  return JSON.parse(stripped.replace(/^\uFEFF/, ''));
}

function onPath(name) {
  const exts = (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    if (isFile(path.join(dir, name))) return true;
    for (const ext of exts) {
      if (isFile(path.join(dir, name + ext))) return true;
      if (isFile(path.join(dir, name + ext.toLowerCase()))) return true;
    }
  }
  return false;
}

function invokeCli(command, args) {
  const opts = { encoding: 'utf8', windowsHide: true };
  let res = spawnSync(command, args, opts);
  if (res.error && res.error.code === 'ENOENT' && process.platform === 'win32') {
    const comspec = process.env.ComSpec || 'cmd.exe';
    const retry = spawnSync(comspec, ['/d', '/s', '/c', command, ...args], opts);
    if (!retry.error) res = retry;
  }
  const lines = `${res.stdout ?? ''}${res.stderr ?? ''}`.split(/\r?\n/);
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return { exit: res.error ? -1 : (res.status ?? -1), lines };
}

function getMcpServerNames(mcpNode) {
  if (mcpNode === null || mcpNode === undefined) return [];
  if (typeof mcpNode !== 'object' || Array.isArray(mcpNode)) return ['<malformed>'];
  const container = mcpNode.servers !== null && mcpNode.servers !== undefined ? mcpNode.servers : mcpNode;
  if (typeof container !== 'object' || container === null || Array.isArray(container)) return ['<malformed>'];
  return Object.keys(container);
}

function pluginIdentity(entry) {
  if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
    const id = entry.package;
    if (typeof id === 'string' && id.trim() !== '') return id.trim();
  }
  return String(entry);
}

function getPermissionRules(config) {
  if (config === null || config === undefined || typeof config !== 'object') return [];
  const value = config.permissions;
  if (value === null || value === undefined) return [];
  if (typeof value === 'string') return [];
  return Array.isArray(value) ? value : [];
}

function getRegistryMcpNames(lines) {
  const names = [];
  for (const line of lines) {
    const text = String(line).replace(/^[\u2713\u2717\u00D7\u2022\u25CB\-\s]+/, '').trim();
    if (text === '') continue;
    const name = text.split(/\s+/).filter((tok) => tok !== '')[0];
    if (name && !/^(id|name|server|status|no)$/i.test(name)) names.push(String(name));
  }
  return sortUnique(names);
}

function testSecretPointer(value) {
  if (value === null || value === undefined) return true;
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (text === '') return true;
  return /^(\{[A-Za-z][A-Za-z0-9_-]*:[^}]*\}|\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*)$/.test(text);
}

function findSecretLikeProps(node, nodePath, hits = []) {
  if (node === null || node === undefined) return hits;
  if (Array.isArray(node)) {
    node.forEach((item, idx) => findSecretLikeProps(item, `${nodePath}[${idx}]`, hits));
    return hits;
  }
  if (typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      const childPath = nodePath ? `${nodePath}.${key}` : String(key);
      if (secretNamePattern.test(key)) hits.push({ path: childPath, pointer: testSecretPointer(value) });
      findSecretLikeProps(value, childPath, hits);
    }
  }
  return hits;
}

function getFrontmatterText(p) {
  if (!isFile(p)) return null;
  const lines = safeText(p).split(/\r?\n/);
  if (lines.length < 3 || lines[0].trim() !== '---') return null;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') return lines.slice(1, i).join('\n');
  }
  return null;
}

function getFrontmatterProblems(p, require = ['description']) {
  const problems = [];
  if (!isFile(p)) {
    problems.push('file missing');
    return problems;
  }
  const fm = getFrontmatterText(p);
  if (fm === null) {
    problems.push('no frontmatter block');
    return problems;
  }
  for (const req of require) {
    const m = fm.match(new RegExp(`^\\s*${req}\\s*:\\s*(.*)$`, 'im'));
    if (!m) problems.push(`frontmatter missing ${req}`);
    else if (m[1].trim() === '') problems.push(`frontmatter empty ${req}`);
  }
  return problems;
}

function getPlainScalarHazards(p) {
  const hazards = [];
  const fm = getFrontmatterText(p);
  if (fm === null) return hazards;
  for (const line of fm.split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const value = m[2].trim();
    if (value === '') continue;
    if (['>', '|', '>-', '|-', '>+', '|+'].some((tok) => eqCI(value, tok))) continue;
    if (value.startsWith('"') || value.startsWith("'")) continue;
    if (value.includes(': ')) hazards.push(line.replace(/\s+$/, ''));
  }
  return hazards;
}

function getLiveModelBinding(frontmatterText) {
  if (!frontmatterText || frontmatterText.trim() === '') return null;
  for (const line of frontmatterText.split(/\r?\n/)) {
    const m = line.match(/^\s*model\s*:\s*(.+?)\s*$/i);
    if (m) {
      const value = m[1].trim().replace(/^"+|"+$/g, '').replace(/^'+|'+$/g, '');
      if (value) return value;
    }
  }
  return null;
}

function getModelCatalog(p) {
  const ids = [];
  const bindings = [];
  let provider = '';
  if (!isFile(p)) return { ids, bindings, provider, found: false };
  const text = safeText(p);
  const providerMatch = text.match(/Model \(([A-Za-z0-9._-]+)\/<id>\)/i);
  provider = providerMatch ? providerMatch[1] : '';
  for (const m of text.matchAll(/^\|\s*\d+\s*\|\s*`([^`]+)`/gim)) ids.push(m[1].trim());
  if (providerMatch) {
    const escaped = provider.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const m of text.matchAll(new RegExp(`${escaped}/([A-Za-z0-9._-]+)`, 'gi'))) ids.push(m[1].trim());
  }
  for (const m of text.matchAll(/^\s*[-*]\s+`([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)`/gim)) bindings.push(m[1].trim());
  return { ids: sortUnique(ids), bindings: sortUnique(bindings), provider, found: true };
}

function testModelBinding(value, catalog) {
  let text = String(value);
  const hash = text.indexOf('#');
  if (hash >= 0) text = text.slice(0, hash);
  text = text.trim();
  const m = text.match(/^([A-Za-z0-9._-]+)\/([^/]+)$/);
  if (!m) return `model '${value}' is not a provider/id binding`;
  if (catalog.provider && catalog.provider.trim() !== '') {
    if (!eqCI(m[1], catalog.provider)) {
      return `model '${value}' uses provider '${m[1]}' but the catalog declares '${catalog.provider}'`;
    }
    if (!hasCI(catalog.ids, m[2])) return `model '${value}' does not resolve in reference/models.md`;
    return null;
  }
  if (catalog.bindings.length > 0) {
    if (hasCI(catalog.bindings, text)) return null;
    return `model '${value}' does not resolve in reference/models.md`;
  }
  return 'the model catalog declares neither shape: add `- `provider/model-id`` bullets, or a `Model (provider/<id>)` line plus `| n | `id` |` rows';
}

function getUnwiredRoutingDoc(docsRoot) {
  if (!isDir(docsRoot)) return null;
  for (const name of listFiles(docsRoot, /\.md$/i).sort().reverse()) {
    const text = safeText(path.join(docsRoot, name));
    if (/unwire[a-z]*\b[^.]{0,40}\bmodel\b|\bmodel\b[^.]{0,40}\bunwired\b/is.test(text)) return name;
  }
  return null;
}


const laws = [];

function addLaw(name, verdict, detail, proposal = '') {
  laws.push({ law: name, result: verdict, detail, proposal });
}

const configPath = path.join(root, 'opencode.jsonc');
const docsRoot = path.join(root, '.docs');
const agentsDir = path.join(root, 'agents');
const commandsDir = path.join(root, 'commands');
const skillsRoot = path.join(root, 'skills');
const catalogPath = path.join(root, 'reference', 'models.md');

const missingPaths = [];
for (const req of requiredPaths) {
  const full = path.join(root, req.path);
  if (req.kind === 'file') {
    if (!isFile(full)) missingPaths.push(req.path);
  } else if (!isDir(full)) missingPaths.push(req.path);
}
if (missingPaths.length === 0) {
  addLaw('required layout paths exist', 'PASS', `all present under ${root}`);
} else {
  addLaw(
    'required layout paths exist',
    'FAIL',
    `missing: ${missingPaths.join(', ')}`,
    `restore the missing harness paths (${missingPaths.join(', ')}) — the layout is declared at the top of scripts\\harness-doctor.mjs`
  );
}

let config = null;
if (!isFile(configPath)) {
  addLaw(
    'opencode.jsonc parses as JSONC',
    'FAIL',
    'opencode.jsonc is missing',
    'restore opencode.jsonc (the harness has no config without it)'
  );
} else {
  try {
    config = parseJsonc(safeText(configPath));
    addLaw('opencode.jsonc parses as JSONC', 'PASS', 'parsed as JSONC (comments and trailing commas stripped)');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    addLaw(
      'opencode.jsonc parses as JSONC',
      'FAIL',
      `JSONC parse failed: ${message}`,
      `fix the JSONC syntax error in opencode.jsonc: ${message}`
    );
  }
}
const configOk = config !== null && config !== undefined;

function addConfigDrift(name) {
  addLaw(name, 'DRIFT', 'not evaluated: opencode.jsonc is unparseable', 'fix the JSONC syntax error first (see the parse law above)');
}

if (configOk) {
  const badKeys = Object.keys(config).filter((key) => hasCI(remoteCatalogKeys, key));
  if (badKeys.length === 0) {
    addLaw(
      'no legacy remote-catalog keys in opencode.jsonc',
      'PASS',
      'no plugin/mcpServers/skill-catalog keys; plugins[] and mcp come from config + registry only'
    );
  } else {
    addLaw(
      'no legacy remote-catalog keys in opencode.jsonc',
      'FAIL',
      `legacy keys present: ${badKeys.join(', ')}`,
      `remove these keys from opencode.jsonc (${badKeys.join(', ')}) — see the package's own .docs`
    );
  }
} else {
  addConfigDrift('no legacy remote-catalog keys in opencode.jsonc');
}

const cli = onPath('opencode');
if (!cli) {
  addLaw(
    'opencode debug config resolves',
    'DRIFT',
    'opencode was not found on PATH',
    'install or repair the OpenCode V2 CLI, confirm it with `Get-Command opencode`, then re-run the doctor'
  );
  addLaw(
    'opencode debug agents resolves',
    'DRIFT',
    'opencode was not found on PATH',
    'install or repair the OpenCode V2 CLI, confirm it with `Get-Command opencode`, then re-run the doctor'
  );
} else {
  const cfgRun = invokeCli('opencode', ['debug', 'config']);
  if (cfgRun.exit !== 0) {
    addLaw(
      'opencode debug config resolves',
      'DRIFT',
      `opencode debug config exited ${cfgRun.exit}`,
      `repair the CLI/config handshake: ${cfgRun.lines.join(' ')}`
    );
  } else {
    try {
      const parsed = JSON.parse(cfgRun.lines.join('\n'));
      const entries = Array.isArray(parsed) ? parsed : [parsed];
      const docEntry = entries.filter(
        (entry) => entry && typeof entry === 'object' && eqCI(entry.type, 'document') && /opencode\.jsonc$/i.test(String(entry.path ?? ''))
      );
      if (docEntry.length > 0) {
        addLaw(
          'opencode debug config resolves',
          'PASS',
          'debug config exits 0 and lists opencode.jsonc as a document source'
        );
      } else {
        addLaw(
          'opencode debug config resolves',
          'FAIL',
          'debug config exits 0 but lists no opencode.jsonc document source',
          'check which config file the CLI is actually loading (path mismatch between the CLI and this harness root)'
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      addLaw(
        'opencode debug config resolves',
        'DRIFT',
        `debug config output was not parseable JSON: ${message}`,
        're-run `opencode debug config` by hand; the CLI output shape may have changed'
      );
    }
  }
  const agRun = invokeCli('opencode', ['debug', 'agents']);
  if (agRun.exit !== 0) {
    addLaw(
      'opencode debug agents resolves',
      'DRIFT',
      `opencode debug agents exited ${agRun.exit}`,
      `repair the CLI/agent handshake: ${agRun.lines.join(' ')}`
    );
  } else {
    try {
      const parsed = JSON.parse(agRun.lines.join('\n'));
      const roster = Array.isArray(parsed) ? parsed : [parsed];
      if (roster.length > 0) {
        addLaw(
          'opencode debug agents resolves',
          'PASS',
          `debug agents exits 0 and returns a parseable roster (${roster.length} entries)`
        );
      } else {
        addLaw(
          'opencode debug agents resolves',
          'FAIL',
          'debug agents exits 0 but returns an empty roster',
          'check agents\\ for missing or unparseable definitions'
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      addLaw(
        'opencode debug agents resolves',
        'DRIFT',
        `debug agents output was not parseable JSON: ${message}`,
        're-run `opencode debug agents` by hand; the CLI output shape may have changed'
      );
    }
  }
}

let configuredPlugins = [];
let configuredMcp = [];
if (configOk) {
  if (config.plugins !== null && config.plugins !== undefined) {
    configuredPlugins = Array.isArray(config.plugins) ? config.plugins : [config.plugins];
  }
  if (config.mcp !== null && config.mcp !== undefined) configuredMcp = getMcpServerNames(config.mcp);
}

if (!configOk) {
  addConfigDrift('every configured plugin resolves in the registry');
} else if (!cli) {
  addLaw(
    'every configured plugin resolves in the registry',
    'DRIFT',
    'not evaluated: opencode was not found on PATH',
    'install or repair the OpenCode V2 CLI, then re-run the doctor'
  );
} else {
  const pluginRun = invokeCli('opencode', ['plugin', 'list']);
  if (pluginRun.exit !== 0) {
    addLaw(
      'every configured plugin resolves in the registry',
      'DRIFT',
      `opencode plugin list exited ${pluginRun.exit}`,
      `re-run \`opencode plugin list\` by hand: ${pluginRun.lines.join(' ')}`
    );
  } else {
    const pluginText = pluginRun.lines.join('\n');
    const noPlugins = /No plugins found/i.test(pluginText);
    const pluginRows = pluginRun.lines.filter((line) => String(line).trim() !== '').slice(1);
    const unresolved = [];
    for (const entry of configuredPlugins) {
      const text = pluginIdentity(entry);
      let resolves = false;
      for (const row of pluginRows) {
        if (String(row).includes(text)) {
          resolves = true;
          break;
        }
        const firstCol = String(row).split(/\s+/).filter((tok) => tok !== '')[0];
        if (firstCol !== undefined && eqCI(firstCol, text)) {
          resolves = true;
          break;
        }
      }
      if (!resolves) unresolved.push(text);
    }
    if (unresolved.length > 0) {
      addLaw(
        'every configured plugin resolves in the registry',
        'FAIL',
        `configured plugins missing from the registry: ${unresolved.join(', ')}`,
        `reconcile each with the registry (install it, or remove it from plugins[] in opencode.jsonc): ${unresolved.join(', ')}`
      );
    } else if (noPlugins && configuredPlugins.length > 0) {
      addLaw(
        'every configured plugin resolves in the registry',
        'FAIL',
        `plugins are configured (${configuredPlugins.join(', ')}) but the registry reports none`,
        'reconcile plugins[] in opencode.jsonc with `opencode plugin list`'
      );
    } else {
      const pluginDetail =
        configuredPlugins.length === 0
          ? 'no plugins configured; registry agrees'
          : `configured plugins resolve: ${configuredPlugins.join(', ')}`;
      addLaw('every configured plugin resolves in the registry', 'PASS', pluginDetail);
    }
  }
}

if (!configOk) {
  addConfigDrift('configured MCP servers match the registry both directions');
} else if (!cli) {
  addLaw(
    'configured MCP servers match the registry both directions',
    'DRIFT',
    'not evaluated: opencode was not found on PATH',
    'install or repair the OpenCode V2 CLI, then re-run the doctor'
  );
} else {
  const mcpRun = invokeCli('opencode', ['mcp', 'list']);
  if (mcpRun.exit !== 0) {
    addLaw(
      'configured MCP servers match the registry both directions',
      'DRIFT',
      `opencode mcp list exited ${mcpRun.exit}`,
      `re-run \`opencode mcp list\` by hand: ${mcpRun.lines.join(' ')}`
    );
  } else {
    const mcpNoServers = /No MCP servers configured/i.test(mcpRun.lines.join('\n'));
    const registryNames = mcpNoServers ? [] : getRegistryMcpNames(mcpRun.lines);
    const mcpProblems = [];
    for (const name of configuredMcp) {
      if (!hasCI(registryNames, name)) mcpProblems.push(`declared server '${name}' is not registered`);
    }
    if (mcpNoServers && configuredMcp.length > 0) {
      mcpProblems.push(`declared MCP servers are not registered: ${configuredMcp.join(', ')}`);
    }
    const undeclaredRegistrations = registryNames.filter((name) => !hasCI(configuredMcp, name));
    if (undeclaredRegistrations.length > 0 && configuredMcp.length > 0) {
      mcpProblems.push(`registered servers not declared in opencode.jsonc: ${undeclaredRegistrations.join(', ')}`);
    }
    if (mcpProblems.length > 0) {
      addLaw(
        'configured MCP servers match the registry both directions',
        'FAIL',
        mcpProblems.join('; '),
        `run from ${root} (project configs in cwd merge into the registry); then reconcile the mcp block in opencode.jsonc with \`opencode mcp list\` (see the package's own .docs): ${mcpProblems.join('; ')}`
      );
    } else if (undeclaredRegistrations.length > 0) {
      addLaw(
        'configured MCP servers match the registry both directions',
        'PASS',
        `no MCP servers declared in opencode.jsonc; the registry reports machine-global servers it has not adopted: ${undeclaredRegistrations.join(', ')} (add an mcp block to adopt them)`
      );
    } else {
      const mcpDetail =
        registryNames.length === 0
          ? 'no MCP servers declared or registered'
          : `declared and registered agree: ${registryNames.join(', ')}`;
      addLaw('configured MCP servers match the registry both directions', 'PASS', mcpDetail);
    }
  }
}

const agentFiles = listFiles(agentsDir, /\.md$/i);
if (agentFiles.length === 0) {
  addLaw(
    'agent model bindings resolve in reference/models.md',
    'FAIL',
    'no agent markdown files found',
    'restore the agent definitions under agents\\'
  );
} else {
  const agentFileProblems = [];
  for (const name of agentFiles) {
    for (const problem of getFrontmatterProblems(path.join(agentsDir, name), ['description'])) {
      agentFileProblems.push(`${name}: ${problem}`);
    }
  }
  const catalog = getModelCatalog(catalogPath);
  const liveBindings = [];
  const bindingProblems = [];
  for (const name of agentFiles) {
    const binding = getLiveModelBinding(getFrontmatterText(path.join(agentsDir, name)));
    if (binding === null) continue;
    liveBindings.push(name.slice(0, -3));
    if (!catalog.found || (catalog.ids.length === 0 && catalog.bindings.length === 0)) {
      bindingProblems.push(
        `${name}: live model '${binding}' cannot be resolved because reference/models.md is missing or lists no models`
      );
      continue;
    }
    const reason = testModelBinding(binding, catalog);
    if (reason !== null) bindingProblems.push(`${name}: ${reason}`);
  }
  const allProblems = [...agentFileProblems, ...bindingProblems];
  if (allProblems.length > 0) {
    addLaw(
      'agent model bindings resolve in reference/models.md',
      'FAIL',
      allProblems.join('; '),
      `point each live model binding at an id in reference/models.md, or comment it out again: ${allProblems.join('; ')}`
    );
  } else if (liveBindings.length === 0) {
    const unwiredDoc = getUnwiredRoutingDoc(docsRoot);
    if (unwiredDoc === null) {
      addLaw(
        'agent model bindings resolve in reference/models.md',
        'FAIL',
        'no agent file carries a live model binding and no .docs record documents unwired routing',
        'restore the model bindings in agents\\*.md, or record the unwired-routing decision in .docs'
      );
    } else {
      addLaw(
        'agent model bindings resolve in reference/models.md',
        'PASS',
        `${agentFiles.length} agent files valid; no live model bindings (routing unwired, documented in .docs\\${unwiredDoc})`
      );
    }
  } else {
    const partialWired = agentFiles.map((name) => name.slice(0, -3)).filter((base) => !hasCI(liveBindings, base));
    if (partialWired.length > 0) {
      addLaw(
        'agent model bindings resolve in reference/models.md',
        'FAIL',
        `mixed model routing: ${liveBindings.length} agents carry a live binding and ${partialWired.length} do not (${partialWired.join(', ')})`,
        'finish or revert the partial re-wiring: one consistent state (all unwired and documented, or every agent bound to a resolving model)'
      );
    } else {
      addLaw(
        'agent model bindings resolve in reference/models.md',
        'PASS',
        `${agentFiles.length} agent files valid; every live model binding resolves in reference/models.md`
      );
    }
  }
}

const skillProblems = [];
const localSkillIds = [];
if (isDir(skillsRoot)) {
  for (const dirName of listDirs(skillsRoot).filter((name) => !name.startsWith('_'))) {
    const skillPath = path.join(skillsRoot, dirName, 'SKILL.md');
    for (const problem of getFrontmatterProblems(skillPath, ['name', 'description'])) {
      skillProblems.push(`${dirName}: ${problem}`);
    }
    const skillFrontmatter = getFrontmatterText(skillPath);
    if (skillFrontmatter !== null) {
      const m = skillFrontmatter.match(/^\s*name:\s*(\S.*?)\s*$/im);
      if (m) {
        const skillName = m[1].trim().replace(/^"+|"+$/g, '').replace(/^'+|'+$/g, '');
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(skillName)) {
          skillProblems.push(`${dirName}: skill name is not a V2-safe ID (${skillName})`);
        } else if (!eqCI(skillName, dirName)) {
          skillProblems.push(`${dirName}: frontmatter name does not match directory (${skillName})`);
        } else {
          localSkillIds.push(skillName);
        }
      }
    }
  }
} else {
  skillProblems.push('local skills directory missing');
}
const duplicateSkillIds = [];
for (const id of localSkillIds) {
  if (duplicateSkillIds.some((seen) => eqCI(seen, id))) continue;
  if (localSkillIds.filter((other) => eqCI(other, id)).length > 1) duplicateSkillIds.push(id);
}
if (duplicateSkillIds.length > 0) skillProblems.push(`duplicate local skill IDs: ${duplicateSkillIds.join(', ')}`);
if (!configOk) {
  addConfigDrift('local skills match the fail-closed allowlist both directions');
} else if (skillProblems.length > 0 || localSkillIds.length === 0) {
  const skillDetail = skillProblems.length > 0 ? skillProblems.join('; ') : 'no local skill IDs found';
  addLaw(
    'local skills match the fail-closed allowlist both directions',
    'FAIL',
    skillDetail,
    `repair the skill directories or their frontmatter under skills\\: ${skillDetail}`
  );
} else {
  const permissions = getPermissionRules(config);
  const skillRules = permissions.filter((rule) => rule && eqCI(rule.action, 'skill'));
  const wildcardDeny = skillRules.filter((rule) => eqCI(rule.resource, '*') && eqCI(rule.effect, 'deny'));
  const allowedSkillIds = skillRules.filter((rule) => eqCI(rule.effect, 'allow') && !eqCI(rule.resource, '*')).map((rule) => rule.resource);
  const missingSkillAllows = localSkillIds.filter((id) => !hasCI(allowedSkillIds, id));
  const staleSkillAllows = allowedSkillIds.filter((id) => !hasCI(localSkillIds, id));
  if (wildcardDeny.length === 0 || missingSkillAllows.length > 0 || staleSkillAllows.length > 0) {
    const allowReasons = [];
    if (wildcardDeny.length === 0) allowReasons.push('missing skill:* deny');
    if (missingSkillAllows.length > 0) allowReasons.push(`orphan skill dirs with no allow entry: ${missingSkillAllows.join(', ')}`);
    if (staleSkillAllows.length > 0) allowReasons.push(`dangling allow entries with no directory: ${staleSkillAllows.join(', ')}`);
    addLaw(
      'local skills match the fail-closed allowlist both directions',
      'FAIL',
      allowReasons.join('; '),
      `reconcile skills\\ with the skill allow entries in opencode.jsonc (orphan dir or dangling allow): ${allowReasons.join('; ')}`
    );
  } else {
    addLaw(
      'local skills match the fail-closed allowlist both directions',
      'PASS',
      `wildcard skill deny plus exact allow for all ${localSkillIds.length} local IDs; no stale allows`
    );
  }
}

if (!configOk) {
  addConfigDrift('no secret-like property names in opencode.jsonc');
} else {
  const secretHits = findSecretLikeProps(config, '');
  const literalHits = secretHits.filter((hit) => !hit.pointer).map((hit) => hit.path);
  const pointerHits = secretHits.filter((hit) => hit.pointer).map((hit) => hit.path);
  if (literalHits.length > 0) {
    addLaw(
      'no secret-like property names in opencode.jsonc',
      'FAIL',
      `literal secret values at: ${literalHits.join(', ')}`,
      `replace each with a pointer (\`{env:...}\` or \`{file:...}\`) or move it to the secret store: ${literalHits.join(', ')}`
    );
  } else {
    let passDetail = 'no literal secret values under a secret-like property name';
    if (pointerHits.length > 0) passDetail += ` (pointer(s) accepted: ${pointerHits.join(', ')})`;
    addLaw('no secret-like property names in opencode.jsonc', 'PASS', passDetail);
  }
}

if (!configOk) {
  addConfigDrift('deny set survives --auto');
} else {
  const permissions = getPermissionRules(config);
  if (permissions.length === 0) {
    addLaw(
      'deny set survives --auto',
      'FAIL',
      'permissions block missing; dependent boundary checks cannot be trusted',
      'restore the permissions block in opencode.jsonc'
    );
  } else {
    const gateProblems = [];
    for (const gate of denyGates) {
      const hit = permissions.filter(
        (rule) =>
          rule &&
          eqCI(rule.action, gate.action) &&
          eqCI(rule.effect, 'deny') &&
          String(rule.resource ?? '').toLowerCase().includes(gate.contains.toLowerCase())
      );
      if (hit.length === 0) gateProblems.push(`${gate.action} deny missing for '*${gate.contains}*'`);
    }
    const skillWildcardDeny = permissions.filter(
      (rule) => rule && eqCI(rule.action, 'skill') && eqCI(rule.resource, '*') && eqCI(rule.effect, 'deny')
    );
    if (skillWildcardDeny.length === 0) gateProblems.push("skill deny missing for '*' (unknown skills must fail closed)");
    if (gateProblems.length === 0) {
      addLaw(
        'deny set survives --auto',
        'PASS',
        'disk-destroy and credential denies hold (deny survives --auto); unknown skills fail closed; file contents were not read'
      );
    } else {
      addLaw(
        'deny set survives --auto',
        'FAIL',
        gateProblems.join('; '),
        `restore the deny rules in the permissions array (deny is the only gate that holds under --auto): ${gateProblems.join('; ')}`
      );
    }
  }
}

if (!configOk) {
  addConfigDrift('hard denies come after same-action allows');
} else {
  const permissions = getPermissionRules(config);
  if (permissions.length === 0) {
    addLaw(
      'hard denies come after same-action allows',
      'FAIL',
      'permissions block missing; ordering cannot be evaluated',
      'restore the permissions block in opencode.jsonc'
    );
  } else {
    const orderProblems = [];
    for (const gate of denyGates) {
      if (eqCI(gate.action, 'skill')) continue;
      let firstDeny = -1;
      for (let i = 0; i < permissions.length; i++) {
        const rule = permissions[i];
        if (
          rule &&
          eqCI(rule.action, gate.action) &&
          eqCI(rule.effect, 'deny') &&
          String(rule.resource ?? '').toLowerCase().includes(gate.contains.toLowerCase())
        ) {
          firstDeny = i;
          break;
        }
      }
      if (firstDeny < 0) continue;
      for (let i = firstDeny + 1; i < permissions.length; i++) {
        const rule = permissions[i];
        if (rule && eqCI(rule.action, gate.action) && eqCI(rule.effect, 'allow')) {
          orderProblems.push(
            `${gate.action} allow '${rule.resource}' at index ${i} trails the deny for '*${gate.contains}*' at index ${firstDeny}`
          );
        }
      }
    }
    if (orderProblems.length === 0) {
      addLaw(
        'hard denies come after same-action allows',
        'PASS',
        'every hard deny trails all same-action allows (skill allowlist exempt by design)'
      );
    } else {
      addLaw(
        'hard denies come after same-action allows',
        'FAIL',
        orderProblems.join('; '),
        `move each trailing allow above its deny, or convert it to ask/deny: ${orderProblems.join('; ')}`
      );
    }
  }
}

if (!configOk) {
  addConfigDrift('no broad shell allows');
} else {
  const permissions = getPermissionRules(config);
  if (permissions.length === 0) {
    addLaw(
      'no broad shell allows',
      'FAIL',
      'permissions block missing; broad allows cannot be evaluated',
      'restore the permissions block in opencode.jsonc'
    );
  } else {
    const shellAllows = permissions
      .filter((rule) => rule && eqCI(rule.action, 'shell') && eqCI(rule.effect, 'allow'))
      .map((rule) => rule.resource);
    const broadProblems = [];
    for (const r of shellAllows) {
      if (eqCI(r, 'node *') || eqCI(r, 'git *')) broadProblems.push(`broad shell allow '${r}'`);
    }
    const bareCount = shellAllows.filter((r) => eqCI(r, '*')).length;
    if (bareCount > 1) {
      broadProblems.push(
        `multiple bare '*' shell allows (${bareCount}); only the single documented unattended-shell default is permitted`
      );
    }
    if (broadProblems.length > 0) {
      addLaw(
        'no broad shell allows',
        'FAIL',
        broadProblems.join('; '),
        `replace each with narrow allows (e.g. 'node --version', 'git status *'): ${broadProblems.join('; ')}`
      );
    } else {
      const broadDetail =
        bareCount === 1
          ? "no node */git * shell allows; single documented bare '*' shell default (compensation proven by the deny-set law)"
          : 'no node */git */bare-* shell allows';
      addLaw('no broad shell allows', 'PASS', broadDetail);
    }
  }
}

if (!configOk) {
  addConfigDrift('skill allow entries match local skill IDs both directions');
} else {
  const permissions = getPermissionRules(config);
  const allowIds = sortUnique(
    permissions
      .filter((rule) => rule && eqCI(rule.action, 'skill') && eqCI(rule.effect, 'allow') && !eqCI(rule.resource, '*'))
      .map((rule) => rule.resource)
  );
  const localIds = sortUnique(localSkillIds);
  if (localIds.length === 0 && allowIds.length === 0) {
    addLaw(
      'skill allow entries match local skill IDs both directions',
      'FAIL',
      'no local skill IDs and no skill allow entries; the fail-closed allowlist has nothing to hold',
      'restore the skill directories under skills\\ and their allow entries in opencode.jsonc'
    );
  } else {
    const orphanDirs = localIds.filter((id) => !hasCI(allowIds, id));
    const danglingAllows = allowIds.filter((id) => !hasCI(localIds, id));
    if (orphanDirs.length > 0 || danglingAllows.length > 0) {
      const matchReasons = [];
      if (orphanDirs.length > 0) matchReasons.push(`orphan skill dirs with no allow entry: ${orphanDirs.join(', ')}`);
      if (danglingAllows.length > 0) matchReasons.push(`dangling allow entries with no directory: ${danglingAllows.join(', ')}`);
      addLaw(
        'skill allow entries match local skill IDs both directions',
        'FAIL',
        matchReasons.join('; '),
        `reconcile skills\\ with the skill allow entries in opencode.jsonc: ${matchReasons.join('; ')}`
      );
    } else {
      addLaw(
        'skill allow entries match local skill IDs both directions',
        'PASS',
        `allow entries and local skill IDs agree as sets (${localIds.length} IDs each way)`
      );
    }
  }
}

const commandFiles = listFiles(commandsDir, /\.md$/i);
const fmProblems = [];
for (const name of agentFiles) {
  for (const problem of getFrontmatterProblems(path.join(agentsDir, name), ['description', 'steps'])) {
    fmProblems.push(`agents\\${name}: ${problem}`);
  }
}
for (const name of commandFiles) {
  for (const problem of getFrontmatterProblems(path.join(commandsDir, name), ['description'])) {
    fmProblems.push(`commands\\${name}: ${problem}`);
  }
}
if (agentFiles.length === 0 && commandFiles.length === 0) {
  addLaw(
    'agents and commands carry the conventional frontmatter',
    'FAIL',
    'no agent or command markdown files found',
    'restore the agent definitions under agents\\ and commands under commands\\'
  );
} else if (fmProblems.length > 0) {
  addLaw(
    'agents and commands carry the conventional frontmatter',
    'FAIL',
    fmProblems.join('; '),
    `add the missing frontmatter keys (agents need description+steps, commands need description): ${fmProblems.join('; ')}`
  );
} else {
  addLaw(
    'agents and commands carry the conventional frontmatter',
    'PASS',
    `${agentFiles.length} agent files carry description+steps; ${commandFiles.length} command files carry description`
  );
}

const skillLoadProblems = [];
const skillDirs = [];
if (isDir(skillsRoot)) {
  skillDirs.push(...listDirs(skillsRoot).filter((name) => !eqCI(name, '_shared')));
} else {
  skillLoadProblems.push('local skills directory missing');
}
for (const dirName of skillDirs) {
  const skillPath = path.join(skillsRoot, dirName, 'SKILL.md');
  if (!isFile(skillPath)) {
    skillLoadProblems.push(`${dirName}: SKILL.md missing`);
    continue;
  }
  const fm = getFrontmatterText(skillPath);
  if (fm === null) {
    skillLoadProblems.push(`${dirName}: no parseable frontmatter block (leading --- ... ---)`);
    continue;
  }
  for (const req of ['name', 'description']) {
    const m = fm.match(new RegExp(`^${req}\\s*:\\s*(.*)$`, 'im'));
    if (!m) skillLoadProblems.push(`${dirName}: frontmatter missing ${req}`);
    else if (m[1].trim() === '') skillLoadProblems.push(`${dirName}: frontmatter empty ${req}`);
  }
  const nameMatch = fm.match(/^name\s*:\s*(\S.*?)\s*$/im);
  if (nameMatch) {
    const skillName = nameMatch[1].trim().replace(/^"+|"+$/g, '').replace(/^'+|'+$/g, '');
    if (!eqCI(skillName, dirName)) skillLoadProblems.push(`${dirName}: name '${skillName}' does not match the directory`);
  }
  for (const hazard of getPlainScalarHazards(skillPath)) {
    skillLoadProblems.push(`${dirName}: unquoted scalar contains ': ' (YAML-breaking) - ${hazard}`);
  }
}
if (skillDirs.length === 0 && skillLoadProblems.length === 0) {
  addLaw(
    'every skill carries a loadable SKILL.md',
    'FAIL',
    'no skill directories found under skills\\',
    'restore the skill directories under skills\\'
  );
} else if (skillLoadProblems.length > 0) {
  addLaw(
    'every skill carries a loadable SKILL.md',
    'FAIL',
    skillLoadProblems.join('; '),
    `repair the skill frontmatter (name must match the directory; quote or block-scalar any value containing ': '). This is a targeted heuristic, not a full YAML parser: ${skillLoadProblems.join('; ')}`
  );
} else {
  addLaw(
    'every skill carries a loadable SKILL.md',
    'PASS',
    `${skillDirs.length} skill dirs each carry SKILL.md with name+description and no YAML-breaking plain scalar`
  );
}

const commandIds = sortUnique(listFiles(commandsDir, /\.md$/i).map((name) => name.slice(0, -3)));
const skillDirIds = sortUnique(listDirs(skillsRoot).filter((name) => !eqCI(name, '_shared')));
if (commandIds.length === 0 && skillDirIds.length === 0) {
  addLaw(
    'command IDs and skill IDs are 1:1 both ways',
    'FAIL',
    'no command files and no skill directories found',
    'restore the commands under commands\\ and the skill directories under skills\\'
  );
} else {
  const orphanCommands = commandIds.filter((id) => !hasCI(skillDirIds, id));
  const orphanSkills = skillDirIds.filter((id) => !hasCI(commandIds, id));
  if (orphanCommands.length > 0 || orphanSkills.length > 0) {
    const seamReasons = [];
    if (orphanCommands.length > 0) seamReasons.push(`orphan commands with no skill: ${orphanCommands.join(', ')}`);
    if (orphanSkills.length > 0) seamReasons.push(`orphan skills with no command: ${orphanSkills.join(', ')}`);
    addLaw(
      'command IDs and skill IDs are 1:1 both ways',
      'FAIL',
      seamReasons.join('; '),
      `reconcile commands\\ basenames with skills\\ directory names (one entry point per skill, no orphans): ${seamReasons.join('; ')}`
    );
  } else {
    addLaw(
      'command IDs and skill IDs are 1:1 both ways',
      'PASS',
      `command basenames and skill directories agree as sets (${commandIds.length} IDs each way)`
    );
  }
}

const templatePath = path.join(root, 'state', 'template.md');
const fixedKeyOrder = ['id', 'title', 'status', 'goal', 'next', 'artifacts', 'decisions', 'open'];
if (!isFile(templatePath)) {
  addLaw(
    'state template carries the fixed session key order',
    'FAIL',
    'state/template.md is missing',
    'restore state/template.md with the fixed key order (id, title, status, goal, next, artifacts, decisions, open)'
  );
} else {
  const templateKeys = [];
  for (const line of safeText(templatePath).split(/\r?\n/)) {
    const m = line.match(/^\s*(id|title|status|goal|next|artifacts|decisions|open)\s*:/i);
    if (m && !templateKeys.includes(m[1].toLowerCase())) templateKeys.push(m[1].toLowerCase());
  }
  const missingKeys = fixedKeyOrder.filter((key) => !templateKeys.includes(key));
  const orderHolds =
    missingKeys.length === 0 && templateKeys.length === fixedKeyOrder.length && templateKeys.join(',') === fixedKeyOrder.join(',');
  if (orderHolds) {
    addLaw(
      'state template carries the fixed session key order',
      'PASS',
      'state/template.md carries id, title, status, goal, next, artifacts, decisions, open in order'
    );
  } else {
    const templateReasons = [];
    if (missingKeys.length > 0) templateReasons.push(`missing keys: ${missingKeys.join(', ')}`);
    if (templateKeys.length !== fixedKeyOrder.length && missingKeys.length === 0) {
      templateReasons.push(`unexpected extra keys: ${templateKeys.filter((key) => !fixedKeyOrder.includes(key)).join(', ')}`);
    }
    if (missingKeys.length === 0 && templateKeys.join(',') !== fixedKeyOrder.join(',')) {
      templateReasons.push(`order is ${templateKeys.join(', ')} — expected ${fixedKeyOrder.join(', ')}`);
    }
    addLaw(
      'state template carries the fixed session key order',
      'FAIL',
      templateReasons.join('; '),
      `restore the fixed key order (id, title, status, goal, next, artifacts, decisions, open) in state/template.md: ${templateReasons.join('; ')}`
    );
  }
}

function getPlaybookMissingElements(text) {
  const missing = [];
  let stage = 0;
  let steps = 0;
  for (const line of text.split(/\r?\n/)) {
    if (stage === 0) {
      if (/^\s*Entry criteria\s*:/i.test(line)) stage = 1;
    } else if (stage === 1) {
      if (/^###\s+\S/.test(line)) stage = 2;
    } else if (stage === 2) {
      if (/^\s*\d+[.)]\s+\S/.test(line)) steps++;
      if (steps >= 2) stage = 3;
    } else if (stage === 3) {
      if (/^\s*\*\*Reply:\*\*/i.test(line)) stage = 4;
    } else {
      break;
    }
  }
  if (stage < 1) missing.push('Entry criteria: line');
  if (stage < 2) missing.push('### heading');
  if (stage < 3) missing.push('at least two numbered steps');
  if (stage < 4) missing.push('**Reply:** line');
  return missing;
}

function getRouterPlaybookNames(text) {
  const names = [];
  for (const line of text.split(/\r?\n/)) {
    if (!/^\s*\|/.test(line)) continue;
    for (const m of line.matchAll(/playbooks\/([^|\s]+\.md)/gi)) names.push(m[1]);
  }
  return sortUnique(names);
}

const playbooksDir = path.join(root, 'playbooks');
const routerPath = path.join(skillsRoot, 'playbook', 'SKILL.md');
if (!isDir(playbooksDir)) {
  addLaw('playbooks carry the graded shape and match the router', 'PASS', 'no playbooks shipped');
} else {
  const playbookFiles = listFiles(playbooksDir, /\.md$/i);
  const playbookProblems = [];
  for (const name of playbookFiles) {
    for (const element of getPlaybookMissingElements(safeText(path.join(playbooksDir, name)))) {
      playbookProblems.push(`${name}: missing ${element}`);
    }
  }
  const routerExists = isFile(routerPath);
  if (routerExists) {
    const routerNames = getRouterPlaybookNames(safeText(routerPath));
    const fileNames = sortUnique(playbookFiles);
    const orphans = fileNames.filter((name) => !hasCI(routerNames, name));
    const dangling = routerNames.filter((name) => !hasCI(fileNames, name));
    if (orphans.length > 0) playbookProblems.push(`orphan playbooks with no router row: ${orphans.join(', ')}`);
    if (dangling.length > 0) playbookProblems.push(`dangling router rows with no playbook: ${dangling.join(', ')}`);
  }
  if (playbookProblems.length > 0) {
    addLaw(
      'playbooks carry the graded shape and match the router',
      'FAIL',
      playbookProblems.join('; '),
      `repair each playbook and reconcile the router table in skills\\playbook\\SKILL.md: ${playbookProblems.join('; ')}`
    );
  } else {
    const routerDetail = routerExists ? 'router names agree both ways' : 'no router (cross-check skipped)';
    addLaw(
      'playbooks carry the graded shape and match the router',
      'PASS',
      `${playbookFiles.length} playbook file(s) carry Entry criteria, ### heading, two numbered steps, and **Reply:** in order; ${routerDetail}`
    );
  }
}

const failLaws = laws.filter((law) => law.result === 'FAIL');
const driftLaws = laws.filter((law) => law.result === 'DRIFT');
const passCount = laws.filter((law) => law.result === 'PASS').length;
const exitCode = failLaws.length > 0 ? 1 : driftLaws.length > 0 ? 2 : 0;

let secretGuardOk = false;
try {
  safeText(path.join(root, '.' + 'secrets' + path.sep + 'harness-doctor-probe'));
} catch (err) {
  secretGuardOk =
    err?.code === 'SECRET_GUARD_REFUSED' &&
    typeof err.message === 'string' &&
    err.message.startsWith('refused to read secret-bearing path:');
}

const notApplied = [];
for (const law of [...failLaws, ...driftLaws]) {
  const proposal = law.proposal ? law.proposal : `investigate '${law.law}': ${law.detail}`;
  notApplied.push(`${law.law} [${law.result}] - ${proposal}`);
}
const fixNote =
  'APPLIED: nothing mechanical to reconcile — derived laws carry no declared state to patch, and every remedy touches an owner artifact or needs owner judgment; no files were written.';

function isoRoundTrip(d) {
  const pad = (n, width = 2) => String(Math.abs(n)).padStart(width, '0');
  const offsetMin = -d.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${ms}0000` +
    `${sign}${pad(Math.trunc(Math.abs(offsetMin) / 60))}:${pad(Math.abs(offsetMin) % 60)}`
  );
}

const result = {
  tool: 'harness-doctor',
  root,
  timestamp: isoRoundTrip(new Date()),
  fix,
  laws: laws.map((law) => ({ law: law.law, result: law.result, detail: law.detail })),
  summary: { pass: passCount, fail: failLaws.length, drift: driftLaws.length },
  regressions: failLaws.map((law) => ({ law: law.law, evidence: law.detail, proposal: law.proposal })),
  drift: driftLaws.map((law) => ({ law: law.law, evidence: law.detail, ownerAction: law.proposal })),
  appliedChanges: [],
  notApplied,
  backup: '',
  secretGuard: secretGuardOk,
  exitCode: secretGuardOk ? exitCode : 1,
};

const out = (line = '') => process.stdout.write(`${line}\r\n`);

if (json) {
  out(JSON.stringify(result, null, 2).split('\n').join('\r\n'));
  process.exit(secretGuardOk ? exitCode : 1);
}


out(`=== harness-doctor ${root} ===`);
for (const law of laws) {
  const mark = law.result === 'PASS' ? '[PASS]' : law.result === 'FAIL' ? '[FAIL]' : '[DRIFT]';
  out(`${mark} ${law.law} - ${law.detail}`);
}
out('');
out(`Summary: ${passCount} PASS / ${failLaws.length} FAIL / ${driftLaws.length} DRIFT`);
out('');
if (failLaws.length > 0) {
  out('REGRESSIONS (never auto-fixed)');
  for (const law of failLaws) {
    const proposal = law.proposal ? law.proposal : `investigate '${law.law}': ${law.detail}`;
    out(`  proposal: ${law.law} - ${proposal}`);
  }
  out('');
}
if (driftLaws.length > 0) {
  out('DRIFT (the instrument could not derive an expectation)');
  for (const law of driftLaws) {
    const action = law.proposal ? law.proposal : `investigate '${law.law}': ${law.detail}`;
    out(`  owner action: ${law.law} - ${action}`);
  }
  out('');
}
if (failLaws.length === 0 && driftLaws.length === 0) {
  out('Clean: every derived law holds; config, registry, catalog, and docs agree.');
  out('');
}
if (fix) {
  out(fixNote);
  for (const line of notApplied) out(`  - not auto-applied (needs an owner action): ${line}`);
  out('');
}
if (secretGuardOk) {
  out('Secret hygiene: guard refuses secret-store/.env paths (self-test passed); no secret content was read, logged, or printed.');
} else {
  out('Secret hygiene: SELF-TEST FAILED - the guard did not refuse a secret path; treat this run as untrusted.');
}
out(`Doctor verdict: ${secretGuardOk ? (exitCode === 0 ? 'clean' : exitCode === 2 ? 'drift' : 'real regression') : 'untrusted (secret guard self-test failed)'} (exit ${secretGuardOk ? exitCode : 1})`);
process.exit(secretGuardOk ? exitCode : 1);
