import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { OP, encodeFrame, createDecoder, createClient } from '../src/ipc.mjs';

// Feature proof over a REAL OS pipe transport with a controlled fake server.
// The client is pointed at our private pipe via the injected `connect` seam,
// so no real Discord client is ever contacted and no presence can change.
test(
  'controlled pipe: handshake, SET_ACTIVITY and PING/PONG over a real pipe socket',
  { timeout: 20000 },
  async (t) => {
    const pipePath =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\oc-discord-proof-${process.pid}-${Date.now()}`
        : path.join(os.tmpdir(), `oc-discord-proof-${process.pid}-${Date.now()}.sock`);

    const serverSockets = new Set();
    const captured = {};
    let resolveDone;
    const done = new Promise((resolve) => {
      resolveDone = resolve;
    });

    const server = net.createServer((socket) => {
      serverSockets.add(socket);
      socket.on('close', () => serverSockets.delete(socket));
      socket.on('error', () => {});
      const decoder = createDecoder();
      socket.on('data', (chunk) => {
        let frames;
        try {
          frames = decoder.push(chunk);
        } catch {
          return;
        }
        for (const frame of frames) {
          if (frame.op === OP.HANDSHAKE) {
            captured.handshake = frame.json;
            socket.write(
              encodeFrame(OP.FRAME, { cmd: 'DISPATCH', evt: 'READY', data: {} }),
            );
          } else if (
            frame.op === OP.FRAME &&
            frame.json &&
            frame.json.cmd === 'SET_ACTIVITY'
          ) {
            captured.activity = frame.json;
            socket.write(encodeFrame(OP.PING, { probe: 'controlled' }));
          } else if (frame.op === OP.PONG) {
            captured.pongRaw = frame.raw;
            resolveDone(captured);
          }
        }
      });
    });

    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(pipePath, resolve);
      });
    } catch (err) {
      if (err && err.code === 'EADDRINUSE') {
        t.skip(`controlled pipe unavailable: ${err.message}`);
        return;
      }
      throw err;
    }

    const client = createClient({
      clientId: 'controlled-proof-client',
      pid: process.pid,
      connect: () => net.connect(pipePath),
      minIntervalMs: 10,
      log: () => {},
    });

    let timer = null;
    try {
      client.start();
      client.setActivity({ details: 'controlled pipe proof', state: 'proof' });

      const proof = await Promise.race([
        done,
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('timed out waiting for controlled-pipe proof')),
            10000,
          );
        }),
      ]);

      assert.equal(proof.handshake.v, 1);
      assert.equal(proof.handshake.client_id, 'controlled-proof-client');
      assert.equal(proof.activity.cmd, 'SET_ACTIVITY');
      assert.equal(proof.activity.args.pid, process.pid);
      assert.equal(proof.activity.args.activity.details, 'controlled pipe proof');
      assert.equal(proof.activity.args.activity.state, 'proof');
      assert.ok(
        String(proof.pongRaw).includes('controlled'),
        'PONG must echo the PING payload',
      );
      assert.equal(client.state().status, 'ready');
    } finally {
      if (timer !== null) clearTimeout(timer);
      await client.stop();
      for (const socket of serverSockets) {
        try {
          socket.destroy();
        } catch {
          /* already gone */
        }
      }
      await new Promise((resolve) => server.close(() => resolve()));
    }
  },
);
