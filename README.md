# Acaia scale plugin for Decaid

A [Decaid](https://github.com/decentespresso/decaid) driver plugin for Acaia scales: Lunar, Pearl,
Pyxis and related models. It uses Decaid's host-owned BLE: Decaid scans and connects, and this
plugin speaks the Acaia protocol and publishes weight, battery and tare.

**Status: 0.2.0, verified on a Lunar.** This release is a port of Decaid's built-in Acaia driver,
plus weight-unit conversion and the unit policy (decentespresso/decaid#1336) and the driver
hardening from decentespresso/decaid#1337: checksum validation, error readings, stall recovery on
both protocols, a fixed-rate heartbeat and 32-bit weights. A Lunar passed sections 1 to 6 of
`docs/hardware-testing.md` in grams and ounces, including stop-at-weight shots within 0.33 g of the
built-in driver. The Pearl, Pyxis and other models have not been tested with the plugin; on those,
keep using Decaid's built-in Acaia support.

Background: decentespresso/decaid#1337 records the maintainer decision to move Acaia driver work
into this plugin, and the requirements for any later bundling. The proposal was discussed on
decentespresso/decaid#1336, the built-in unit conversion.

## How it relates to Decaid's built-in driver

- When this plugin is enabled and matches a scale, Decaid hands the scale to the plugin instead of
  the built-in driver. Unload or disable the plugin to go back.
- The plugin scale has a different device ID from the built-in one. After installing, select the
  scale again as your preferred scale.
- Decaid reconnects a saved plugin scale the same way as a built-in one, when a scan sees it. In a
  background test of decentespresso/decaid#1358 on a Lunar, a reconnect took 2.1 seconds with the
  plugin and 1.9 with the built-in driver.

## Installing

In Decaid, open **Plugins**, then the cog menu, **Install plugin** and **GitHub Release**, and
enter `zshenker/decaid-acaia-plugin`. Approve the `transport.ble` permission. Decaid's update check
then picks up new releases.

For development, load the `acaia-scale.reaplugin` folder with **Install plugin**, then **Folder
snapshot**.

## Scale matching

Decaid lets a plugin declare one BLE matcher, with one name rule. Acaia models advertise several
names (`ACAIA…`, `LUNAR…`, `PEARL…`, `PROCHBT…`, `PYXIS…`, `CINCO…`), so this release matches on
the advertised service instead: the legacy `1820` service or the newer
`49535343-fe7d-4ae5-8fa9-9fafd205e455` service. A scale that does not advertise either service is
left to Decaid's built-in driver.

Which services each model advertises is not yet confirmed on hardware. A request to allow several
name rules per matcher is open in decentespresso/decaid#1355, with an implementation in
decentespresso/decaid#1357.

## Protocol

| | Legacy (IPS) | Newer (Pyxis family) |
| --- | --- | --- |
| Service | `1820` | `49535343-fe7d-4ae5-8fa9-9fafd205e455` |
| Notifications | `2a80` | `49535343-1e4d-4bd9-ba61-23c647249616` |
| Commands | `2a80`, write without response | `49535343-8841-43f4-a8d4-ecbe34729bb3`, write with response |

- **Frames:** `EF DD <type> <payload…> <even checksum> <odd checksum>`.
- **Start-up:** ident (`0x0B`) and notification config (`0x0C`), up to ten times, until the first
  valid weight arrives. The connection is ready once a weight has been published, which needs a
  known unit (see Status). Decaid allows 5 seconds for that, so a scale that does not report its
  unit in time fails to connect.
- **Checksums:** every inbound frame must match the even and odd sums over its length byte and
  payload. A mismatched frame is dropped, and parsing resumes at the next header.
- **Heartbeat:** `00 02 00` at a fixed 2-second rate. If the previous heartbeat write is still
  pending, that beat is skipped rather than queued.
- **Stalls (both protocols):** after 3 seconds without a valid frame, the plugin re-sends ident and
  the notification config. If no valid frame arrives within a further 4 seconds, it reports a
  disconnect to Decaid, which then follows its normal reconnect policy.
- **Status (`0x08`):** battery in byte 4 and weight unit in byte 5, each masked with `0x7F`. Units
  are 1 (kg), 2 (g) and 5 (oz). Every published weight is in grams.
- **Unit policy** (the same as Decaid's built-in driver, decentespresso/decaid#1336): no weight is
  published until a status reports a recognised unit, whatever unit the scale shows. If none has
  arrived by the end of start-up, the plugin sends a settings request (`0x06` with 16 zero bytes)
  and repeats it after every heartbeat until one arrives; a failed write is retried on the next
  beat. An unrecognised code never replaces a recognised unit, and every connection starts with the
  unit unknown. If a connection ends without a unit, the log says why:
  `Acaia weight withheld: unit unknown (no settings reply)` or `(unrecognised unit code N)`.
- **Unit changes during a shot are not supported.** Weight frames carry no unit, so frames in the
  new unit are converted with the old factor until a status reports the change. Set the unit
  before starting a shot.
- **Weights:** event 5, or event 11 wrapping record 5. The magnitude is 32-bit little-endian. Bit 1
  of the flags byte is the sign, and bits 2-7 are the reading type. Types 4 (overweight), 5 (ER303)
  and 6 (underload) publish no weight. They are logged once each time they start, and still count as
  signs of life for the stall check. A frame split across notifications is
  reassembled. When one notification carries several weights, only the latest is published, with
  that notification's sample timestamp.
- **Tare:** `0x04` with 15 zero bytes, sent three times 100 ms apart.
- **Display sleep:** handled by Decaid as a deliberate disconnect (`disconnectToSleep`), so machine
  sleep never triggers an unexpected-disconnect reconnect. Staying connected through sleep in
  `displayOff` mode, as de1app does, is allowed by decentespresso/decaid#1337 once verified on
  hardware. It is not implemented yet: it needs that hardware test and a battery measurement on
  real scales.
- **Timer:** not supported in this release. Decaid's built-in driver ignores timer commands as well.
  Because the plugin does not declare `timerControl`, Decaid logs `Failed to reset scale timer`,
  `Failed to start scale timer` and `Failed to stop scale timer` on every shot. The shot is
  unaffected.
- **Logging:** Decaid records the plugin's `host.log` lines at FINEST, below its default FINE log
  level. To see the unit, withheld-weight and stall lines, set Decaid's log level to FINEST under
  **Advanced**.

## Development

Requirements: Node.js 22 or later. There are no dependencies.

```bash
npm test                                 # protocol and lifecycle tests (node:test)
scripts/test-in-decaid.sh ../decaid      # the same plugin inside Decaid's plugin runtime
scripts/package.sh                       # build dist/acaia-scale.reaplugin-<version>.zip
```

- `test/` drives `plugin.js` through simulated Decaid host, session and GATT objects. The parser
  cases are ported from the built-in driver's tests.
- `scripts/test-in-decaid.sh` needs a Decaid checkout and the Flutter SDK. It copies
  `decaid-runtime/acaia_plugin_runtime_test.dart` into the checkout, runs it with Decaid's
  `PluginManager` and `ScaleController`, and removes it again.
- The runtime is not Node. Decaid runs plugins in `flutter_js`: QuickJS on Android and Linux,
  JavaScriptCore on Apple platforms. Keep to ES2020, and use plain arrays rather than typed arrays.
  `btoa`, `setTimeout` and `clearTimeout` are available. `atob` is not, so the plugin decodes
  base64 itself.

## Releasing

1. Set the same version in `acaia-scale.reaplugin/manifest.json` and `package.json`.
2. Tag `vX.Y.Z` and push the tag. The release workflow checks that the tag matches the manifest,
   runs the tests, and attaches the ZIP to a GitHub release.

## Roadmap

1. **Hardware validation.** The Lunar passed sections 1 to 6 of `docs/hardware-testing.md` in grams
   and ounces (it offers no kilograms), with section 6 in Disconnect mode only. The results are on
   PR #2. Still to do:
   - The Pearl, all sections.
   - Section 7 (back to the built-in driver) on both scales.
   - Record advertisements, services and write types.
   - Three built-in shots per scale, for a fuller stop-at-weight comparison.
2. **Tuning from hardware data:**
   - Heartbeat cadence per model.
   - Stall timings.
   - Whether newer scales should re-identify periodically, as aioacaia and Beanconqueror do.
   - Model matching, including Cinco.
3. **Error readings in Decaid's UI:** plugins have no scale error state yet. Error readings are
   only logged.
4. **Timer control** (`0x0D`) and newer models on the relay service (Umbra, Pyxis Black 2025).

## Provenance and licence

GPL-3.0-or-later; see [LICENSE](LICENSE).

The protocol handling in `plugin.js` is ported from Decaid's built-in `AcaiaScale` driver
(Copyright (C) 2025-2026 Decent Espresso, GPL-3.0-or-later).
- **Protocol references:** de1app (GPL), Beanconqueror (GPL-3), aioacaia (MIT), acaia-lunar-ble
  (MIT) and AcaiaArduinoBLE (MIT).
- **Artisan (AGPL-3):** consulted as documentation only; none of its code is copied.
- **Acaia's official SDKs:** not used.
