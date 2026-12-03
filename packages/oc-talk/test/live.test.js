// The live judge. Skipped unless OC_TALK_LIVE=1.
//
// It is the only test that speaks to the real service: it creates a probe
// session, calls the plugin's own `talk_send` into it, then `talk_inbox` and
// asserts the text came back through the transport. If the HTTP route, the
// credential resolution or the message shape regresses, this goes red — the
// offline suite cannot see any of that.
//
// Probe sessions are titled `oc-talk-live-probe <stamp>`: unique per run, so a
// title lookup can never be answered by an older probe.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const LIVE = process.env.OC_TALK_LIVE === '1';
const SKIP = LIVE ? false : 'set OC_TALK_LIVE=1 to run against the local service';

const ENTRY = process.env.OC_TALK_PLUGIN_ENTRY || path.join(import.meta.dirname, '..', 'src', 'index.js');
const TRANSPORT = process.env.OC_TALK_TRANSPORT_ENTRY || path.join(import.meta.dirname, '..', 'src', 'transport.mjs');

function host(options) {
  const added = [];
  const ctx = { ...(options === undefined ? {} : { options }), tool: { transform: async (fn) => fn({ add: (tool) => added.push(tool) }) } };
  return { ctx, added };
}

// Synthetic admission reaches session.message.list asynchronously; poll before asserting.
async function readInbox(inbox, input, context) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const page = JSON.parse((await inbox.execute(input, context)).content);
    if (page.error || (Array.isArray(page.messages) && page.messages.length > 0)) return page;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('live inbox stayed empty after 20 polls');
}
test('live: talk_send delivers into a real session and talk_inbox reads it back', { skip: SKIP }, async () => {
  const transport = await import(pathToFileURL(TRANSPORT).href);
  const mod = await import(pathToFileURL(ENTRY).href);

  const stamp = Date.now();
  const created = await transport.createSession({ title: 'oc-talk-live-probe ' + stamp });
  assert.equal(created.ok, true, 'probe session creation failed: ' + JSON.stringify(created));
  const sessionID = created.json.data.id;
  assert.match(sessionID, /^ses_/, 'the service must return a real session id');
  const callerTitle = 'oc-talk-live-caller ' + stamp;
  const callerCreated = await transport.createSession({ title: callerTitle });
  assert.equal(callerCreated.ok, true, 'caller session creation failed: ' + JSON.stringify(callerCreated));
  const callerID = callerCreated.json.data.id;
  assert.notEqual(callerID, sessionID, 'the probe needs two distinct sessions');

  // The live harness passes boardFile; the explicit board opt-in keeps the
  // four-tool assertion true here while a default install stays at two.
  const { ctx, added } = host({ board: true });
  await mod.default.setup(ctx);
  assert.deepEqual(added.map((t) => t.name), ['talk_send', 'talk_inbox', 'talk_board', 'talk_claim'], 'opted-in live install must register exactly four tools');

  const context = { sessionID: callerID, signal: undefined };
  const text = 'oc-talk live probe ' + stamp + ' — reply with the single word OK.';
  const sent = JSON.parse((await added.find((t) => t.name === 'talk_send').execute({ session: sessionID, text }, context)).content);
  assert.equal(sent.error, undefined, 'send failed: ' + JSON.stringify(sent));
  assert.equal(sent.delivered, true);
  assert.equal(sent.sessionID, sessionID);
  assert.ok(sent.id, 'the admission must carry a message id');

  // Read it back through the tool: the user echo is in the target's messages.
  const inbox = await readInbox(added.find((t) => t.name === 'talk_inbox'), { session: sessionID, limit: 20 }, { sessionID, signal: undefined });
  assert.equal(inbox.error, undefined, 'inbox failed: ' + JSON.stringify(inbox));
  assert.equal(inbox.sessionID, sessionID);
  assert.ok(Array.isArray(inbox.messages) && inbox.messages.length > 0, 'the inbox must return the echo');
  const found = inbox.messages.find((m) => typeof m.text === 'string' && m.text.includes(text));
  assert.ok(found, 'the sent text must be present: ' + JSON.stringify(inbox.messages));
  assert.notEqual(found.role, 'user', 'synthetic input is never a TUI user turn');
  assert.match(found.text, /^\[oc-talk\] from /, 'the envelope reaches the peer');
  assert.ok(found.text.startsWith('[oc-talk] from ' + callerID + ' "' + callerTitle + '"'), 'the envelope names the caller');
  assert.deepEqual(sent.from, { sessionID: callerID, title: callerTitle });
  assert.equal(sent.replyTo, callerID);
  assert.ok(Array.isArray(found.tools), 'every row carries a tools array');
  assert.ok(typeof found.time === 'number');
});

