import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  eventFrame,
  minimalWeightFrame,
  realSettingsFrame,
  realWeightFrame,
  statusFrame,
} from './frames.mjs';
import {
  advance,
  connected,
  FakeScale,
  flush,
  ready,
  useFakeTime,
} from './harness.mjs';

const ouncesWeightBody = [0x7f, 0x00, 0x00, 0x00, 0x02, 0x00];
const kilogramsWeightBody = [0x24, 0x00, 0x00, 0x00, 0x03, 0x00];

async function weightsAfter(scale, ...notifications) {
  scale.published.length = 0;
  for (const bytes of notifications) {
    await scale.emit(bytes);
    await flush();
  }
  return scale.weights;
}

function near(actual, expected) {
  assert.equal(actual.length, expected.length, JSON.stringify(actual));
  actual.forEach((value, index) =>
    assert.ok(
      Math.abs(value - expected[index]) < 0.001,
      `${value} is not ${expected[index]}`,
    ),
  );
}

test('ounce weights are converted to grams', async (t) => {
  const { scale } = await ready(t);
  near(
    await weightsAfter(scale, statusFrame(5), eventFrame(5, ouncesWeightBody)),
    [36.00389437],
  );
});

test('kilogram weights are converted to grams', async (t) => {
  const { scale } = await ready(t);
  near(
    await weightsAfter(
      scale,
      statusFrame(1),
      eventFrame(5, kilogramsWeightBody),
    ),
    [36],
  );
});

test('gram weights are unchanged by a real grams status', async (t) => {
  const { scale } = await ready(t);
  assert.equal(realSettingsFrame[5], 0x02);
  near(await weightsAfter(scale, realSettingsFrame, realWeightFrame), [175.9]);
});

test('the unit high bit is masked', async (t) => {
  const { scale } = await ready(t);
  near(
    await weightsAfter(
      scale,
      statusFrame(0x85),
      eventFrame(5, ouncesWeightBody),
    ),
    [36.00389437],
  );
});

test('an unknown unit keeps the last known unit', async (t) => {
  const { scale } = await ready(t);
  near(
    await weightsAfter(
      scale,
      statusFrame(5),
      statusFrame(9),
      eventFrame(5, ouncesWeightBody),
    ),
    [36.00389437],
  );
});

test('weights are grams before any status', async (t) => {
  const { scale } = await ready(t);
  near(await weightsAfter(scale, minimalWeightFrame()), [175.9]);
});

test('the unit resets to grams when the same driver reconnects', async (t) => {
  useFakeTime(t);
  const first = await connected();
  await advance(2000);
  await first.connecting;
  await first.scale.emit(statusFrame(5));
  await flush();
  first.driver.disconnect({});

  const replacement = new FakeScale();
  const reconnecting = first.driver.connect(replacement.session);
  await advance(2000);
  await reconnecting;
  near(await weightsAfter(replacement, minimalWeightFrame()), [175.9]);
  first.driver.disconnect({});
});
