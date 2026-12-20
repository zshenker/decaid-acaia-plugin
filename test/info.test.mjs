import assert from 'node:assert/strict';
import { test } from 'node:test';

import { frame, minimalWeightFrame, settingsFrame } from './frames.mjs';
import { advance, flush, ready, trackUnhandled } from './harness.mjs';

async function emit(scale, ...notifications) {
  for (const bytes of notifications) {
    await scale.emit(bytes);
    await flush();
  }
}

const rejection = (code) =>
  Object.assign(new Error('BLE session retired'), { code });

test('the first status publishes the battery level as session info', async (t) => {
  const { scale } = await ready(t);
  assert.deepEqual(scale.infos, [{ batteryLevel: 93 }]);
});

test('the battery level is published again only when it changes', async (t) => {
  const { scale } = await ready(t);
  await emit(
    scale,
    settingsFrame(93),
    minimalWeightFrame(),
    settingsFrame(72),
    settingsFrame(72),
    minimalWeightFrame(),
    settingsFrame(71),
  );
  assert.deepEqual(scale.infos, [
    { batteryLevel: 93 },
    { batteryLevel: 72 },
    { batteryLevel: 71 },
  ]);
});

test('a status-only notification publishes the battery level', async (t) => {
  const { scale } = await ready(t);
  scale.published.length = 0;
  await emit(scale, settingsFrame(50));
  assert.deepEqual(scale.infos.at(-1), { batteryLevel: 50 });
  assert.deepEqual(scale.published, []);
});

test('an out-of-range battery is never published as info', async (t) => {
  const { scale } = await ready(t, { settingsReply: frame(0x08, [0xe5, 2, 2]) });
  await emit(scale, settingsFrame(0xe5), minimalWeightFrame());
  assert.deepEqual(scale.infos, []);
  assert.deepEqual(scale.weights, [175.9]);
});

test('a rejected info publication is logged once and weights continue', async (t) => {
  const unhandled = trackUnhandled(t);
  const { scale, logs } = await ready(t);
  scale.infoBehavior = () => Promise.reject(rejection('stale_session'));
  await emit(
    scale,
    settingsFrame(72),
    minimalWeightFrame(),
    settingsFrame(71),
    minimalWeightFrame(),
  );
  assert.deepEqual(scale.weights, [175.9, 175.9]);
  assert.equal(scale.infos.length, 3);
  const rejections = logs.filter((line) => line.includes('stale_session'));
  assert.equal(rejections.length, 1, JSON.stringify(logs));
  assert.deepEqual(unhandled, []);
});

test('a pending info publication does not hold back weights', async (t) => {
  const { scale } = await ready(t);
  scale.infoBehavior = () => new Promise(() => {});
  await emit(scale, [...settingsFrame(72), ...minimalWeightFrame()]);
  assert.deepEqual(scale.weights, [175.9]);
  assert.equal(scale.published.at(-1).battery, 72);
});

test('a host without publishInfo still receives weights', async (t) => {
  const unhandled = trackUnhandled(t);
  const { scale } = await ready(t, { supportsInfo: false });
  await emit(scale, settingsFrame(72), minimalWeightFrame());
  assert.deepEqual(scale.weights, [175.9]);
  assert.deepEqual(scale.infos, []);
  assert.deepEqual(unhandled, []);
});

test('a new connection publishes the battery level again', async (t) => {
  const { driver, scale } = await ready(t);
  assert.deepEqual(scale.infos, [{ batteryLevel: 93 }]);
  scale.linkLost();
  scale.initFrameSent = false;
  const reconnecting = driver.connect(scale.session);
  for (let i = 0; i < 40 && scale.infos.length < 2; i++) {
    await advance(50);
  }
  await reconnecting;
  assert.deepEqual(scale.infos, [{ batteryLevel: 93 }, { batteryLevel: 93 }]);
});
