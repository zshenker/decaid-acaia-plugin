import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';

import { openSocket } from '../scripts/ws-client.mjs';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function serverFrame(opcode, payload, fin = true) {
  const body = Buffer.from(payload);
  let header;
  if (body.length < 126) header = Buffer.from([(fin ? 0x80 : 0) | opcode, body.length]);
  else {
    header = Buffer.alloc(4);
    header[0] = (fin ? 0x80 : 0) | opcode;
    header[1] = 126;
    header.writeUInt16BE(body.length, 2);
  }
  return Buffer.concat([header, body]);
}

async function withServer(onUpgrade, run) {
  const sockets = new Set();
  const server = createServer((_req, res) => {
    res.writeHead(403);
    res.end();
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('upgrade', onUpgrade);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await run(server.address().port);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
}

test('the handshake carries no browser headers, and text frames are read', async () => {
  let headers;
  const long = 'x'.repeat(300);
  const messages = [];
  await withServer((req, socket) => {
    headers = req.headers;
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    const frames = Buffer.concat([
      serverFrame(0x1, '{"weight":1}'),
      serverFrame(0x9, 'ping'),
      serverFrame(0x1, 'split ', false),
      serverFrame(0x0, 'message'),
      serverFrame(0x1, long),
    ]);
    socket.write(frames.subarray(0, 5));
    setTimeout(() => socket.write(frames.subarray(5)), 20);
    socket.on('data', () => {});
  }, (port) =>
    new Promise((resolve) => {
      const client = openSocket(`ws://127.0.0.1:${port}/ws/v1/scale/snapshot`, {
        onMessage: (text) => {
          messages.push(text);
          if (messages.length === 3) client.close();
        },
        onClose: resolve,
      });
      setTimeout(() => client.close(), 2000);
    }),
  );
  assert.deepEqual(messages, ['{"weight":1}', 'split message', long]);
  assert.equal(headers.origin, undefined);
  assert.deepEqual(Object.keys(headers).filter((name) => name.startsWith('sec-fetch')), []);
});

test('a refused upgrade closes with the HTTP status', async () => {
  const reason = await withServer(
    (_req, socket) => socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n'),
    (port) => new Promise((resolve) => openSocket(`ws://127.0.0.1:${port}/ws/v1/logs`, { onClose: resolve })),
  );
  assert.equal(reason, 'refused: HTTP 403');
});
