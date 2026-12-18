// SPDX-License-Identifier: GPL-3.0-or-later
// A read-only WebSocket client over a plain HTTP upgrade. Node's built-in WebSocket sends
// Sec-Fetch-Mode, which Decaid refuses as a cross-site browser request; this sends no browser
// headers, so Decaid admits it like curl.
import { randomBytes } from 'node:crypto';
import { request } from 'node:http';

const OPCODE_CONTINUATION = 0x0;
const OPCODE_TEXT = 0x1;
const OPCODE_CLOSE = 0x8;
const OPCODE_PING = 0x9;
const OPCODE_PONG = 0xa;

function maskedFrame(opcode, payload) {
  const mask = randomBytes(4);
  const body = Buffer.from(payload);
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i % 4];
  return Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | body.length]), mask, body]);
}

function nextFrame(buffer) {
  if (buffer.length < 2) return null;
  const fin = (buffer[0] & 0x80) !== 0;
  const opcode = buffer[0] & 0x0f;
  const masked = (buffer[1] & 0x80) !== 0;
  let length = buffer[1] & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < 4) return null;
    length = buffer.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    if (buffer.length < 10) return null;
    length = Number(buffer.readBigUInt64BE(2));
    offset = 10;
  }
  const maskLength = masked ? 4 : 0;
  const end = offset + maskLength + length;
  if (buffer.length < end) return null;
  const payload = Buffer.from(buffer.subarray(offset + maskLength, end));
  if (masked) {
    const mask = buffer.subarray(offset, offset + 4);
    for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
  }
  return { fin, opcode, payload, rest: buffer.subarray(end) };
}

export function openSocket(url, { onOpen = () => {}, onMessage = () => {}, onClose = () => {} } = {}) {
  const target = new URL(url);
  target.protocol = target.protocol === 'wss:' ? 'https:' : 'http:';
  const req = request(target, {
    headers: {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
    },
  });
  let socket = null;
  let closed = false;
  const finish = (reason) => {
    if (closed) return;
    closed = true;
    onClose(reason);
  };

  req.on('upgrade', (_response, upgraded, head) => {
    socket = upgraded;
    onOpen();
    let buffer = head;
    let fragments = [];
    upgraded.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (let frame = nextFrame(buffer); frame; frame = nextFrame(buffer)) {
        buffer = frame.rest;
        if (frame.opcode === OPCODE_CLOSE) {
          upgraded.end(maskedFrame(OPCODE_CLOSE, frame.payload.subarray(0, 2)));
          return;
        }
        if (frame.opcode === OPCODE_PING) {
          upgraded.write(maskedFrame(OPCODE_PONG, frame.payload));
          continue;
        }
        if (frame.opcode !== OPCODE_TEXT && frame.opcode !== OPCODE_CONTINUATION) continue;
        fragments.push(frame.payload);
        if (frame.fin) {
          onMessage(Buffer.concat(fragments).toString('utf8'));
          fragments = [];
        }
      }
    });
    upgraded.on('close', () => finish('closed'));
    upgraded.on('error', (error) => finish(`error: ${error.message}`));
  });
  req.on('response', (response) => {
    response.resume();
    finish(`refused: HTTP ${response.statusCode}`);
  });
  req.on('error', (error) => finish(`error: ${error.message}`));
  req.end();

  return {
    close() {
      if (socket && !socket.destroyed) socket.end(maskedFrame(OPCODE_CLOSE, Buffer.alloc(0)), () => socket.destroy());
      else req.destroy();
    },
  };
}
