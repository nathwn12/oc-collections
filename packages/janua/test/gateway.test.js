import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { januaEnv } from './janua-home.js';
import { McpGateway } from '../lib/gateway.js';

const here = dirname(fileURLToPath(import.meta.url));
const BIN = join(here, '..', 'bin', 'janua.js');
const FIXTURE = join(here, 'fixtures', 'fake-mcp-server.js');

function textOf(result) {
  return (result.content ?? [])
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('');
}

function payloadOf(result) {
  return JSON.parse(textOf(result));
}

async function withGateway(t) {
  const client = new Client({ name: 'janua-gateway-test', version: '0.0.0' }, { capabilities: {} });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BIN, 'mcp'],
    env: januaEnv(),
    stderr: 'pipe',
  });
  await client.connect(transport);
  t.after(async () => {
    await client.close();
  });
  return client;
}

function startFake(client, name) {
  return client.callTool({
    name: 'mcp_start',
    arguments: {
      name,
      command: process.execPath,
      args: [FIXTURE],
      env: { FAKE_MCP_NAME: name },
    },
  });
}

test('gateway mounts, lists, calls and stops a stdio server', async (t) => {
  const client = await withGateway(t);

  const started = await startFake(client, 'alpha');
  assert.equal(started.isError, undefined);
  const startPayload = payloadOf(started);
  console.log(`mcp_start -> ${JSON.stringify(startPayload)}`);
  assert.equal(startPayload.name, 'alpha');
  assert.equal(typeof startPayload.pid, 'number');
  assert.deepEqual(
    startPayload.tools.map((tool) => tool.qualifiedName).sort(),
    ['alpha/boom', 'alpha/crash', 'alpha/echo', 'alpha/fail'],
  );
  const echoTool = startPayload.tools.find((tool) => tool.name === 'echo');
  assert.deepEqual(echoTool.inputSchema.required, ['text'], 'inputSchema passes through exactly');

  const listed = payloadOf(await client.callTool({ name: 'mcp_list', arguments: {} }));
  assert.equal(listed.servers.length, 1);
  assert.equal(listed.servers[0].name, 'alpha');
  assert.equal(listed.servers[0].pid, startPayload.pid);
  assert.equal(listed.servers[0].exited, false);
  assert.equal(listed.servers[0].exitCode, null);
  assert.equal(listed.servers[0].tools.length, 4);

  const called = await client.callTool({
    name: 'mcp_call',
    arguments: { server: 'alpha', tool: 'echo', arguments: { text: 'hi' } },
  });
  assert.equal(called.isError, undefined);
  const callPayload = payloadOf(called);
  console.log(`mcp_call(echo) -> ${JSON.stringify(callPayload)}`);
  assert.deepEqual(callPayload.structuredContent, { from: 'alpha', echo: 'hi' });
  assert.equal(callPayload.content[0].text, 'alpha:echo:hi', 'the result passes through unchanged');
  assert.deepEqual(called.structuredContent.structuredContent, { from: 'alpha', echo: 'hi' });

  const boomed = payloadOf(await client.callTool({
    name: 'mcp_call',
    arguments: { server: 'alpha', tool: 'boom', arguments: {} },
  }));
  assert.equal(boomed.isError, true, 'a tool-level error result passes through as a result');

  const stopped = payloadOf(await client.callTool({
    name: 'mcp_stop',
    arguments: { name: 'alpha' },
  }));
  console.log(`mcp_stop -> ${JSON.stringify(stopped)}`);
  assert.equal(stopped.ok, true);
  assert.equal(stopped.exited, true);
  assert.equal(stopped.pid, startPayload.pid);
  assert.throws(() => process.kill(stopped.pid, 0), 'the child process is gone after stop');

  const after = payloadOf(await client.callTool({ name: 'mcp_list', arguments: {} }));
  assert.deepEqual(after.servers, [], 'stop removes the mount');
});

test('namespaces colliding tool names per server', async (t) => {
  const client = await withGateway(t);

  await startFake(client, 'alpha');
  await startFake(client, 'beta');

  const listed = payloadOf(await client.callTool({ name: 'mcp_list', arguments: {} }));
  assert.equal(listed.servers.length, 2, 'both servers stay mounted under their own names');
  const qualified = listed.servers.flatMap((server) => server.tools.map((tool) => tool.qualifiedName));
  assert.equal(new Set(qualified).size, qualified.length, 'no qualified name collides or overwrites');
  assert.ok(qualified.includes('alpha/echo'));
  assert.ok(qualified.includes('beta/echo'));

  const fromAlpha = payloadOf(await client.callTool({
    name: 'mcp_call',
    arguments: { server: 'alpha', tool: 'echo', arguments: { text: 'same' } },
  }));
  const fromBeta = payloadOf(await client.callTool({
    name: 'mcp_call',
    arguments: { server: 'beta', tool: 'echo', arguments: { text: 'same' } },
  }));
  assert.equal(fromAlpha.structuredContent.from, 'alpha');
  assert.equal(fromBeta.structuredContent.from, 'beta');

  await client.callTool({ name: 'mcp_stop', arguments: { name: 'alpha' } });
  await client.callTool({ name: 'mcp_stop', arguments: { name: 'beta' } });
});

