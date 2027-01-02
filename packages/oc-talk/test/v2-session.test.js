import assert from 'node:assert/strict';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const ENTRY = path.join(import.meta.dirname, '..', 'src', 'index.js');
let loads = 0;
const load = async () => {
  const mod = await import(pathToFileURL(ENTRY).href + '?v2=' + ++loads);
  mod.setApiRunner(async (args) => {
    throw new Error('HTTP transport must not be used when ctx.session exists: ' + args.join(' '));
  });
  return mod;
};

const SESSIONS = {
  ses_parent: { id: 'ses_parent', title: 'lead', parentID: '' },
  ses_child: { id: 'ses_child', title: 'worker', parentID: 'ses_parent' },
};

test('setup uses ctx.session for list, get, context and synthetic', async () => {
  const mod = await load();
  const calls = [];
  const added = [];
  const messages = [
    { id: 'msg_1', type: 'user', text: 'hello', time: { created: 1 } },
    { id: 'msg_2', type: 'assistant', text: 'world', time: { created: 2 } },
  ];
  const ctx = {
    location: { directory: '/work', workspaceID: 'w1' },
    session: {
      async list(input) {
        calls.push(['list', input]);
        return { data: Object.values(SESSIONS), cursor: { next: null } };
      },
      async get(input) {
        calls.push(['get', input.sessionID]);
        const row = SESSIONS[input.sessionID];
        if (!row) throw Object.assign(new Error('session not found'), { code: 'session_not_found' });
        return { data: row };
      },
      async context(input) {
        calls.push(['context', input.sessionID]);
        return { data: messages };
      },
      async synthetic(input) {
        calls.push(['synthetic', input]);
        return { data: { id: input.id || 'msg_new', sessionID: input.sessionID } };
      },
    },
    tool: {
      transform: async (fn) => {
        fn({ add: (tool) => added.push(tool) });
        return { dispose: () => {} };
      },
    },
  };
  await mod.default.setup(ctx);
  const send = added.find((tool) => tool.name === 'talk_send');
  const inbox = added.find((tool) => tool.name === 'talk_inbox');
  const sent = JSON.parse((await send.execute({ session: 'ses_child', text: 'hi' }, { sessionID: 'ses_parent' })).content);
  assert.equal(sent.error, undefined, JSON.stringify(sent));
  assert.equal(sent.delivered, true);
  assert.equal(sent.sessionID, 'ses_child');
  assert.ok(calls.some((call) => call[0] === 'synthetic' && call[1].sessionID === 'ses_child'));
  assert.equal(calls.some((call) => call[0] === 'synthetic' && call[1].delivery === 'steer'), true);

  const read = JSON.parse((await inbox.execute({ session: 'ses_child', limit: 1 }, { sessionID: 'ses_parent' })).content);
  assert.equal(read.error, undefined, JSON.stringify(read));
  assert.equal(read.messages.length, 1);
  assert.equal(read.messages[0].text, 'world', 'default order is newest first');
  assert.equal(read.cursor.next, '1');
  const next = JSON.parse((await inbox.execute({ session: 'ses_child', since: '1', limit: 1 }, { sessionID: 'ses_parent' })).content);
  assert.equal(next.messages.length, 1);
  assert.equal(next.messages[0].text, 'hello');
  assert.equal(calls.some((call) => call[0] === 'context'), true);
});

test('a child still cannot address a sibling through the V2 session runner', async () => {
  const mod = await load();
  const added = [];
  const ctx = {
    location: { directory: '/work', workspaceID: 'w1' },
    session: {
      async list() { return { data: Object.values(SESSIONS), cursor: {} }; },
      async get(input) {
        const row = SESSIONS[input.sessionID];
        if (!row) throw new Error('session not found');
        return row;
      },
      async context() { return []; },
      async synthetic() { throw new Error('must not send'); },
    },
    tool: { transform: async (fn) => { fn({ add: (tool) => added.push(tool) }); return { dispose: () => {} }; } },
  };
  SESSIONS.ses_other = { id: 'ses_other', title: 'other', parentID: '' };
  try {
    await mod.default.setup(ctx);
    const send = added.find((tool) => tool.name === 'talk_send');
    const out = JSON.parse((await send.execute({ session: 'ses_other', text: 'hi' }, { sessionID: 'ses_child' })).content);
    assert.equal(out.error, 'forbidden');
  } finally {
    delete SESSIONS.ses_other;
  }
});