test('live: talk_inbox resolves a title through search, and the default session is the caller', { skip: SKIP }, async () => {
  const transport = await import(pathToFileURL(TRANSPORT).href);
  const mod = await import(pathToFileURL(ENTRY).href);

  const stamp = Date.now();
  const title = 'oc-talk-live-probe ' + stamp;
  const created = await transport.createSession({ title });
  assert.equal(created.ok, true, 'probe session creation failed: ' + JSON.stringify(created));
  const sessionID = created.json.data.id;
  const callerCreated = await transport.createSession({ title: 'oc-talk-live-caller ' + stamp });
  assert.equal(callerCreated.ok, true, 'caller session creation failed: ' + JSON.stringify(callerCreated));
  const callerID = callerCreated.json.data.id;
  assert.notEqual(callerID, sessionID, 'the probe needs two distinct sessions');

  const { ctx, added } = host();
  await mod.default.setup(ctx);
  const inbox = added.find((t) => t.name === 'talk_inbox');
  const send = added.find((t) => t.name === 'talk_send');
  const callerContext = { sessionID: callerID, signal: undefined };

  const text = 'title-resolved probe ' + stamp;
  const sent = JSON.parse((await send.execute({ session: title, text }, callerContext)).content);
  assert.equal(sent.error, undefined, 'title send failed: ' + JSON.stringify(sent));
  assert.equal(sent.sessionID, sessionID, 'the title must resolve to the probe session id');
  assert.equal(sent.title, title, 'the resolved title is reported back');

  // No `session` argument: the calling session id from the execute context wins.
  const own = await readInbox(inbox, { limit: 20 }, { sessionID, signal: undefined });
  assert.equal(own.error, undefined, 'own-inbox failed: ' + JSON.stringify(own));
  assert.equal(own.sessionID, sessionID);
  assert.ok(own.messages.some((m) => typeof m.text === 'string' && m.text.includes(text)));
});

// The steer lane, judged where a stub cannot see it: the running service's own
// enum, and an admission it actually accepted. The probe session is left in
// place on purpose - deleting a session is not this package's capability.
test('live: a steer send is admitted into a real session, and the enum is the server\'s', { skip: SKIP }, async () => {
  const transport = await import(pathToFileURL(TRANSPORT).href);
  const mod = await import(pathToFileURL(ENTRY).href);

  // The lane is a server-side enum, never a local convention.
  const doc = await transport.request('GET', '/openapi.json');
  assert.equal(doc.ok, true, 'openapi read failed: ' + JSON.stringify(doc));
  const schema = doc.json.components.schemas['Session.Inbox.Delivery'];
  assert.deepEqual(schema.enum, ['steer', 'queue'], 'the service declares exactly steer and queue');
  const props = doc.json.paths['/api/session/{sessionID}/synthetic'].post.requestBody.content['application/json'].schema.properties;
  for (const key of ['text', 'delivery', 'metadata', 'description']) {
    assert.ok(props[key], 'the synthetic route must accept ' + key);
  }

  const stamp = Date.now();
  const created = await transport.createSession({ title: 'oc-talk-live-steer ' + stamp });
  assert.equal(created.ok, true, 'probe session creation failed: ' + JSON.stringify(created));
  const sessionID = created.json.data.id;
  assert.match(sessionID, /^ses_/, 'the service must return a real session id');
  const callerCreated = await transport.createSession({ title: 'oc-talk-live-caller ' + stamp });
  assert.equal(callerCreated.ok, true, 'caller session creation failed: ' + JSON.stringify(callerCreated));
  const callerID = callerCreated.json.data.id;
  assert.notEqual(callerID, sessionID, 'the probe needs two distinct sessions');

  const { ctx, added } = host();
  await mod.default.setup(ctx);
  const context = { sessionID: callerID, signal: undefined };
  const text = 'stop, that is wrong: probe correction ' + stamp;
  const sent = JSON.parse(
    (await added.find((t) => t.name === 'talk_send').execute({ session: sessionID, text, delivery: 'steer' }, context)).content,
  );
  assert.equal(sent.error, undefined, 'steer send failed: ' + JSON.stringify(sent));
  assert.equal(sent.delivered, true);
  assert.equal(sent.delivery, 'steer', 'an explicit steer must be the lane the server accepted');
  assert.equal(sent.deliveryReason, 'explicit');

  const inbox = await readInbox(added.find((t) => t.name === 'talk_inbox'), { session: sessionID, limit: 20 }, { sessionID, signal: undefined });
  assert.equal(inbox.error, undefined, 'inbox failed: ' + JSON.stringify(inbox));
  const found = inbox.messages.find((m) => typeof m.text === 'string' && m.text.includes(text));
  assert.ok(found, 'the steered text must be admitted: ' + JSON.stringify(inbox.messages));
  assert.notEqual(found.role, 'user', 'the correction is synthetic input, not a user turn');
  console.log('live steer probe: session=' + sessionID + ' row=' + JSON.stringify(found));
});

