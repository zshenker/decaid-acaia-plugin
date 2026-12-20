// SPDX-License-Identifier: GPL-3.0-or-later
// Acaia scale driver for Decaid.
// Protocol handling is ported from Decaid's native AcaiaScale driver,
// Copyright (C) 2025-2026 Decent Espresso, GPL-3.0-or-later.

function createPlugin(host) {
  const IPS_SERVICE = "00001820-0000-1000-8000-00805f9b34fb";
  const IPS_CHARACTERISTIC = "00002a80-0000-1000-8000-00805f9b34fb";
  const PYXIS_SERVICE = "49535343-fe7d-4ae5-8fa9-9fafd205e455";
  const PYXIS_STATUS = "49535343-1e4d-4bd9-ba61-23c647249616";
  const PYXIS_COMMAND = "49535343-8841-43f4-a8d4-ecbe34729bb3";

  const PROTOCOLS = {
    pyxis: {
      service: PYXIS_SERVICE,
      notify: PYXIS_STATUS,
      command: PYXIS_COMMAND,
      acknowledged: true,
      settleMs: 500
    },
    ips: {
      service: IPS_SERVICE,
      notify: IPS_CHARACTERISTIC,
      command: IPS_CHARACTERISTIC,
      acknowledged: false,
      settleMs: 100
    }
  };

  const HEADER_1 = 0xef;
  const HEADER_2 = 0xdd;
  const METADATA_LENGTH = 5;
  const CHECKSUM_LENGTH = 2;
  const WEIGHT_BODY_LENGTH = 6;
  const MAX_PAYLOAD_LENGTH = 64;
  const RECORD_BODY_LENGTHS = {5: 6, 6: 1, 7: 3, 8: 1, 11: 2};
  const STATUS_UNIT_OFFSET = 5;

  const MESSAGE_HEARTBEAT = 0x00;
  const MESSAGE_TARE = 0x04;
  const MESSAGE_SETTINGS_REQUEST = 0x06;
  const MESSAGE_STATUS = 0x08;
  const MESSAGE_IDENT = 0x0b;
  const MESSAGE_EVENT = 0x0c;
  const EVENT_WEIGHT = 5;
  const EVENT_HEARTBEAT = 11;

  const IDENT_PAYLOAD = [
    0x30, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37,
    0x38, 0x39, 0x30, 0x31, 0x32, 0x33, 0x34
  ];
  const CONFIG_PAYLOAD = [0x09, 0x00, 0x01, 0x01, 0x02, 0x02, 0x05, 0x03, 0x04];
  const HEARTBEAT_PAYLOAD = [0x02, 0x00];
  const SETTINGS_REQUEST_PAYLOAD = zeros(16);
  const TARE_PAYLOAD = zeros(15);

  const MAX_INIT_ATTEMPTS = 10;
  const IDENT_SETTLE_MS = 200;
  const CONFIG_SETTLE_MS = 500;
  const HEARTBEAT_INTERVAL_MS = 2000;
  const STALL_MS = 3000;
  const REVIVE_GRACE_MS = 4000;
  const TARE_REPEATS = 3;
  const TARE_GAP_MS = 100;

  const GRAMS_PER_OUNCE = 28.349523125;
  const OUNCES_MIN_DECIMAL_PLACES = 3;
  const MAX_DECIMAL_PLACES = 5;
  const STATUS_OUNCE_UNITS = [1, 5];
  const STATUS_GRAMS_DECIMAL_PLACES = 2;
  const STATUS_OUNCES_DECIMAL_PLACES = 4;
  const STATUS_DECIMAL_MODEL_PREFIXES = ["PYXIS", "CINCO"];

  const ERROR_READINGS = {4: "overweight", 5: "ER303", 6: "underload"};

  const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

  const ACCEPTED = "accepted";
  const IGNORED = "ignored";
  const MALFORMED = "malformed";

  function zeros(length) {
    const bytes = [];
    for (let i = 0; i < length; i++) bytes.push(0);
    return bytes;
  }

  function encode(messageType, payload) {
    let even = 0;
    let odd = 0;
    for (let i = 0; i < payload.length; i++) {
      if (i % 2 === 0) even = (even + payload[i]) & 0xff;
      else odd = (odd + payload[i]) & 0xff;
    }
    return [HEADER_1, HEADER_2, messageType].concat(payload, [even, odd]);
  }

  function toBase64(bytes) {
    return btoa(String.fromCharCode.apply(null, bytes));
  }

  function fromBase64(data) {
    if (typeof data !== "string") return null;
    const bytes = [];
    let buffer = 0;
    let bits = 0;
    for (let i = 0; i < data.length; i++) {
      const character = data[i];
      if (character === "=") break;
      const value = BASE64.indexOf(character);
      if (value < 0) return null;
      buffer = ((buffer << 6) | value) & 0xffffff;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        bytes.push((buffer >> bits) & 0xff);
      }
    }
    return bytes;
  }

  function findHeader(data, start) {
    for (let i = start; i + 1 < data.length; i++) {
      if (data[i] === HEADER_1 && data[i + 1] === HEADER_2) return i;
    }
    return -1;
  }

  function hasKnownLengthError(messageType, declaredLength, eventType) {
    if (messageType === MESSAGE_STATUS) return declaredLength < 3;
    if (messageType !== MESSAGE_EVENT) return false;
    const minimumLength = eventType === EVENT_WEIGHT
      ? 2 + WEIGHT_BODY_LENGTH
      : eventType === EVENT_HEARTBEAT ? 5 : 2;
    return declaredLength < minimumLength;
  }

  function weightBodyOffset(frame, eventType) {
    if (eventType === EVENT_WEIGHT) return METADATA_LENGTH;
    if (eventType === EVENT_HEARTBEAT &&
        frame.length > METADATA_LENGTH + 2 &&
        frame[METADATA_LENGTH + 2] === EVENT_WEIGHT) {
      return METADATA_LENGTH + 3;
    }
    return -1;
  }

  function hasValidWeightBody(payload, offset) {
    if (offset + WEIGHT_BODY_LENGTH > payload.length) return false;
    return payload[offset + 4] <= MAX_DECIMAL_PLACES;
  }

  function hasCompleteRecordChain(payload, offset) {
    while (offset < payload.length) {
      const bodyLength = RECORD_BODY_LENGTHS[payload[offset]];
      if (bodyLength === undefined || offset + 1 + bodyLength > payload.length) {
        return false;
      }
      offset += 1 + bodyLength;
    }
    return true;
  }

  function hasValidChecksum(frame) {
    const end = frame.length - CHECKSUM_LENGTH;
    let even = 0;
    let odd = 0;
    for (let i = 3; i < end; i++) {
      if ((i - 3) % 2 === 0) even = (even + frame[i]) & 0xff;
      else odd = (odd + frame[i]) & 0xff;
    }
    return frame[end] === even && frame[end + 1] === odd;
  }

  function decodeWeight(body) {
    return {
      value: body[3] * 0x1000000 + ((body[2] << 16) | (body[1] << 8) | body[0]),
      decimalPlaces: body[4],
      negative: (body[5] & 0x02) !== 0,
      readingType: (body[5] >> 2) & 0x3f
    };
  }

  function createParser(handlers) {
    let buffer = [];
    let partialFramePending = false;

    function resyncPartialWeightFrame(messageType, eventType) {
      if (messageType !== MESSAGE_EVENT) return false;
      const weightOffset = weightBodyOffset(buffer, eventType);
      if (weightOffset < 0 || hasValidWeightBody(buffer, weightOffset)) {
        return false;
      }
      const bodyEnd = weightOffset + WEIGHT_BODY_LENGTH;
      if (buffer.length < bodyEnd) return false;
      const nextHeader = findHeader(buffer, 2);
      if (nextHeader < 0 || nextHeader >= bodyEnd) return false;
      buffer = buffer.slice(nextHeader);
      return true;
    }

    function partialWeightHeader(frame, messageType, eventType, boundary) {
      if (messageType !== MESSAGE_EVENT || boundary === null) return null;
      const weightOffset = weightBodyOffset(frame, eventType);
      if (weightOffset < 0) return null;
      const bodyEnd = weightOffset + WEIGHT_BODY_LENGTH;
      if (boundary === bodyEnd - 1) {
        return frame[boundary] === HEADER_1 &&
            boundary + 1 < frame.length &&
            frame[boundary + 1] === HEADER_2
          ? boundary
          : null;
      }
      if (boundary < bodyEnd) return null;
      for (const headerIndex of [boundary, boundary - 1]) {
        if (headerIndex >= 2 &&
            headerIndex + 1 < frame.length &&
            frame[headerIndex] === HEADER_1 &&
            frame[headerIndex + 1] === HEADER_2) {
          return headerIndex;
        }
      }
      return null;
    }

    function resyncMalformedFrame(frame) {
      const nextHeader = findHeader(frame, 2);
      if (nextHeader >= 0) buffer = frame.slice(nextHeader).concat(buffer);
    }

    function processEvent(frame) {
      const eventType = frame[4];
      const payload = frame.slice(METADATA_LENGTH, frame.length - CHECKSUM_LENGTH);
      if (eventType === EVENT_WEIGHT) {
        if (!hasValidWeightBody(payload, 0)) return MALFORMED;
        handlers.onReading(decodeWeight(payload.slice(0, WEIGHT_BODY_LENGTH)));
        return ACCEPTED;
      }
      if (eventType !== EVENT_HEARTBEAT) return IGNORED;
      if (payload.length < 3) return MALFORMED;
      const innerTag = payload[2];
      const innerBodyLength = RECORD_BODY_LENGTHS[innerTag];
      if (innerBodyLength === undefined) return MALFORMED;
      if (payload.length < 3 + innerBodyLength) return MALFORMED;
      if (innerTag === EVENT_WEIGHT) {
        if (!hasValidWeightBody(payload, 3)) return MALFORMED;
        handlers.onReading(decodeWeight(payload.slice(3, 3 + WEIGHT_BODY_LENGTH)));
        return ACCEPTED;
      }
      return hasCompleteRecordChain(payload, 3 + innerBodyLength) ? ACCEPTED : MALFORMED;
    }

    function processFrame(frame) {
      if (!hasValidChecksum(frame)) return MALFORMED;
      const messageType = frame[2];
      if (messageType === MESSAGE_STATUS) {
        handlers.onStatus(frame[4] & 0x7f, frame[STATUS_UNIT_OFFSET] & 0x7f);
        return ACCEPTED;
      }
      if (messageType !== MESSAGE_EVENT) return IGNORED;
      return processEvent(frame);
    }

    function feed(data) {
      const continuationBoundary = partialFramePending ? buffer.length : null;
      buffer = buffer.concat(data);
      while (true) {
        const headerIndex = findHeader(buffer, 0);
        if (headerIndex < 0) {
          buffer = buffer.length > 0 && buffer[buffer.length - 1] === HEADER_1
            ? [HEADER_1]
            : [];
          return;
        }
        if (headerIndex > 0) buffer = buffer.slice(headerIndex);
        if (buffer.length < METADATA_LENGTH) return;

        const messageType = buffer[2];
        const declaredLength = buffer[3];
        const eventType = buffer[4];
        if (declaredLength > MAX_PAYLOAD_LENGTH ||
            hasKnownLengthError(messageType, declaredLength, eventType)) {
          buffer = buffer.slice(2);
          continue;
        }

        const frameLength = METADATA_LENGTH + declaredLength;
        if (buffer.length < frameLength) {
          if (resyncPartialWeightFrame(messageType, eventType)) {
            partialFramePending = false;
            continue;
          }
          partialFramePending = true;
          return;
        }
        const frame = buffer.slice(0, frameLength);
        const embeddedHeader = partialFramePending
          ? partialWeightHeader(buffer, messageType, eventType, continuationBoundary)
          : null;
        buffer = buffer.slice(frameLength);
        partialFramePending = false;
        if (embeddedHeader !== null) {
          buffer = frame.slice(embeddedHeader).concat(buffer);
          continue;
        }
        const result = processFrame(frame);
        if (result === MALFORMED) resyncMalformedFrame(frame);
        else if (result === ACCEPTED) handlers.onAccepted();
      }
    }

    return {feed};
  }

  function readsDecimalPlacesFromStatus(name) {
    const upper = String(name || "").toUpperCase();
    return STATUS_DECIMAL_MODEL_PREFIXES.some((prefix) => upper.indexOf(prefix) === 0);
  }

  function createSession(session, decimalPlacesFromStatus) {
    const state = {
      session,
      decimalPlacesFromStatus,
      protocol: null,
      stopped: false,
      ready: false,
      hasWeight: false,
      statusReceived: false,
      battery: null,
      publishedBattery: null,
      infoRejectionLogged: false,
      statusInOunces: false,
      unit: null,
      latestWeight: null,
      heartbeatTimer: null,
      heartbeatInFlight: false,
      stallTimer: null,
      disconnectTimer: null,
      errorReading: null,
      sleeps: [],
      parser: null
    };
    state.parser = createParser({
      onReading(reading) {
        const error = ERROR_READINGS[reading.readingType];
        if (error) {
          state.latestWeight = null;
          if (state.errorReading !== error) {
            state.errorReading = error;
            host.log("Acaia scale reports an " + error + " reading; no weight published");
          }
          return;
        }
        state.errorReading = null;
        state.hasWeight = true;
        state.latestWeight = toGrams(state, reading);
      },
      onStatus(battery, unitCode) {
        state.statusReceived = true;
        if (battery <= 100) state.battery = battery;
        state.statusInOunces = STATUS_OUNCE_UNITS.indexOf(unitCode) >= 0;
      },
      onAccepted() {
        if (state.ready) armStallWatchdog(state);
      }
    });
    return state;
  }

  function decimalPlacesOf(state, reading) {
    if (!state.decimalPlacesFromStatus) return reading.decimalPlaces;
    return state.statusInOunces ? STATUS_OUNCES_DECIMAL_PLACES : STATUS_GRAMS_DECIMAL_PLACES;
  }

  function toGrams(state, reading) {
    const decimalPlaces = decimalPlacesOf(state, reading);
    const inOunces = decimalPlaces >= OUNCES_MIN_DECIMAL_PLACES;
    noteUnit(state, inOunces ? "ounces" : "grams");
    const magnitude = reading.value / Math.pow(10, decimalPlaces);
    const weight = reading.negative ? -magnitude : magnitude;
    return inOunces ? weight * GRAMS_PER_OUNCE : weight;
  }

  function noteUnit(state, unit) {
    if (unit === state.unit) return;
    state.unit = unit;
    host.log("Acaia scale reports weight in " + unit);
  }

  function stopSession(state) {
    if (!state || state.stopped) return;
    state.stopped = true;
    clearTimeout(state.heartbeatTimer);
    clearTimeout(state.stallTimer);
    clearTimeout(state.disconnectTimer);
    const sleeps = state.sleeps;
    state.sleeps = [];
    for (const pending of sleeps) {
      clearTimeout(pending.timer);
      pending.resolve();
    }
  }

  function ensureActive(state) {
    if (state.stopped) throw new Error("Acaia session ended");
  }

  async function sleep(state, ms) {
    ensureActive(state);
    await new Promise((resolve) => {
      const pending = {resolve, timer: null};
      pending.timer = setTimeout(() => {
        state.sleeps = state.sleeps.filter((entry) => entry !== pending);
        resolve();
      }, ms);
      state.sleeps.push(pending);
    });
    ensureActive(state);
  }

  async function write(state, messageType, payload) {
    ensureActive(state);
    const protocol = state.protocol;
    const data = toBase64(encode(messageType, payload));
    const gatt = state.session.gatt;
    if (protocol.acknowledged) {
      await gatt.writeWithResponse(protocol.service, protocol.command, data);
    } else {
      await gatt.writeWithoutResponse(protocol.service, protocol.command, data);
    }
  }

  async function onNotification(state, data, sample) {
    if (state.stopped) return;
    const bytes = fromBase64(data);
    if (bytes === null) return;
    state.latestWeight = null;
    state.parser.feed(bytes);
    if (!state.stopped) publishBatteryInfo(state);
    const weight = state.latestWeight;
    if (weight === null || state.stopped) return;
    await state.session.publish({weight, battery: state.battery}, sample);
  }

  function publishBatteryInfo(state) {
    const battery = state.battery;
    if (battery === null || battery === state.publishedBattery) return;
    if (typeof state.session.publishInfo !== "function") return;
    state.publishedBattery = battery;
    try {
      Promise.resolve(state.session.publishInfo({batteryLevel: battery}))
        .catch((error) => noteInfoRejection(state, error));
    } catch (error) {
      noteInfoRejection(state, error);
    }
  }

  function noteInfoRejection(state, error) {
    if (state.infoRejectionLogged) return;
    state.infoRejectionLogged = true;
    const reason = (error && (error.code || error.message)) || String(error);
    host.log("Acaia scale battery info was not accepted (" + reason + ")");
  }

  function scheduleHeartbeat(state) {
    state.heartbeatTimer = setTimeout(() => {
      if (state.stopped) return;
      scheduleHeartbeat(state);
      if (state.heartbeatInFlight) return;
      state.heartbeatInFlight = true;
      write(state, MESSAGE_HEARTBEAT, HEARTBEAT_PAYLOAD)
        .catch(() => {})
        .then(() => {
          state.heartbeatInFlight = false;
        });
    }, HEARTBEAT_INTERVAL_MS);
  }

  async function identify(state) {
    await write(state, MESSAGE_IDENT, IDENT_PAYLOAD);
    await sleep(state, IDENT_SETTLE_MS);
    await write(state, MESSAGE_EVENT, CONFIG_PAYLOAD);
  }

  function armStallWatchdog(state) {
    clearTimeout(state.stallTimer);
    clearTimeout(state.disconnectTimer);
    state.disconnectTimer = null;
    state.stallTimer = setTimeout(() => onStall(state), STALL_MS);
  }

  function onStall(state) {
    if (state.stopped) return;
    host.log("Acaia scale sent no valid frame for 3 seconds; re-identifying");
    state.disconnectTimer = setTimeout(() => onDead(state), REVIVE_GRACE_MS);
    identify(state).catch(() => {});
  }

  function onDead(state) {
    if (state.stopped) return;
    host.log("Acaia scale stayed silent after re-identifying; reporting disconnect");
    stopSession(state);
    state.session.reportDisconnected().catch(() => {});
  }

  async function initialize(state) {
    const protocol = state.protocol;
    await state.session.gatt.subscribe(protocol.service, protocol.notify,
      (data, sample) => onNotification(state, data, sample));
    await sleep(state, protocol.settleMs);
    for (let attempt = 0; attempt < MAX_INIT_ATTEMPTS && !state.hasWeight; attempt++) {
      await identify(state);
      await sleep(state, CONFIG_SETTLE_MS);
    }
    if (!state.hasWeight) throw new Error("Acaia scale produced no valid weight");
    if (!state.statusReceived) await requestSettings(state);
    ensureActive(state);
  }

  function requestSettings(state) {
    return write(state, MESSAGE_SETTINGS_REQUEST, SETTINGS_REQUEST_PAYLOAD)
      .catch(() => {});
  }

  function selectProtocol(services) {
    if (services.indexOf(PYXIS_SERVICE) >= 0) return PROTOCOLS.pyxis;
    if (services.indexOf(IPS_SERVICE) >= 0) return PROTOCOLS.ips;
    return null;
  }

  return {
    id: "acaia-scale.reaplugin",
    onLoad() {
      return host.devices.bindDriver("acaia", {
        create(device) {
          const decimalPlacesFromStatus = readsDecimalPlacesFromStatus(device && device.name);
          let active = null;
          return {
            async connect(session) {
              stopSession(active);
              const state = createSession(session, decimalPlacesFromStatus);
              active = state;
              try {
                const services = await session.gatt.discoverServices();
                ensureActive(state);
                state.protocol = selectProtocol(services);
                if (state.protocol === null) {
                  throw new Error("No supported Acaia service found");
                }
                session.gatt.onDisconnect(() => stopSession(state));
                await initialize(state);
                state.ready = true;
                scheduleHeartbeat(state);
                armStallWatchdog(state);
              } catch (error) {
                stopSession(state);
                throw error;
              }
            },
            disconnect() {
              stopSession(active);
            },
            async tare() {
              const state = active;
              if (!state || state.stopped || !state.ready) {
                throw new Error("Acaia scale is not connected");
              }
              for (let attempt = 0; attempt < TARE_REPEATS; attempt++) {
                await write(state, MESSAGE_TARE, TARE_PAYLOAD);
                if (attempt < TARE_REPEATS - 1) await sleep(state, TARE_GAP_MS);
              }
            }
          };
        }
      });
    }
  };
}
