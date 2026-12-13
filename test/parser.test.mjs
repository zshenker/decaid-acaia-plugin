import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  eventFrame,
  frame,
  heartbeatButtonFrame,
  heartbeatTimerFrame,
  heartbeatWeightFrame,
  minimalWeightFrame,
  realSettingsFrame,
  realWeightFrame,
  secondWeightBody,
  settingsFrame,
  weightBody,
} from './frames.mjs';
import { flush, ready } from './harness.mjs';

async function emit(scale, ...notifications) {
  for (const bytes of notifications) {
    await scale.emit(bytes);
    await flush();
  }
}

test('each weight is published with the sample of its notification', async (t) => {
  const { scale } = await ready(t);
  await emit(scale, minimalWeightFrame());
  assert.deepEqual(scale.weights, [175.9]);
  assert.equal(scale.published[0].sample, scale.lastSample);
});

test('a heartbeat timer record publishes nothing and a heartbeat weight publishes 175.9g', async (t) => {
  const { scale } = await ready(t);
  await emit(scale, heartbeatTimerFrame(), heartbeatWeightFrame());
  assert.deepEqual(scale.weights, [175.9]);
});

test('heartbeat timer and button records never publish weight', async (t) => {
  const { scale } = await ready(t);
  await emit(scale, heartbeatTimerFrame(), heartbeatButtonFrame());
  assert.deepEqual(scale.weights, []);
});

test('unknown and incomplete heartbeat records are rejected without losing the next weight', async (t) => {
  for (const bad of [
    eventFrame(11, [0, 0, 9, 0]),
    eventFrame(11, [0, 0, 5, ...weightBody.slice(0, 5)]),
  ]) {
    await t.test(String(bad), async (t) => {
      const { scale } = await ready(t);
      await emit(scale, [...bad, ...minimalWeightFrame()]);
      assert.deepEqual(scale.weights, [175.9]);
    });
  }
});

test('a direct weight accepts complete trailing records', async (t) => {
  const { scale } = await ready(t);
  await emit(scale, eventFrame(5, [...weightBody, 7, 0x01, 0x1e, 0x05]));
  assert.deepEqual(scale.weights, [175.9]);
});

test('complete weights ignore unknown or incomplete trailing records', async (t) => {
  for (const candidate of [
    eventFrame(5, [...weightBody, 0x09]),
    eventFrame(5, [...weightBody, 0x07, 0x01]),
    eventFrame(11, [0, 0, 5, ...weightBody, 0x09]),
    eventFrame(11, [0, 0, 5, ...weightBody, 0x07, 0x01]),
  ]) {
    await t.test(String(candidate), async (t) => {
      const { scale } = await ready(t);
      await emit(scale, candidate);
      assert.deepEqual(scale.weights, [175.9]);
    });
  }
});

test('weight flags use bit 0x02, and only bit 0x02, for the negative sign', async (t) => {
  const { scale } = await ready(t);
  await emit(
    scale,
    eventFrame(5, [...weightBody.slice(0, 5), 0x02]),
    eventFrame(5, [...weightBody.slice(0, 5), 0x01]),
    eventFrame(5, [...weightBody.slice(0, 5), 0x03]),
  );
  assert.deepEqual(scale.weights, [-175.9, 175.9, -175.9]);
});

test('truncated direct and heartbeat weights recover before a valid frame', async (t) => {
  for (const candidate of [minimalWeightFrame(), heartbeatWeightFrame()]) {
    await t.test(String(candidate[4]), async (t) => {
      const { scale } = await ready(t);
      const weightOffset = candidate[4] === 5 ? 5 : 8;
      await emit(scale, candidate.slice(0, weightOffset + 5));
      assert.deepEqual(scale.weights, []);
      await emit(scale, minimalWeightFrame());
      assert.deepEqual(scale.weights, [175.9]);
    });
  }
});

test('truncated real records preserve the following weight frame', async (t) => {
  for (let cut = 11; cut < realWeightFrame.length; cut++) {
    await t.test(`cut at ${cut}`, async (t) => {
      const { scale } = await ready(t);
      await emit(scale, realWeightFrame.slice(0, cut));
      assert.deepEqual(scale.weights, []);
      await emit(scale, eventFrame(5, secondWeightBody));
      assert.deepEqual(scale.weights, [42]);
    });
  }
});

test('two weights in one notification publish the latest once', async (t) => {
  const { scale } = await ready(t);
  await emit(scale, [
    ...minimalWeightFrame(),
    ...eventFrame(5, secondWeightBody),
  ]);
  assert.deepEqual(scale.weights, [42]);
  assert.equal(scale.published[0].sample, scale.lastSample);
});

test('embedded header bytes remain inside a complete weight payload', async (t) => {
  const { scale } = await ready(t);
  await emit(scale, eventFrame(5, [0xef, 0xdd, 0x00, 0x00, 0x01, 0x00]));
  assert.deepEqual(scale.weights, [5681.5]);
});

test('short and oversized frames cannot consume the following weight frame', async (t) => {
  for (const prefix of [
    [0xef, 0xdd, 0x0c, 0x02, 0x05, 0xaa, 0xbb],
    [0xef, 0xdd, 0x0c, 0x0c, 0x05, ...weightBody.slice(0, 2)],
    [0xef, 0xdd, 0x0c, 0xff, 0x05, 0x00],
  ]) {
    await t.test(String(prefix), async (t) => {
      const { scale } = await ready(t);
      await emit(scale, [...prefix, ...realWeightFrame]);
      assert.deepEqual(scale.weights, [175.9]);
    });
  }
});

