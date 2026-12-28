# Acaia scale plugin for Decaid

A [Decaid](https://github.com/decentespresso/decaid) driver plugin for Acaia scales: Lunar, Pearl,
Pyxis and related models. It uses Decaid's host-owned BLE: Decaid scans and connects, and this
plugin speaks the Acaia protocol and publishes weight, battery and tare.

**Status: 0.2.2.** This release is a port of Decaid's built-in Acaia driver, plus weight-unit
conversion and the driver hardening from decentespresso/decaid#1337: checksum validation, error
readings, stall recovery on both protocols, a fixed-rate heartbeat and 32-bit weights. 0.2.1 takes
each weight's unit from its decimal places, as Acaia's SDK does, so scales that report status unit
0 or 1 (#9) work, and it applies the SDK's Pyxis and Cinco rule (#10). 0.2.2 accepts weights with 0
to 5 decimal places, as the protocol allows (#15), and publishes the battery level as scale session
info, so `GET /api/v1/scale/info` reports it (#17).

0.2.0 passed sections 1 to 6 of `docs/hardware-testing.md` on a Lunar in grams and ounces,
including stop-at-weight shots within 0.33 g of the built-in driver. 0.2.2, with
the name matching below, has had a short check on a Lunar in grams on Decaid 0.9.6-beta.2: it
connected, reported the battery level, and weight and tare looked right with a cup on the scale.
Shots and ounces have not been tested on 0.2.1 or 0.2.2; the Lunar's recorded ounce readings carry
3 decimal places, which the unit rule reads as ounces. The Pearl, Pyxis and other models have not been tested with the
plugin; on those, keep using Decaid's built-in Acaia support.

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

This plugin needs Decaid 0.9.6 or later, including the 0.9.6 betas.

In Decaid, open **Plugins**, then the cog menu, **Install plugin** and **GitHub Release**, and
enter `zshenker/decaid-acaia-plugin`. Approve the `transport.ble` permission. Decaid's update check
then picks up new releases.

For development, load the `acaia-scale.reaplugin` folder with **Install plugin**, then **Folder
snapshot**.

## Scale matching

The plugin claims a scale by its advertised name alone, in any case: a name starting with
`ACAIAL` or `LUNAR` (Lunar), `ACAIAP` or `PEARL` (Pearl and Pearl S), `PROCH` or `INFOS` (Pearl or
Lunar), `PYXIS` or `CINCO`. These are the Acaia SDK's name prefixes (`ScaleModel`) for the models
the plugin can drive.

It does not require an advertised service. The Pearl S advertises none: on macOS and Android its
advertisement has an empty service list, and the Pyxis service only appears after connecting.
Matching on `1820` alone would also claim non-Acaia devices, since `1820` is a generic Bluetooth SIG
service.

Names starting `ACAIAS` (the relay-service Pyxis Black 2025, `ACAIAS-P`, and other scales of the
Umbra family), `UMBRA`, `COSMO` and `ACAIAM-O` (Onyx) are left out, because the plugin cannot drive
the relay service and the Onyx is untested. A bare `ACAIA` prefix would claim them, and a matcher
cannot exclude names. Any scale the plugin does not claim falls back to Decaid's built-in driver.

This matcher uses a list of name rules (decentespresso/decaid#1355), which needs Decaid 0.9.6 or
later. The manifest declares this as `minDecaidVersion` (decentespresso/decaid#1438). Decaid 0.9.5 and
earlier do not know that field, so they reject the name list with
`FormatException: Invalid BLE name predicate` instead of asking for a newer Decaid.

What each model advertises, as seen on hardware (#5, #10):

| Model | Name | Advertised services | Firmware |
| --- | --- | --- | --- |
| Lunar | `ACAIAL…` | `1820` | 2.6.005 |
| Pearl S | `PEARLS…` | none; the Pyxis service appears after connecting | 1.0.046 |

## Protocol

| | Legacy (IPS) | Newer (Pyxis family) |
| --- | --- | --- |
| Service | `1820` | `49535343-fe7d-4ae5-8fa9-9fafd205e455` |
| Notifications | `2a80` | `49535343-1e4d-4bd9-ba61-23c647249616` |
| Commands | `2a80`, write without response | `49535343-8841-43f4-a8d4-ecbe34729bb3`, write with response |

- **Frames:** `EF DD <type> <payload…> <even checksum> <odd checksum>`.
- **Start-up:** ident (`0x0B`) and notification config (`0x0C`), up to ten times, until the first
  valid weight arrives. The connection is ready once a weight has been published. Decaid allows
  5 seconds for that. If no status message arrived during start-up, the plugin sends one settings
  request (`0x06` with 16 zero bytes) for the battery level.
- **Checksums:** every inbound frame must match the even and odd sums over its length byte and
  payload. A mismatched frame is dropped, and parsing resumes at the next header.
- **Heartbeat:** `00 02 00` at a fixed 2-second rate. If the previous heartbeat write is still
  pending, that beat is skipped rather than queued.
- **Stalls (both protocols):** after 3 seconds without a valid frame, the plugin re-sends ident and
  the notification config. If no valid frame arrives within a further 4 seconds, it reports a
  disconnect to Decaid, which then follows its normal reconnect policy.
- **Status (`0x08`):** battery in byte 4 and weight unit in byte 5, each masked with `0x7F`.
  Following the [Acaia SDK](https://github.com/acaia/AcaiaSDK) and its open protocol (sections 6.2,
  6.5 and 6.7), units 1 and 5 mean ounces and every other value means grams. There are no kilograms.
- **Battery** (#17): each weight snapshot carries the latest battery level. The plugin also
  publishes it as scale session info (`publishInfo`), so `GET /api/v1/scale/info` returns
  `batteryLevel` after the first status message. A level is published again only when it changes,
  and values above 100 are ignored. Weights never wait for it. If Decaid rejects the info, for
  example `stale_session` after a disconnect, the plugin logs that once per connection. There is no
  firmware version: the protocol messages the plugin uses don't report one.
- **Weight unit** (#9): the weight item's decimal places give the unit, as in the SDK. Three or more
  mean ounces, fewer mean grams. A weight item with more than 5 decimal places is not valid
  (open protocol section 6.2), so 0–5 are accepted (#15). Every published weight is in grams, and no weight is withheld. Some
  original Pearls (`PROCHBT`) and Lunars report unit 0 in grams; this rule handles them.
- **Pyxis and Cinco** (#10): these models send an incorrect decimal places byte. For scales whose
  advertised name starts with `PYXIS` or `CINCO`, the plugin uses 2 decimal places when the last
  status reported grams (or none has arrived) and 4 when it reported ounces, as the SDK does. Not
  verified on hardware.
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
  level. To see the unit and stall lines, set Decaid's log level to FINEST under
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