test('live: a send from one real session lands in another, and both inboxes carry the addressed ids', { skip: SKIP }, async () => {
  const transport = await import(pathToFileURL(TRANSPORT).href);
  const mod = await import(pathToFileURL(ENTRY).href);

  const stamp = Date.now();
  const senderTitle = 'oc-talk-guard-sender ' + stamp;
  const receiverTitle = 'oc-talk-guard-receiver ' + stamp;
  const senderCreated = await transport.createSession({ title: senderTitle });
  assert.equal(senderCreated.ok, true, 'sender session creation failed: ' + JSON.stringify(senderCreated));
  const receiverCreated = await transport.createSession({ title: receiverTitle });
  assert.equal(receiverCreated.ok, true, 'receiver session creation failed: ' + JSON.stringify(receiverCreated));
  const senderID = senderCreated.json.data.id;
  const receiverID = receiverCreated.json.data.id;
  assert.match(senderID, /^ses_/, 'the sender must be a real session id');
  assert.match(receiverID, /^ses_/, 'the receiver must be a real session id');
  assert.notEqual(senderID, receiverID, 'the guard needs two distinct sessions');

  const { ctx, added } = host();
  await mod.default.setup(ctx);
  const send = added.find((t) => t.name === 'talk_send');
  const inbox = added.find((t) => t.name === 'talk_inbox');
  assert.ok(send && inbox, 'the production plugin must register talk_send and talk_inbox');

  const outbound = 'oc-talk guard outbound ' + stamp;
  const reply = 'oc-talk guard reply ' + stamp;
  const sent = JSON.parse((await send.execute({ session: receiverID, text: outbound }, { sessionID: senderID })).content);
  assert.equal(sent.error, undefined, 'outbound send failed: ' + JSON.stringify(sent));
  assert.equal(sent.delivered, true);
  assert.equal(sent.delivery, 'steer');
  assert.match(sent.id, /^msg_/, 'the admission must carry a message id');
  assert.equal(sent.sessionID, receiverID, 'the outbound target is the other session');
  assert.equal(sent.title, receiverTitle);
  assert.deepEqual(sent.from, { sessionID: senderID, title: senderTitle }, 'the outbound sender is the calling session');
  assert.equal(sent.replyTo, senderID, 'the peer must be told to reply to the sender, not itself');

  const peerInbox = await readInbox(inbox, { session: receiverID, limit: 20 }, { sessionID: receiverID });
  assert.equal(peerInbox.error, undefined, 'peer inbox failed: ' + JSON.stringify(peerInbox));
  assert.equal(peerInbox.sessionID, receiverID);
  const delivered = peerInbox.messages.find((m) => typeof m.text === 'string' && m.text.includes(outbound));
  assert.ok(delivered, 'the outbound text must be in the peer inbox: ' + JSON.stringify(peerInbox.messages));
  assert.equal(delivered.id, sent.id, 'the inbox row id is the admission id');
  assert.notEqual(delivered.role, 'user', 'the note is synthetic input, never a TUI user turn');
  assert.ok(delivered.text.startsWith('[oc-talk] from ' + senderID + ' "' + senderTitle + '"'), 'the envelope names the sender');
  assert.ok(delivered.text.includes('Reply with talk_send(session="' + senderID + '", text="...")'), 'the envelope names the reply target');
  assert.equal(peerInbox.messages.some((m) => typeof m.text === 'string' && m.text.includes(reply)), false, 'the peer inbox must not contain the later reply');

  const answered = JSON.parse((await send.execute({ session: senderID, text: reply }, { sessionID: receiverID })).content);
  assert.equal(answered.error, undefined, 'reply send failed: ' + JSON.stringify(answered));
  assert.equal(answered.delivered, true);
  assert.match(answered.id, /^msg_/);
  assert.notEqual(answered.id, sent.id, 'each direction must carry its own message id');
  assert.equal(answered.sessionID, senderID, 'the reply target is the original sender');
  assert.equal(answered.title, senderTitle);
  assert.deepEqual(answered.from, { sessionID: receiverID, title: receiverTitle }, 'the reply sender is the other session');
  assert.equal(answered.replyTo, receiverID);

  const ownInbox = await readInbox(inbox, { session: senderID, limit: 20 }, { sessionID: senderID });
  assert.equal(ownInbox.error, undefined, 'sender inbox failed: ' + JSON.stringify(ownInbox));
  assert.equal(ownInbox.sessionID, senderID);
  const returned = ownInbox.messages.find((m) => typeof m.text === 'string' && m.text.includes(reply));
  assert.ok(returned, 'the reply must be in the sender inbox: ' + JSON.stringify(ownInbox.messages));
  assert.equal(returned.id, answered.id, 'the reply inbox row id is the reply admission id');
  assert.ok(returned.text.startsWith('[oc-talk] from ' + receiverID + ' "' + receiverTitle + '"'), 'the reply envelope names the other session');
  assert.equal(ownInbox.messages.some((m) => typeof m.text === 'string' && m.text.includes(outbound)), false, 'the sender inbox must not contain its own outbound note');
});
