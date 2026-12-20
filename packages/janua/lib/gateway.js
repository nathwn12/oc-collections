
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

import {
  ERROR_CODES,
  JanuaError,
  describeCause,
  invalidArgs,
} from './errors.js';
import { mergeEnv, resolveName, resolveSpawn } from './sessions.js';

const require = createRequire(import.meta.url);
const { version: PACKAGE_VERSION } = require('../package.json');

// Gateway children are stdio JSON-RPC processes, not PTY sessions, so the
// daemon's session seam does not own them. This module owns their lifecycle
// and stops every mounted child when the MCP server exits (killAll).

export const GATEWAY_PROTOCOL_VERSION = '2025-06-18';
export const DEFAULT_START_TIMEOUT_MS = 15000;
export const DEFAULT_CALL_TIMEOUT_MS = 60000;

const STOP_GRACE_MS = 1000;
const STOP_TERM_MS = 2000;
const STOP_KILL_MS = 2000;
const MAX_STDERR_CHARS = 4096;
const MAX_ERROR_TAIL_CHARS = 300;

function serverNotFound(name) {
  return new JanuaError(
    ERROR_CODES.MCP_SERVER_NOT_FOUND,
    `no MCP server named "${name}"; mount one with mcp_start`,
  );
}

function toolNotFound(server, tool) {
  return new JanuaError(
    ERROR_CODES.MCP_TOOL_NOT_FOUND,
    `MCP server "${server}" has no tool "${tool}"; mcp_list shows its tools`,
  );
}

function serverExited(name, exitCode) {
  const code = exitCode === null || exitCode === undefined ? 'unknown' : exitCode;
  return new JanuaError(
    ERROR_CODES.MCP_SERVER_EXITED,
    `MCP server "${name}" has exited (exit code ${code}); mount it again with mcp_start`,
  );
}

function startFailed(name, command, cause) {
  return new JanuaError(
    ERROR_CODES.MCP_START_FAILED,
    `cannot start MCP server "${name}" (${command}): ${cause}`,
  );
}

function resolveServerName(value, field = 'server') {
  if (typeof value !== 'string' || value.trim() === '') {
    throw invalidArgs(`${field} must be a non-empty string`);
  }
  return value;
}

function resolveEnv(env) {
  if (env === undefined || env === null) return undefined;
  if (typeof env !== 'object' || Array.isArray(env)) {
    throw invalidArgs('env must be an object of string values');
  }
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== 'string') {
      throw invalidArgs(`env.${key} must be a string`);
    }
  }
  return env;
}

function stderrTail(text) {
  const tail = String(text ?? '').trim().split(/\s+/).filter(Boolean).join(' ');
  if (!tail) return '';
  const clipped = tail.length > MAX_ERROR_TAIL_CHARS
    ? `...${tail.slice(-MAX_ERROR_TAIL_CHARS)}`
    : tail;
  return ` Child stderr: ${clipped}`;
}

