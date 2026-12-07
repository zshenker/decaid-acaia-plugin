export const weightBody = [0xdf, 0x06, 0x00, 0x00, 0x01, 0x00];
export const secondWeightBody = [0xa4, 0x01, 0x00, 0x00, 0x01, 0x00];

export const realWeightFrame = [
  0xef, 0xdd, 0x0c, 0x0c, 0x05, 0xdf, 0x06, 0x00, 0x00, 0x01, 0x00, 0x07, 0x00,
  0x00, 0x02, 0xf3, 0x0d,
];

export const realSettingsFrame = [
  0xef, 0xdd, 0x08, 0x09, 0x5d, 0x02, 0x02, 0x01, 0x00, 0x01, 0x01, 0x00, 0x0d,
  0x60,
];

export function checksums(bytes) {
  let even = 0;
  let odd = 0;
  bytes.forEach((byte, index) => {
    if (index % 2 === 0) even = (even + byte) & 0xff;
    else odd = (odd + byte) & 0xff;
  });
  return [even, odd];
}

export function frame(command, payload) {
  const body = [payload.length + 1, ...payload];
  return [0xef, 0xdd, command, ...body, ...checksums(body)];
}

export function command(messageType, payload) {
  return [0xef, 0xdd, messageType, ...payload, ...checksums(payload)];
}

export const eventFrame = (eventType, payload) =>
  frame(0x0c, [eventType, ...payload]);

export const minimalWeightFrame = () => eventFrame(5, weightBody);
export const heartbeatWeightFrame = () =>
  eventFrame(11, [0, 0, 5, ...weightBody]);
export const heartbeatTimerFrame = () =>
  eventFrame(11, [0, 0, 7, 0x01, 0x1e, 0x05]);
export const heartbeatButtonFrame = () => eventFrame(11, [0, 0, 8, 0]);
export const settingsFrame = (battery) => frame(0x08, [battery, 0]);
export const statusFrame = (unit) => frame(0x08, [0x5d, unit, 0x02]);

export const identCommand = command(
  0x0b,
  [
    0x30, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x30, 0x31, 0x32,
    0x33, 0x34,
  ],
);
export const configCommand = command(0x0c, [9, 0, 1, 1, 2, 2, 5, 3, 4]);
export const heartbeatCommand = command(0x00, [0x02, 0x00]);
export const settingsRequestCommand = command(0x06, new Array(16).fill(0));
export const tareCommand = command(0x04, new Array(15).fill(0));
