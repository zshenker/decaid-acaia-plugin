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
  flush,
  IPS_SERVICE,
  PYXIS_SERVICE,
  ready,
  useFakeTime,
} from './harness.mjs';

const PROTOCOLS = [
  ['IPS', IPS_SERVICE],
  ['Pyxis service', PYXIS_SERVICE],
];

const GRAMS_PER_OUNCE = 28.349523125;

const weightBody = (value, decimalPlaces, flags = 0x00) => [
  value & 0xff,
  (value >> 8) & 0xff,
  (value >> 16) & 0xff,
  (value >>> 24) & 0xff,
  decimalPlaces,
  flags,
];

const gramsBody = weightBody(1759, 1);
const ouncesBody = weightBody(1270, 3);
const sdkExampleBody = [0xd2, 0x04, 0x00, 0x00, 0x01, 0x00];

async function keepAlive(scale, ms) {
  for (let elapsed = 0; elapsed < ms; elapsed += 1000) {
    await scale.emit(minimalWeightFrame());
    await advance(Math.min(1000, ms - elapsed));
  }
}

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

test('a weight with one decimal place is in grams', async (t) => {
  const { scale } = await ready(t);
  assert.equal(realSettingsFrame[5], 0x02);
  near(await weightsAfter(scale, realSettingsFrame, realWeightFrame), [175.9]);
});

for (const decimalPlaces of [3, 4]) {
  test(`a weight with ${decimalPlaces} decimal places is in ounces`, async (t) => {
    const { scale } = await ready(t);
    near(
      await weightsAfter(
        scale,
        eventFrame(5, weightBody(1270 * 10 ** (decimalPlaces - 3), decimalPlaces)),
      ),
      [1.27 * GRAMS_PER_OUNCE],
    );
  });
}

test('a weight with no decimal places is in grams (#15)', async (t) => {
  const { scale } = await ready(t);
  near(await weightsAfter(scale, eventFrame(5, weightBody(176, 0))), [176]);
});

test('a weight with five decimal places is in ounces (#15)', async (t) => {
  const { scale } = await ready(t);
  near(await weightsAfter(scale, eventFrame(5, weightBody(127000, 5))), [1.27 * GRAMS_PER_OUNCE]);
});

test('a weight with six decimal places is refused (#15)', async (t) => {
  const { scale } = await ready(t);
  near(await weightsAfter(scale, eventFrame(5, weightBody(1270000, 6))), []);
});

for (const code of [0, 1, 2, 5, 9, 0x85]) {
  test(`status unit code ${code} does not change a weight's unit`, async (t) => {
    const { scale } = await ready(t);
    near(
      await weightsAfter(
        scale,
        statusFrame(code),
        eventFrame(5, gramsBody),
        eventFrame(5, ouncesBody),
      ),
      [175.9, 1.27 * GRAMS_PER_OUNCE],
    );
  });
}

test('switching grams, ounces and back never gives a 1000x weight (#9)', async (t) => {
  const { scale } = await ready(t);
  near(
    await weightsAfter(
      scale,
      statusFrame(0),
      eventFrame(5, weightBody(2956, 1)),
      statusFrame(1),
      eventFrame(5, weightBody(10427, 3)),
      statusFrame(0),
      eventFrame(5, weightBody(2956, 1)),
    ),
    [295.6, 10.427 * GRAMS_PER_OUNCE, 295.6],
  );
});

test('negative gram and ounce weights keep their sign', async (t) => {
  const { scale } = await ready(t);
  near(
    await weightsAfter(
      scale,
      eventFrame(5, weightBody(1759, 1, 0x02)),
      eventFrame(5, weightBody(1270, 3, 0x02)),
    ),
    [-175.9, -1.27 * GRAMS_PER_OUNCE],
  );
});

test('a unit change is logged once per change', async (t) => {
  const { scale, logs } = await ready(t);
  logs.length = 0;
  await weightsAfter(
    scale,
    eventFrame(5, ouncesBody),
    eventFrame(5, ouncesBody),
    eventFrame(5, gramsBody),
  );
  assert.deepEqual(
    logs.filter((line) => line.startsWith('Acaia scale reports weight in')),
    ['Acaia scale reports weight in ounces', 'Acaia scale reports weight in grams'],
  );
});

for (const [label, service] of PROTOCOLS) {
  test(`${label}: weight is published before any status arrives`, async (t) => {
    const { scale } = await ready(t, { services: [service], settingsReply: null });
    near(await weightsAfter(scale, eventFrame(5, gramsBody)), [175.9]);
  });

  test(`${label}: settings are requested once when start-up brings no status`, async (t) => {
    useFakeTime(t);
    const { scale, connecting, driver } = await connected({
      services: [service],
      settingsReply: null,
    });
    await advance(2000);
    await connecting;
    assert.equal(scale.commands(0x06).length, 1);
    await keepAlive(scale, 6100);
    assert.equal(scale.commands(0x06).length, 1);
    driver.disconnect({});
  });

  test(`${label}: settings are not requested when start-up brings a status`, async (t) => {
    useFakeTime(t);
    const { scale, connecting, driver } = await connected({
      services: [service],
      initializationFrame: [...statusFrame(0), ...realWeightFrame],
      settingsReply: null,
    });
    await advance(2000);
    await connecting;
    assert.equal(scale.commands(0x06).length, 0);
    near(await weightsAfter(scale, minimalWeightFrame()), [175.9]);
    driver.disconnect({});
  });
}

test('a connection logs nothing about withheld weight', async (t) => {
  useFakeTime(t);
  const { connecting, driver, logs } = await connected({
    initializationFrame: [...statusFrame(0), ...realWeightFrame],
    settingsReply: null,
  });
  await advance(2000);
  await connecting;
  driver.disconnect({});
  assert.deepEqual(
    logs.filter((line) => line.includes('withheld')),
    [],
  );
});

for (const name of ['PYXIS-TEST', 'CINCO-TEST', 'pyxis test']) {
  for (const [label, service] of PROTOCOLS) {
    test(`${name} on ${label}: decimal places come from the status unit (#10)`, async (t) => {
      const { scale } = await ready(t, {
        name,
        services: [service],
        settingsReply: null,
      });
      near(
        await weightsAfter(
          scale,
          eventFrame(5, sdkExampleBody),
          statusFrame(2),
          eventFrame(5, sdkExampleBody),
          statusFrame(5),
          eventFrame(5, sdkExampleBody),
          statusFrame(1),
          eventFrame(5, sdkExampleBody),
          statusFrame(0),
          eventFrame(5, sdkExampleBody),
          statusFrame(0x85),
          eventFrame(5, weightBody(1234, 1, 0x02)),
        ),
        [
          12.34,
          12.34,
          0.1234 * GRAMS_PER_OUNCE,
          0.1234 * GRAMS_PER_OUNCE,
          12.34,
          -0.1234 * GRAMS_PER_OUNCE,
        ],
      );
    });
  }
}

for (const name of ['LUNAR-TEST', 'ACAIAL-TEST', 'PEARLS-TEST', 'PROCHBT-TEST']) {
  test(`${name}: decimal places come from the weight item`, async (t) => {
    const { scale } = await ready(t, { name });
    near(
      await weightsAfter(scale, statusFrame(5), eventFrame(5, sdkExampleBody)),
      [123.4],
    );
  });
}
