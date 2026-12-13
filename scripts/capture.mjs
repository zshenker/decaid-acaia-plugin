// SPDX-License-Identifier: GPL-3.0-or-later
// Record Decaid's scale snapshots and logs during a hardware session.
// Usage: node scripts/capture.mjs <tablet-ip> <label> [port]
// Writes captures/<label>.jsonl. Read-only: it sends nothing to Decaid.
import { createWriteStream, mkdirSync } from 'node:fs';

const [host, label, port = '8080'] = process.argv.slice(2);
if (!host || !label || !/^[\w.-]+$/.test(label)) {
  console.error('usage: node scripts/capture.mjs <tablet-ip> <label> [port]');
  process.exit(2);
}

mkdirSync('captures', { recursive: true });
const path = `captures/${label}.jsonl`;
const out = createWriteStream(path, { flags: 'a' });
const channels = ['ws/v1/scale/snapshot', 'ws/v1/logs'];
const sockets = [];
let stopping = false;

function record(channel, event, data) {
  out.write(`${JSON.stringify({ at: new Date().toISOString(), channel, event, data })}\n`);
}

function open(channel) {
  const socket = new WebSocket(`ws://${host}:${port}/${channel}`);
  socket.addEventListener('open', () => record(channel, 'open'));
  socket.addEventListener('message', (message) => {
    let data = message.data;
    try {
      data = JSON.parse(data);
    } catch {}
    record(channel, 'message', data);
  });
  socket.addEventListener('close', () => {
    record(channel, 'close');
    if (!stopping) setTimeout(() => sockets.push(open(channel)), 1000);
  });
  socket.addEventListener('error', () => record(channel, 'error'));
  return socket;
}

for (const channel of channels) sockets.push(open(channel));
console.log(`recording ${channels.join(', ')} from ${host}:${port} to ${path}; Ctrl-C to stop`);

process.on('SIGINT', () => {
  stopping = true;
  for (const socket of sockets) socket.close();
  out.end(() => process.exit(0));
});
