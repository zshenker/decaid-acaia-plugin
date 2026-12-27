import { readFileSync } from 'node:fs';
import { mock } from 'node:test';

import { realSettingsFrame, realWeightFrame } from './frames.mjs';

export const IPS_SERVICE = '00001820-0000-1000-8000-00805f9b34fb';
export const IPS_CHARACTERISTIC = '00002a80-0000-1000-8000-00805f9b34fb';
export const PYXIS_SERVICE = '49535343-fe7d-4ae5-8fa9-9fafd205e455';
export const PYXIS_STATUS = '49535343-1e4d-4bd9-ba61-23c647249616';
export const PYXIS_COMMAND = '49535343-8841-43f4-a8d4-ecbe34729bb3';

const pluginDir = new URL('../acaia-scale.reaplugin/', import.meta.url);
const source = readFileSync(new URL('plugin.js', pluginDir), 'utf8');

export const manifest = JSON.parse(
  readFileSync(new URL('manifest.json', pluginDir), 'utf8'),
);

const toBase64 = (bytes) => Buffer.from(bytes).toString('base64');
const fromBase64 = (data) => [...Buffer.from(data, 'base64')];

export const flush = () => new Promise((resolve) => setImmediate(resolve));

export async function advance(ms, step = 10) {
  for (let elapsed = 0; elapsed < ms; elapsed += step) {
    mock.timers.tick(Math.min(step, ms - elapsed));
    await flush();
  }
  await flush();
}

export function useFakeTime(t) {
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
}

export function trackUnhandled(t) {
  const unhandled = [];
  const listener = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', listener);
  t.after(() => process.off('unhandledRejection', listener));
  return unhandled;
}

export function loadPlugin() {
  const logs = [];
  let binding;
  let boundDriverId;
  const host = {
    log(message) {
      logs.push(message);
    },
    devices: {
      bindDriver(driverId, implementation) {
        boundDriverId = driverId;
        binding = implementation;
        return Promise.resolve();
      },
    },
  };
  const createPlugin = new Function(
    'host',
    `${source}\nreturn createPlugin(host);`,
  );
  const plugin = createPlugin(host);
  plugin.onLoad({});
  return { plugin, binding, boundDriverId, logs };
}

export class FakeScale {
  constructor({
    services = [IPS_SERVICE],
    initializationFrame = realWeightFrame,
    respondToConfig = true,
    subscribeError = null,
    settingsReply = realSettingsFrame,
    supportsInfo = true,
  } = {}) {
    this.settingsReply = settingsReply;
    this.supportsInfo = supportsInfo;
    this.infos = [];
    this.infoBehavior = null;
    this.subscribeError = subscribeError;
    this.services = services;
    this.initializationFrame = initializationFrame;
    this.respondToConfig = respondToConfig;
    this.writes = [];
    this.published = [];
    this.subscriptions = [];
    this.reportedDisconnects = 0;
    this.writeBehavior = null;
    this.initFrameSent = false;
    this.sampleCount = 0;
    this.disconnectListener = null;
    this.session = this.#session();
  }

  #session() {
    const scale = this;
    const write = (acknowledged) => async (service, characteristic, data) => {
      const bytes = fromBase64(data);
      scale.writes.push({ service, characteristic, bytes, acknowledged });
      if (
        scale.respondToConfig &&
        !scale.initFrameSent &&
        bytes[2] === 0x0c
      ) {
        scale.initFrameSent = true;
        queueMicrotask(() => scale.emit(scale.initializationFrame));
      }
      const reply = scale.settingsReply;
      if (reply && bytes[2] === 0x06) queueMicrotask(() => scale.emit(reply));
      await scale.writeBehavior?.(bytes);
    };
    const session = {
      gatt: {
        async discoverServices() {
          return scale.services;
        },
        async subscribe(service, characteristic, callback) {
          if (scale.subscribeError) throw scale.subscribeError;
          scale.subscriptions.push({ service, characteristic });
          scale.notify = callback;
          return { async unsubscribe() {} };
        },
        writeWithResponse: write(true),
        writeWithoutResponse: write(false),
        onDisconnect(callback) {
          scale.disconnectListener = callback;
        },
      },
      async publish(snapshot, sample) {
        scale.published.push({ ...snapshot, sample });
      },
      async reportDisconnected() {
        scale.reportedDisconnects++;
      },
    };
    if (scale.supportsInfo) {
      session.publishInfo = async (info) => {
        scale.infos.push(info);
        await scale.infoBehavior?.(info);
      };
    }
    return session;
  }

  emit(bytes) {
    const sample = { id: ++this.sampleCount };
    this.lastSample = sample;
    return this.notify?.(toBase64(bytes), sample);
  }

  linkLost() {
    this.disconnectListener?.();
  }

  get weights() {
    return this.published.map((snapshot) => snapshot.weight);
  }

  commands(messageType) {
    return this.writes.filter((write) => write.bytes[2] === messageType);
  }
}

export async function connected(options = {}) {
  const { binding, logs } = loadPlugin();
  const scale = new FakeScale(options);
  const driver = binding.create({
    id: 'AA:BB:CC:DD:EE:FF',
    name: options.name ?? 'LUNAR-TEST',
    advertisement: {},
  });
  const connecting = driver.connect(scale.session);
  return { driver, scale, connecting, logs };
}

export async function ready(t, options = {}) {
  useFakeTime(t);
  const session = await connected(options);
  let settled = false;
  session.connecting.then(
    () => (settled = true),
    () => (settled = true),
  );
  for (let elapsed = 0; !settled && elapsed < 10000; elapsed += 50) {
    await advance(50);
  }
  await session.connecting;
  session.scale.published.length = 0;
  session.scale.writes.length = 0;
  t.after(() => session.driver.disconnect({}));
  return session;
}
