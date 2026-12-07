import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  heartbeatButtonFrame,
  heartbeatCommand,
  minimalWeightFrame,
  tareCommand,
} from './frames.mjs';
import {
  advance,
  connected,
  PYXIS_SERVICE,
  ready,
  trackUnhandled,
  useFakeTime,
} from './harness.mjs';

test('a heartbeat is sent every three seconds', async (t) => {
  const { scale } = await ready(t);
  await advance(9100);
  const heartbeats = scale.commands(0x00);
  assert.equal(heartbeats.length, 3);
  assert.deepEqual(heartbeats[0].bytes, heartbeatCommand);
});

test('heartbeats are serialized behind a blocked write and stop after disconnect', async (t) => {
  const { scale, driver } = await ready(t);
  let release;
  scale.writeBehavior = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  await advance(12000);
  assert.equal(scale.commands(0x00).length, 1);

  driver.disconnect({});
  release();
  await advance(6000);
  assert.equal(scale.commands(0x00).length, 1);
});

test('heartbeat failures stay contained and the config is not resent', async (t) => {
  const unhandled = trackUnhandled(t);
  const { scale } = await ready(t);
  scale.writeBehavior = async (bytes) => {
    if (bytes[2] === 0x00) throw new Error('heartbeat failed');
  };
  await advance(6100);
  assert.equal(scale.commands(0x00).length, 2);
  assert.equal(scale.commands(0x0c).length, 0);
  assert.equal(unhandled.length, 0);
});

test('a link loss stops the heartbeat', async (t) => {
  const { scale } = await ready(t);
  scale.linkLost();
  await advance(6100);
  assert.equal(scale.commands(0x00).length, 0);
});

test('a silent Pyxis scale is reported disconnected after five seconds', async (t) => {
  const { scale } = await ready(t, { services: [PYXIS_SERVICE] });
  await advance(4900);
  assert.equal(scale.reportedDisconnects, 0);
  await advance(200);
  assert.equal(scale.reportedDisconnects, 1);
  await advance(6000);
  assert.equal(scale.reportedDisconnects, 1);
  assert.equal(scale.commands(0x00).length, 1);
});

test('valid frames, including button records, keep a Pyxis scale alive', async (t) => {
  const { scale } = await ready(t, { services: [PYXIS_SERVICE] });
  for (let i = 0; i < 6; i++) {
    await advance(3000);
    await scale.emit(i % 2 ? heartbeatButtonFrame() : minimalWeightFrame());
  }
  assert.equal(scale.reportedDisconnects, 0);
});

test('malformed frames do not keep a Pyxis scale alive', async (t) => {
  const { scale } = await ready(t, { services: [PYXIS_SERVICE] });
  for (let i = 0; i < 12; i++) {
    await scale.emit([0xef, 0xdd, 0x0c, 0x0c, 0x05, 0xaa, 0xbb]);
    await advance(500);
  }
  assert.equal(scale.reportedDisconnects, 1);
});

test('the Pyxis watchdog is independent of a blocked heartbeat', async (t) => {
  const { scale } = await ready(t, { services: [PYXIS_SERVICE] });
  scale.writeBehavior = () => new Promise(() => {});
  await advance(6000);
  assert.equal(scale.reportedDisconnects, 1);
});

test('an IPS scale has no silence watchdog', async (t) => {
  const { scale } = await ready(t);
  await advance(12000);
  assert.equal(scale.reportedDisconnects, 0);
});

test('tare sends the command three times', async (t) => {
  const { scale, driver } = await ready(t);
  const taring = driver.tare();
  await advance(300);
  await taring;
  const tares = scale.commands(0x04);
  assert.equal(tares.length, 3);
  assert.deepEqual(tares[0].bytes, tareCommand);
});

test('tare rejects when the scale is not connected', async (t) => {
  useFakeTime(t);
  const { driver, connecting } = await connected({ respondToConfig: false });
  connecting.catch(() => {});
  driver.disconnect({});
  await assert.rejects(driver.tare(), /not connected/);
});