test('unsupported frames isolate embedded headers', async (t) => {
  const { scale } = await ready(t);
  await emit(scale, [
    ...frame(0x0b, [0x01, ...minimalWeightFrame()]),
    ...minimalWeightFrame(),
  ]);
  assert.deepEqual(scale.weights, [175.9]);
});

test('concatenated settings and weight frames are both processed', async (t) => {
  for (const frames of [
    [...settingsFrame(72), ...minimalWeightFrame()],
    [...minimalWeightFrame(), ...settingsFrame(72)],
  ]) {
    await t.test(String(frames[2]), async (t) => {
      const { scale } = await ready(t);
      await emit(scale, frames, minimalWeightFrame());
      assert.equal(scale.published.at(-1).battery, 72);
    });
  }
});

test('the real declared-length settings frame updates the battery', async (t) => {
  const { scale } = await ready(t);
  await emit(scale, realSettingsFrame, minimalWeightFrame());
  assert.equal(scale.published.at(-1).battery, 93);
});

test('an out-of-range battery in the first status is published as unknown', async (t) => {
  const { scale } = await ready(t, { settingsReply: frame(0x08, [0xe5, 2, 2]) });
  await emit(scale, minimalWeightFrame());
  assert.deepEqual(scale.weights, [175.9]);
  assert.equal(scale.published.at(-1).battery, null);
});

test('split frames and split headers are retained', async (t) => {
  for (const split of [1, 3, 4, 8, 12, 16]) {
    await t.test(`split at ${split}`, async (t) => {
      const { scale } = await ready(t);
      await emit(scale, [0x99, ...realWeightFrame.slice(0, split)]);
      assert.deepEqual(scale.weights, []);
      await emit(scale, realWeightFrame.slice(split));
      assert.deepEqual(scale.weights, [175.9]);
      assert.equal(scale.published[0].sample, scale.lastSample);
    });
  }
});

test('the battery high bit is masked and an invalid battery is ignored', async (t) => {
  const { scale } = await ready(t);
  await emit(scale, settingsFrame(0xc8), minimalWeightFrame());
  assert.equal(scale.published.at(-1).battery, 72);
  await emit(scale, settingsFrame(0xe5), minimalWeightFrame());
  assert.equal(scale.published.at(-1).battery, 72);
});

test('a frame with a bad checksum emits nothing and the next valid frame parses', async (t) => {
  for (const index of [-2, -1]) {
    await t.test(`checksum byte ${index}`, async (t) => {
      const { scale } = await ready(t);
      const corrupt = minimalWeightFrame();
      corrupt[corrupt.length + index] ^= 0x01;
      await emit(scale, corrupt, eventFrame(5, secondWeightBody));
      assert.deepEqual(scale.weights, [42]);
    });
  }
});

test('a corrupted weight byte is rejected by the checksum', async (t) => {
  const { scale } = await ready(t);
  const corrupt = minimalWeightFrame();
  corrupt[6] ^= 0x40;
  await emit(scale, corrupt, minimalWeightFrame());
  assert.deepEqual(scale.weights, [175.9]);
});

test('a status frame with a bad checksum changes neither battery nor unit', async (t) => {
  const { scale } = await ready(t);
  const corrupt = frame(0x08, [72, 5, 2]);
  corrupt[corrupt.length - 1] ^= 0x01;
  await emit(scale, corrupt, minimalWeightFrame());
  assert.deepEqual(scale.weights, [175.9]);
  assert.equal(scale.published.at(-1).battery, 93);
});

for (const [type, name] of [
  [4, 'overweight'],
  [5, 'ER303'],
  [6, 'underload'],
]) {
  test(`${name} readings (type ${type}) publish no weight and are logged`, async (t) => {
    const { scale, logs } = await ready(t);
    const flags = type << 2;
    await emit(
      scale,
      eventFrame(5, [...weightBody.slice(0, 5), flags]),
      eventFrame(11, [0, 0, 5, ...weightBody.slice(0, 5), flags]),
      eventFrame(5, [...weightBody.slice(0, 5), flags]),
    );
    assert.deepEqual(scale.weights, []);
    assert.equal(logs.filter((line) => line.includes(name)).length, 1);
    await emit(scale, minimalWeightFrame());
    assert.deepEqual(scale.weights, [175.9]);
  });
}

test('regular reading types 0 to 3 publish weight', async (t) => {
  const { scale } = await ready(t);
  await emit(
    scale,
    ...[0, 1, 2, 3].map((type) =>
      eventFrame(5, [...weightBody.slice(0, 5), (type << 2) | 0x02]),
    ),
  );
  assert.deepEqual(scale.weights, [-175.9, -175.9, -175.9, -175.9]);
});

test('the weight magnitude is read as 32 bits, little-endian', async (t) => {
  const { scale } = await ready(t);
  await emit(scale, eventFrame(5, [0x00, 0x00, 0x00, 0x81, 0x01, 0x00]));
  assert.deepEqual(scale.weights, [216426086.4]);
});

test('an error reading is logged again after normal readings resume', async (t) => {
  const { scale, logs } = await ready(t);
  const overweight = () => eventFrame(5, [...weightBody.slice(0, 5), 4 << 2]);
  await emit(scale, overweight(), minimalWeightFrame(), overweight());
  assert.equal(logs.filter((line) => line.includes('overweight')).length, 2);
  assert.deepEqual(scale.weights, [175.9]);
});

test('a notification ending with an error reading publishes no weight', async (t) => {
  const { scale } = await ready(t);
  const overweight = eventFrame(5, [...weightBody.slice(0, 5), 4 << 2]);
  await emit(scale, [...minimalWeightFrame(), ...overweight]);
  assert.deepEqual(scale.weights, []);
  await emit(scale, [...overweight, ...minimalWeightFrame()]);
  assert.deepEqual(scale.weights, [175.9]);
});
