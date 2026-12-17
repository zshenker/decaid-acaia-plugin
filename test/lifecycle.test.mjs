import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  configCommand,
  heartbeatTimerFrame,
  heartbeatWeightFrame,
  identCommand,
  minimalWeightFrame,
  realSettingsFrame,
  realWeightFrame,
  settingsRequestCommand,
} from './frames.mjs';
import {
  advance,
  connected,
  IPS_CHARACTERISTIC,
  IPS_SERVICE,
  loadPlugin,
  PYXIS_COMMAND,
  PYXIS_SERVICE,
  PYXIS_STATUS,
  trackUnhandled,
  useFakeTime,
} from './harness.mjs';

test('binds one scale driver on load', () => {
  const { boundDriverId, binding } = loadPlugin();
  assert.equal(boundDriverId, 'acaia');
  assert.equal(typeof binding.create, 'function');
});

test('the IPS protocol subscribes and writes 2a80 without acknowledgement', async (t) => {
  useFakeTime(t);
  const { scale, connecting, driver } = await connected();
  await advance(2000);
  await connecting;

  assert.deepEqual(scale.subscriptions, [
    { service: IPS_SERVICE, characteristic: IPS_CHARACTERISTIC },
  ]);
  assert.ok(scale.writes.length > 0);
  for (const write of scale.writes) {
    assert.equal(write.service, IPS_SERVICE);
    assert.equal(write.characteristic, IPS_CHARACTERISTIC);
    assert.equal(write.acknowledged, false);
  }
  driver.disconnect({});
});

test('the Pyxis protocol subscribes to status and writes commands with acknowledgement', async (t) => {
  useFakeTime(t);
  const { scale, connecting, driver } = await connected({
    services: [PYXIS_SERVICE],
  });
  await advance(2000);
  await connecting;

  assert.deepEqual(scale.subscriptions, [
    { service: PYXIS_SERVICE, characteristic: PYXIS_STATUS },
  ]);
  for (const write of scale.writes) {
    assert.equal(write.service, PYXIS_SERVICE);
    assert.equal(write.characteristic, PYXIS_COMMAND);
    assert.equal(write.acknowledged, true);
  }
  driver.disconnect({});
});

test('the Pyxis protocol wins when both services are present', async (t) => {
  useFakeTime(t);
  const { scale, connecting, driver } = await connected({
    services: [IPS_SERVICE, PYXIS_SERVICE],
  });
  await advance(2000);
  await connecting;
  assert.equal(scale.subscriptions[0].service, PYXIS_SERVICE);
  driver.disconnect({});
});

test('unsupported services reject the connection', async (t) => {
  useFakeTime(t);
  const { scale, connecting } = await connected({
    services: ['0000fff0-0000-1000-8000-00805f9b34fb'],
  });
  await assert.rejects(connecting, /No supported Acaia service/);
  assert.equal(scale.writes.length, 0);
});

test('initialization sends ident then the reference notification config', async (t) => {
  useFakeTime(t);
  const { scale, connecting, driver } = await connected();
  await advance(2000);
  await connecting;

  assert.deepEqual(scale.writes[0].bytes, identCommand);
  assert.deepEqual(scale.writes[1].bytes, configCommand);
  driver.disconnect({});
});

test('the first valid weight establishes readiness and is published', async (t) => {
  useFakeTime(t);
  const { scale, connecting, driver } = await connected({
    initializationFrame: [...realSettingsFrame, ...realWeightFrame],
  });
  await advance(2000);
  await connecting;

  assert.deepEqual(scale.weights, [175.9]);
  driver.disconnect({});
});

test('a first weight before any status completes initialization and is published', async (t) => {
  useFakeTime(t);
  const { scale, connecting, driver } = await connected();
  await advance(2000);
  await connecting;

  assert.deepEqual(scale.weights, [175.9]);
  driver.disconnect({});
});

for (const [label, initializationFrame] of [
  ['direct weight', minimalWeightFrame()],
  ['heartbeat-wrapped weight', heartbeatWeightFrame()],
  ['real multi-record weight', realWeightFrame],
]) {
  test(`${label} completes initialization`, async (t) => {
    useFakeTime(t);
    const { scale, connecting, driver } = await connected({
      initializationFrame: [...realSettingsFrame, ...initializationFrame],
    });
    await advance(2000);
    await connecting;
    assert.deepEqual(scale.weights, [175.9]);
    driver.disconnect({});
  });
}

test('a mute scale is retried ten times and then rejected', async (t) => {
  useFakeTime(t);
  const { scale, connecting } = await connected({ respondToConfig: false });
  const outcome = connecting.then(
    () => null,
    (error) => error,
  );
  await advance(8000);

  const error = await outcome;
  assert.match(String(error), /no valid weight/);
  assert.equal(scale.writes.length, 20);
  assert.equal(scale.published.length, 0);
});

test('a heartbeat timer record does not establish readiness', async (t) => {
  useFakeTime(t);
  const { scale, connecting } = await connected({
    initializationFrame: heartbeatTimerFrame(),
  });
  const outcome = connecting.then(
    () => null,
    (error) => error,
  );
  await advance(9000);

  assert.match(String(await outcome), /no valid weight/);
  assert.equal(scale.published.length, 0);
});

test('a link loss during initialization rejects without further writes', async (t) => {
  useFakeTime(t);
  const unhandled = trackUnhandled(t);
  const { scale, connecting } = await connected({ respondToConfig: false });
  const outcome = connecting.then(
    () => null,
    (error) => error,
  );
  await advance(150);
  const writesBeforeLoss = scale.writes.length;
  scale.linkLost();
  await advance(8000);

  assert.ok(await outcome);
  assert.equal(scale.writes.length, writesBeforeLoss);
  assert.equal(unhandled.length, 0);
});

test('a failed subscription rejects and leaves no unhandled rejection', async (t) => {
  useFakeTime(t);
  const unhandled = trackUnhandled(t);
  const failure = new Error('subscribe failed');
  const { scale, connecting } = await connected({ subscribeError: failure });
  const outcome = connecting.then(
    () => null,
    (error) => error,
  );
  await advance(100);
  scale.linkLost();
  await advance(100);

  assert.equal(await outcome, failure);
  assert.equal(unhandled.length, 0);
});

test('settings are requested once when no status arrived during initialization', async (t) => {
  useFakeTime(t);
  const { scale, connecting, driver } = await connected();
  await advance(2000);
  await connecting;

  assert.equal(scale.commands(0x06).length, 1);
  assert.deepEqual(scale.commands(0x06)[0].bytes, settingsRequestCommand);
  driver.disconnect({});
});

test('no settings request when status arrives during initialization', async (t) => {
  useFakeTime(t);
  const { scale, connecting, driver } = await connected({
    initializationFrame: [...realSettingsFrame, ...realWeightFrame],
  });
  await advance(2000);
  await connecting;

  assert.equal(scale.commands(0x06).length, 0);
  driver.disconnect({});
});

test('a failed settings request does not fail the connection', async (t) => {
  useFakeTime(t);
  const { scale, connecting, driver } = await connected();
  scale.writeBehavior = async (bytes) => {
    if (bytes[2] === 0x06) throw new Error('write failed');
  };
  await advance(2000);
  await connecting;
  assert.equal(scale.commands(0x06).length, 1);
  assert.deepEqual(scale.weights, [175.9]);
  driver.disconnect({});
});