function wait(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

// One mounted child: a newline-delimited JSON-RPC client over the child's
// stdio pipes. Responses are matched by id; notifications are ignored and
// server-initiated requests get a minimal answer (ping) or a refusal.
class McpChildClient {
  #child;
  #name;
  #pending = new Map();
  #nextId = 0;
  #buffer = '';
  #stderr = '';
  #exitPromise;
  #resolveExit;

  exited = false;
  exitCode = null;
  exitSignal = null;
  spawnError = null;

  constructor(child, name) {
    this.#child = child;
    this.#name = name;
    this.#exitPromise = new Promise((resolve) => {
      this.#resolveExit = resolve;
    });
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk) => this.#onData(chunk));
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk) => {
      this.#stderr = (this.#stderr + chunk).slice(-MAX_STDERR_CHARS);
    });
    child.stdin?.on('error', () => {});
    child.once('error', (err) => {
      this.spawnError = err;
      this.#finishExit(null, null);
    });
    child.once('exit', (code, signal) => {
      this.#finishExit(code, signal);
    });
  }

  get pid() {
    return this.#child.pid;
  }

  stderrTail() {
    return stderrTail(this.#stderr);
  }

  #finishExit(code, signal) {
    if (this.exited) return;
    this.exited = true;
    this.exitCode = code;
    this.exitSignal = signal;
    const err = serverExited(this.#name, code);
    for (const entry of this.#pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.#pending.clear();
    this.#resolveExit();
  }

  #onData(chunk) {
    this.#buffer += chunk;
    let index;
    while ((index = this.#buffer.indexOf('\n')) >= 0) {
      const line = this.#buffer.slice(0, index);
      this.#buffer = this.#buffer.slice(index + 1);
      if (line.trim() === '') continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      this.#onMessage(message);
    }
  }

  #onMessage(message) {
    if (!message || typeof message !== 'object') return;
    const isRequest = message.id !== undefined && message.id !== null
      && typeof message.method === 'string';
    if (isRequest) {
      if (message.method === 'ping') {
        this.#send({ jsonrpc: '2.0', id: message.id, result: {} });
      } else {
        this.#send({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32601, message: `the janua gateway client does not handle "${message.method}"` },
        });
      }
      return;
    }
    if (message.id === undefined || message.id === null) return;
    const entry = this.#pending.get(message.id);
    if (!entry) return;
    this.#pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error) {
      const rpc = message.error;
      const detail = rpc && typeof rpc.message === 'string' && rpc.message
        ? rpc.message
        : describeCause(rpc);
      const code = rpc && rpc.code !== undefined ? ` (code ${rpc.code})` : '';
      entry.reject(new JanuaError(
        entry.failureCode,
        `${entry.label} failed: ${detail}${code}`,
      ));
      return;
    }
    entry.resolve(message.result);
  }

  #send(payload) {
    try {
      this.#child.stdin?.write(`${JSON.stringify(payload)}\n`);
    } catch {
    }
  }

  notify(method, params) {
    const payload = { jsonrpc: '2.0', method };
    if (params !== undefined) payload.params = params;
    this.#send(payload);
  }

  request(method, params, options = {}) {
    const timeoutMs = options.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
    const failureCode = options.failureCode ?? ERROR_CODES.MCP_CALL_FAILED;
    const label = options.label ?? method;
    if (this.exited) return Promise.reject(serverExited(this.#name, this.exitCode));
    const id = ++this.#nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.#pending.delete(id)) return;
        reject(new JanuaError(
          failureCode,
          `${label} timed out after ${timeoutMs}ms`,
        ));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer, failureCode, label });
      const payload = { jsonrpc: '2.0', id, method };
      if (params !== undefined) payload.params = params;
      try {
        this.#child.stdin?.write(`${JSON.stringify(payload)}\n`, (err) => {
          if (!err) return;
          if (!this.#pending.delete(id)) return;
          clearTimeout(timer);
          reject(new JanuaError(failureCode, `${label} could not be sent: ${err.message}`));
        });
      } catch (err) {
        this.#pending.delete(id);
        clearTimeout(timer);
        reject(new JanuaError(failureCode, `${label} could not be sent: ${describeCause(err)}`));
      }
    });
  }

  async #waitExited(ms) {
    if (this.exited) return true;
    await Promise.race([this.#exitPromise, wait(ms)]);
    return this.exited;
  }

  async close() {
    if (this.exited) return true;
    try {
      this.#child.stdin?.end();
    } catch {
    }
    if (await this.#waitExited(STOP_GRACE_MS)) return true;
    try {
      this.#child.kill('SIGTERM');
    } catch {
    }
    if (await this.#waitExited(STOP_TERM_MS)) return true;
    try {
      this.#child.kill('SIGKILL');
    } catch {
    }
    return this.#waitExited(STOP_KILL_MS);
  }
}

function shapedTools(entry) {
  return entry.tools.map((tool) => ({
    ...tool,
    qualifiedName: `${entry.name}/${tool.name}`,
  }));
}

function describeEntry(entry) {
  return {
    name: entry.name,
    pid: entry.client.pid,
    command: entry.command,
    args: [...entry.args],
    exited: entry.client.exited,
    exitCode: entry.client.exitCode,
    tools: shapedTools(entry),
  };
}

export class McpGateway {
  #servers = new Map();
  #startTimeoutMs;
  #callTimeoutMs;

  constructor(options = {}) {
    this.#startTimeoutMs = options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;
    this.#callTimeoutMs = options.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
  }

  async start(input = {}) {
    const name = resolveName(input.name);
    if (name === null) {
      throw invalidArgs(
        'mcp_start needs a name (1-64 characters: a letter or digit first, '
        + 'then letters, digits, ".", "_" or "-") to namespace the server under',
      );
    }
    const command = typeof input.command === 'string' ? input.command.trim() : '';
    if (!command) throw invalidArgs('command must be a non-empty string');
    if (input.args !== undefined && !Array.isArray(input.args)) {
      throw invalidArgs('args must be an array of strings');
    }
    const args = (input.args ?? []).map((arg) => String(arg));
    const extraEnv = resolveEnv(input.env);

    const existing = this.#servers.get(name);
    if (existing && !existing.client.exited) {
      throw invalidArgs(
        `name_taken: "${name}" is already an MCP server (pid ${existing.client.pid}); `
        + 'stop it with mcp_stop first',
      );
    }

    const env = mergeEnv(extraEnv);
    const plan = resolveSpawn(command, args, { env });
    let child;
    try {
      child = spawn(plan.file, plan.args, {
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      throw startFailed(name, command, describeCause(err));
    }
    const client = new McpChildClient(child, name);
    const entry = { name, command, args, client, tools: [] };
    this.#servers.set(name, entry);

    try {
      await client.request('initialize', {
        protocolVersion: GATEWAY_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'janua-gateway', version: PACKAGE_VERSION },
      }, {
        timeoutMs: this.#startTimeoutMs,
        failureCode: ERROR_CODES.MCP_START_FAILED,
        label: `initialize for MCP server "${name}"`,
      });
      client.notify('notifications/initialized');
      const listed = await client.request('tools/list', {}, {
        timeoutMs: this.#startTimeoutMs,
        failureCode: ERROR_CODES.MCP_START_FAILED,
        label: `tools/list for MCP server "${name}"`,
      });
      if (!listed || !Array.isArray(listed.tools)) {
        throw startFailed(name, command, 'tools/list did not return a tools array');
      }
      entry.tools = listed.tools;
    } catch (err) {
      this.#servers.delete(name);
      await client.close().catch(() => {});
      if (err instanceof JanuaError && err.code === ERROR_CODES.MCP_START_FAILED) {
        throw new JanuaError(err.code, `${err.message}${client.stderrTail()}`);
      }
      if (err instanceof JanuaError && err.code === ERROR_CODES.MCP_SERVER_EXITED) {
        const cause = client.spawnError
          ? describeCause(client.spawnError)
          : `the child exited (exit code ${client.exitCode}) before answering`;
        throw startFailed(name, command, `${cause}${client.stderrTail()}`);
      }
      throw startFailed(name, command, `${describeCause(err)}${client.stderrTail()}`);
    }

    return { name, pid: client.pid, tools: shapedTools(entry) };
  }

  list() {
    return { servers: [...this.#servers.values()].map(describeEntry) };
  }

  async call(input = {}) {
    const name = resolveServerName(input.server);
    const tool = resolveServerName(input.tool, 'tool');
    const args = input.arguments ?? {};
    if (typeof args !== 'object' || args === null || Array.isArray(args)) {
      throw invalidArgs('arguments must be an object');
    }
    const entry = this.#servers.get(name);
    if (!entry) throw serverNotFound(name);
    if (entry.client.exited) throw serverExited(name, entry.client.exitCode);
    if (!entry.tools.some((candidate) => candidate.name === tool)) {
      throw toolNotFound(name, tool);
    }
    return entry.client.request('tools/call', { name: tool, arguments: args }, {
      timeoutMs: this.#callTimeoutMs,
      failureCode: ERROR_CODES.MCP_CALL_FAILED,
      label: `call to "${tool}" on MCP server "${name}"`,
    });
  }

  async stop(nameInput) {
    const name = resolveServerName(nameInput, 'name');
    const entry = this.#servers.get(name);
    if (!entry) throw serverNotFound(name);
    const pid = entry.client.pid;
    const gone = await entry.client.close().catch(() => false);
    if (gone) this.#servers.delete(name);
    const result = {
      name,
      ok: gone,
      exited: entry.client.exited,
      exitCode: entry.client.exitCode,
      pid,
    };
    if (!gone) {
      result.error = `"${name}" (pid ${pid}) did not exit after mcp_stop; `
        + 'it may still be running and stays listed so mcp_stop can be retried';
    }
    return result;
  }

  async killAll() {
    const names = [...this.#servers.keys()];
    await Promise.allSettled(names.map((name) => this.stop(name)));
  }
}