test('unknown server and unknown tool are typed errors', async (t) => {
  const client = await withGateway(t);

  const ghostCall = await client.callTool({
    name: 'mcp_call',
    arguments: { server: 'ghost', tool: 'echo', arguments: {} },
  });
  console.log(`mcp_call(ghost) -> ${JSON.stringify(textOf(ghostCall))}`);
  assert.equal(ghostCall.isError, true);
  assert.match(textOf(ghostCall), /mcp_server_not_found/);

  const ghostStop = await client.callTool({ name: 'mcp_stop', arguments: { name: 'ghost' } });
  assert.equal(ghostStop.isError, true);
  assert.match(textOf(ghostStop), /mcp_server_not_found/);

  await startFake(client, 'alpha');
  const badTool = await client.callTool({
    name: 'mcp_call',
    arguments: { server: 'alpha', tool: 'nope', arguments: {} },
  });
  console.log(`mcp_call(alpha/nope) -> ${JSON.stringify(textOf(badTool))}`);
  assert.equal(badTool.isError, true);
  assert.match(textOf(badTool), /mcp_tool_not_found/);

  await client.callTool({ name: 'mcp_stop', arguments: { name: 'alpha' } });
});

test('a live mount name is refused, and a crashed child is a typed error', async (t) => {
  const client = await withGateway(t);

  await startFake(client, 'alpha');
  const duplicate = await startFake(client, 'alpha');
  assert.equal(duplicate.isError, true);
  assert.match(textOf(duplicate), /invalid_args/);
  assert.match(textOf(duplicate), /name_taken/);

  const crashed = await client.callTool({
    name: 'mcp_call',
    arguments: { server: 'alpha', tool: 'crash', arguments: {} },
  });
  console.log(`mcp_call(crash) -> ${JSON.stringify(textOf(crashed))}`);
  assert.equal(crashed.isError, true);
  assert.match(textOf(crashed), /mcp_server_exited/);

  const listed = payloadOf(await client.callTool({ name: 'mcp_list', arguments: {} }));
  const entry = listed.servers.find((server) => server.name === 'alpha');
  assert.equal(entry.exited, true, 'the crash stays visible in mcp_list');
  assert.equal(entry.exitCode, 3);

  const afterCrash = await client.callTool({
    name: 'mcp_call',
    arguments: { server: 'alpha', tool: 'echo', arguments: { text: 'hi' } },
  });
  assert.equal(afterCrash.isError, true);
  assert.match(textOf(afterCrash), /mcp_server_exited/);

  const stopped = payloadOf(await client.callTool({ name: 'mcp_stop', arguments: { name: 'alpha' } }));
  assert.equal(stopped.ok, true, 'stopping an exited mount still cleans it up');
  assert.deepEqual(payloadOf(await client.callTool({ name: 'mcp_list', arguments: {} })).servers, []);

  const restarted = payloadOf(await startFake(client, 'alpha'));
  assert.equal(restarted.name, 'alpha', 'the name is free again after stop');
  await client.callTool({ name: 'mcp_stop', arguments: { name: 'alpha' } });
});

test('protocol errors map to mcp_call_failed and bad starts mount nothing', async (t) => {
  const client = await withGateway(t);

  await startFake(client, 'alpha');
  const failed = await client.callTool({
    name: 'mcp_call',
    arguments: { server: 'alpha', tool: 'fail', arguments: {} },
  });
  console.log(`mcp_call(fail) -> ${JSON.stringify(textOf(failed))}`);
  assert.equal(failed.isError, true);
  assert.match(textOf(failed), /mcp_call_failed/);
  assert.match(textOf(failed), /alpha:fail/);

  const exits = await client.callTool({
    name: 'mcp_start',
    arguments: {
      name: 'broken',
      command: process.execPath,
      args: ['-e', 'process.exit(9)'],
    },
  });
  assert.equal(exits.isError, true);
  assert.match(textOf(exits), /mcp_start_failed/);

  const missing = await client.callTool({
    name: 'mcp_start',
    arguments: { name: 'missing', command: 'definitely-not-a-real-command-xyz' },
  });
  console.log(`mcp_start(missing) -> ${JSON.stringify(textOf(missing))}`);
  assert.equal(missing.isError, true);
  assert.match(textOf(missing), /mcp_start_failed/);

  const listed = payloadOf(await client.callTool({ name: 'mcp_list', arguments: {} }));
  assert.deepEqual(
    listed.servers.map((server) => server.name),
    ['alpha'],
    'a failed start leaves nothing mounted',
  );

  await client.callTool({ name: 'mcp_stop', arguments: { name: 'alpha' } });
});

test('mcp_start launches a Windows .cmd shim through cmd.exe', { skip: process.platform !== 'win32' }, async (t) => {
  const dir = fs.mkdtempSync(join(os.tmpdir(), 'janua-cmd-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(join(dir, 'fake-mcp.cmd'), `@echo off\r\n"${process.execPath}" "${FIXTURE}" %*\r\n`);
  const gateway = new McpGateway();
  t.after(async () => {
    await gateway.killAll().catch(() => {});
  });
  await gateway.start({
    name: 'cmdshim',
    command: 'fake-mcp',
    env: { PATH: dir + ';' + (process.env.PATH || '') },
  });
  const result = await gateway.call({ server: 'cmdshim', tool: 'echo', arguments: { text: 'hi' } });
  const text = (result.content ?? []).filter((part) => part.type === 'text').map((part) => part.text).join('');
  assert.match(text, /fake:echo:hi/);
});
