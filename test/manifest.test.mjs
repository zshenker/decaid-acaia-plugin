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

test('the manifest requires the Decaid version that added name lists', () => {
  assert.equal(manifest.minDecaidVersion, '0.9.6');
});

test('the matcher claims the Acaia name prefixes the plugin can drive', () => {
  assert.deepEqual(manifest.drivers[0].ble.match, {
    name: [
      { prefix: 'ACAIAL' },
      { prefix: 'ACAIAP' },
      { prefix: 'LUNAR' },
      { prefix: 'PEARL' },
      { prefix: 'PROCH' },
      { prefix: 'PYXIS' },
      { prefix: 'CINCO' },
      { prefix: 'INFOS' },
    ],
  });
});

test('no name prefix claims a relay-service or untested model', () => {
  const prefixes = manifest.drivers[0].ble.match.name.map((rule) => rule.prefix);
  for (const name of ['ACAIAS-P1234', 'ACAIAS1234', 'UMBRA1234', 'COSMO1234', 'ACAIAM-O1234']) {
    assert.ok(!prefixes.some((prefix) => name.startsWith(prefix)), name);
  }
});

test('the manifest version matches package.json', () => {
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.version, packageJson.version);
});
