import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { manifest } from './harness.mjs';

const packageJson = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
);

test('the manifest declares one BLE scale driver', () => {
  assert.equal(manifest.id, 'acaia-scale.reaplugin');
  assert.equal(manifest.apiVersion, 1);
  assert.deepEqual(manifest.permissions.sort(), ['log', 'transport.ble']);
  assert.equal(manifest.drivers.length, 1);
  const [driver] = manifest.drivers;
  assert.equal(driver.id, 'acaia');
  assert.equal(driver.type, 'scale');
  assert.deepEqual(driver.capabilities.sort(), [
    'battery',
    'disconnectToSleep',
    'tare',
  ]);
});

test('the matcher requires an Acaia name prefix and an Acaia service', () => {
  assert.deepEqual(manifest.drivers[0].ble.match, {
    name: [
      { prefix: 'ACAIA' },
      { prefix: 'LUNAR' },
      { prefix: 'PEARL' },
      { prefix: 'PROCH' },
      { prefix: 'PYXIS' },
      { prefix: 'CINCO' },
      { prefix: 'INFOS' },
    ],
    serviceUuids: ['1820', '49535343-fe7d-4ae5-8fa9-9fafd205e455'],
  });
});

test('the manifest version matches package.json', () => {
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.version, packageJson.version);
});
