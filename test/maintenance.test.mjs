import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  configCommand,
  eventFrame,
  heartbeatButtonFrame,
  heartbeatCommand,
  identCommand,
  minimalWeightFrame,
  tareCommand,
  weightBody,
} from './frames.mjs';
import {
  advance,
  connected,
  IPS_SERVICE,
  PYXIS_SERVICE,
  ready,
  trackUnhandled,
  useFakeTime,
} from './harness.mjs';

const PROTOCOLS = [
  ['IPS', IPS_SERVICE],
  ['Pyxis', PYXIS_SERVICE],
];

async function keepAlive(scale, ms, frame = minimalWeightFrame) {
  for (let elapsed = 0; elapsed < ms; elapsed += 1000) {
    await scale.emit(frame());
    await advance(Math.min(1000, ms - elapsed));
  }
}

test('a heartbeat is sent every two seconds', async (t) => {
  const { scale } = await ready(t);
  await keepAlive(scale, 6100);
  const heartbeats = scale.commands(0x00);
  assert.equal(heartbeats.length, 3);
  assert.deepEqual(heartbeats[0].bytes, heartbeatCommand);
});

test('the heartbeat keeps a fixed two-second rate when writes are slow', async (t) => {
  const { scale } = await ready(t);
  scale.writeBehavior = (bytes) =>
    bytes[2] === 0x00
      ? new Promise((resolve) => setTimeout(resolve, 1500))
      : undefined;
  await keepAlive(scale, 10100);
  assert.equal(scale.commands(0x00).length, 5);
});

test('a blocked heartbeat write skips beats instead of piling up', async (t) => {
  const { scale } = await ready(t);
  scale.writeBehavior = (bytes) =>
    bytes[2] === 0x00 ? new Promise(() => {}) : undefined;
  await keepAlive(scale, 12000);
  assert.equal(scale.commands(0x00).length, 1);
});

test('heartbeats stop after disconnect', async (t) => {
  const { scale, driver } = await ready(t);
  await keepAlive(scale, 2100);
  driver.disconnect({});
  await advance(6000);
  assert.equal(scale.commands(0x00).length, 1);
});

test('heartbeat failures stay contained and do not trigger a re-identify', async (t) => {
  const unhandled = trackUnhandled(t);
  const { scale } = await ready(t);
  scale.writeBehavior = async (bytes) => {
    if (bytes[2] === 0x00) throw new Error('heartbeat failed');
  };
  await keepAlive(scale, 6100);
  assert.equal(scale.commands(0x00).length, 3);
  assert.equal(scale.commands(0x0b).length, 0);
  assert.equal(scale.commands(0x0c).length, 0);
  assert.equal(unhandled.length, 0);
});

test('a link loss stops the heartbeat and the stall watchdog', async (t) => {
  const { scale } = await ready(t);
  scale.linkLost();
  await advance(10000);
  assert.equal(scale.commands(0x00).length, 0);
  assert.equal(scale.commands(0x0b).length, 0);
  assert.equal(scale.reportedDisconnects, 0);
});

for (const [label, service] of PROTOCOLS) {
  test(`${label}: a silent scale is re-identified after three seconds`, async (t) => {
    const { scale } = await ready(t, { services: [service] });
    await advance(2900);
    assert.equal(scale.commands(0x0b).length, 0);
    await advance(200);
    assert.deepEqual(scale.commands(0x0b).map((write) => write.bytes), [
      identCommand,
    ]);
    await advance(250);
    assert.deepEqual(scale.commands(0x0c).map((write) => write.bytes), [
      configCommand,
    ]);
    assert.equal(scale.reportedDisconnects, 0);
  });

  test(`${label}: frames resuming after a re-identify keep the scale connected`, async (t) => {
    const { scale } = await ready(t, { services: [service] });
    await advance(4000);
    await keepAlive(scale, 10000);
    assert.equal(scale.commands(0x0b).length, 1);
    assert.equal(scale.reportedDisconnects, 0);
  });

  test(`${label}: a scale still silent after re-identify is reported disconnected`, async (t) => {
    const { scale } = await ready(t, { services: [service] });
    await advance(6900);
    assert.equal(scale.reportedDisconnects, 0);
    await advance(200);
    assert.equal(scale.reportedDisconnects, 1);
    const heartbeats = scale.commands(0x00).length;
    await advance(10000);
    assert.equal(scale.reportedDisconnects, 1);
    assert.equal(scale.commands(0x00).length, heartbeats);
    assert.equal(scale.commands(0x0b).length, 1);
  });

  test(`${label}: valid frames, including button records, keep the scale alive`, async (t) => {
    const { scale } = await ready(t, { services: [service] });
    let index = 0;
    await keepAlive(scale, 15000, () =>
      index++ % 2 ? heartbeatButtonFrame() : minimalWeightFrame(),
    );
    assert.equal(scale.commands(0x0b).length, 0);
    assert.equal(scale.reportedDisconnects, 0);
  });

  test(`${label}: error readings keep the scale alive`, async (t) => {
    const { scale } = await ready(t, { services: [service] });
    await keepAlive(scale, 15000, () =>
      eventFrame(5, [...weightBody.slice(0, 5), 5 << 2]),
    );
    assert.equal(scale.commands(0x0b).length, 0);
    assert.equal(scale.reportedDisconnects, 0);
  });

  test(`${label}: malformed frames do not keep the scale alive`, async (t) => {
    const { scale } = await ready(t, { services: [service] });
    await keepAlive(scale, 7100, () => {
      const corrupt = minimalWeightFrame();
      corrupt[corrupt.length - 1] ^= 0x01;
      return corrupt;
    });
    assert.equal(scale.reportedDisconnects, 1);
  });

  test(`${label}: the stall watchdog is independent of blocked writes`, async (t) => {
    const { scale } = await ready(t, { services: [service] });
    scale.writeBehavior = () => new Promise(() => {});
    await advance(7100);
    assert.equal(scale.reportedDisconnects, 1);
  });
}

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
