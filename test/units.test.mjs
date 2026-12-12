import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  eventFrame,
  frame,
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
  IPS_SERVICE,
  PYXIS_SERVICE,
  ready,
  useFakeTime,
} from './harness.mjs';

const PROTOCOLS = [
  ['IPS', IPS_SERVICE],
  ['Pyxis', PYXIS_SERVICE],
];

async function keepAlive(scale, ms) {
  for (let elapsed = 0; elapsed < ms; elapsed += 1000) {
    await scale.emit(minimalWeightFrame());
    await advance(Math.min(1000, ms - elapsed));
  }
}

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

for (const [label, service] of PROTOCOLS) {
  test(`${label}: weight is withheld until a recognised unit arrives`, async (t) => {
    const { scale } = await ready(t, {
      services: [service],
      settingsReply: null,
    });
    assert.deepEqual(
      await weightsAfter(scale, eventFrame(5, ouncesWeightBody)),
      [],
    );
    near(
      await weightsAfter(scale, statusFrame(5), eventFrame(5, ouncesWeightBody)),
      [36.00389437],
    );
  });

  test(`${label}: an unknown initial unit still requests settings and withholds weight`, async (t) => {
    useFakeTime(t);
    const { scale, connecting, driver } = await connected({
      services: [service],
      initializationFrame: [...statusFrame(9), ...realWeightFrame],
      settingsReply: null,
    });
    await advance(2000);
    await connecting;
    assert.equal(scale.commands(0x06).length, 1);
    assert.deepEqual(await weightsAfter(scale, minimalWeightFrame()), []);
    driver.disconnect({});
  });

  test(`${label}: settings are requested on every heartbeat until a recognised unit`, async (t) => {
    const { scale } = await ready(t, {
      services: [service],
      settingsReply: null,
    });
    await keepAlive(scale, 4100);
    assert.equal(scale.commands(0x06).length, 2);

    await scale.emit(statusFrame(9));
    await keepAlive(scale, 2000);
    assert.equal(scale.commands(0x06).length, 3);

    await scale.emit(statusFrame(2));
    await keepAlive(scale, 6000);
    assert.equal(scale.commands(0x06).length, 3);
  });
}

test('a failed settings request is retried on the next heartbeat', async (t) => {
  useFakeTime(t);
  const { scale, connecting, driver } = await connected({ settingsReply: null });
  scale.writeBehavior = async (bytes) => {
    if (bytes[2] === 0x06) throw new Error('write failed');
  };
  await advance(2000);
  await connecting;
  assert.equal(scale.commands(0x06).length, 1);

  scale.writeBehavior = null;
  scale.settingsReply = statusFrame(5);
  await keepAlive(scale, 2100);
  assert.equal(scale.commands(0x06).length, 2);
  near(await weightsAfter(scale, eventFrame(5, ouncesWeightBody)), [36.00389437]);
  driver.disconnect({});
});

test('a malformed status leaves the unit unknown', async (t) => {
  const { scale } = await ready(t, { settingsReply: frame(0x08, [0x5d]) });
  assert.deepEqual(await weightsAfter(scale, minimalWeightFrame()), []);
  near(
    await weightsAfter(scale, statusFrame(2), minimalWeightFrame()),
    [175.9],
  );
});

for (const [label, initializationFrame, cause] of [
  ['no reply', realWeightFrame, 'no settings reply'],
  [
    'an unrecognised code',
    [...statusFrame(9), ...realWeightFrame],
    'unrecognised unit code 9',
  ],
]) {
  test(`a connection that ends without a unit after ${label} logs why`, async (t) => {
    useFakeTime(t);
    const { connecting, driver, logs } = await connected({
      initializationFrame,
      settingsReply: null,
    });
    await advance(2000);
    await connecting;
    driver.disconnect({});
    assert.deepEqual(
      logs.filter((line) => line.startsWith('Acaia weight withheld')),
      [`Acaia weight withheld: unit unknown (${cause})`],
    );
  });
}

test('a connection with a known unit logs nothing about withheld weight', async (t) => {
  useFakeTime(t);
  const { connecting, driver, logs } = await connected();
  await advance(2000);
  await connecting;
  driver.disconnect({});
  assert.deepEqual(
    logs.filter((line) => line.startsWith('Acaia weight withheld')),
    [],
  );
});

test('negative ounce and kilogram weights keep their sign', async (t) => {
  const { scale } = await ready(t);
  near(
    await weightsAfter(
      scale,
      statusFrame(5),
      eventFrame(5, [...ouncesWeightBody.slice(0, 5), 0x02]),
      statusFrame(1),
      eventFrame(5, [...kilogramsWeightBody.slice(0, 5), 0x02]),
    ),
    [-36.00389437, -36],
  );
});

test('a reconnect withholds weight until the unit is reported', async (t) => {
  useFakeTime(t);
  const first = await connected();
  await advance(2000);
  await first.connecting;
  await first.scale.emit(statusFrame(5));
  await flush();
  first.driver.disconnect({});

  const replacement = new FakeScale({ settingsReply: null });
  const reconnecting = first.driver.connect(replacement.session);
  await advance(2000);
  await reconnecting;
  assert.equal(replacement.commands(0x06).length, 1);
  assert.deepEqual(
    await weightsAfter(replacement, eventFrame(5, ouncesWeightBody)),
    [],
  );
  near(
    await weightsAfter(
      replacement,
      statusFrame(5),
      eventFrame(5, ouncesWeightBody),
    ),
    [36.00389437],
  );
  first.driver.disconnect({});
});
