# Hardware test plan: Lunar and Pearl

This plan checks the plugin on real scales before the next release (`v0.2.0`, with the unit policy
from decentespresso/decaid#1336). The node tests and the
Decaid runtime check prove the protocol logic against recorded frames; they cannot show what
each scale advertises, whether checksums hold on your firmware, whether idle scales keep
streaming, or how stop-at-weight behaves through the JavaScript runtime. This plan covers those.

Run every section on each scale. Record results in the table at the end.

## What you need

- The Decaid tablet, on Decaid 0.9.6 or later (the plugin's list of name rules needs 0.9.6).
- The Mac on the same Wi-Fi as the tablet, and the tablet's IP address (Decaid serves on port
  8080). This lets Claude record weights and logs while you test.
- Both scales charged, with their firmware versions noted from the Acaia app.
- Something with a stable weight between 50 and 300 g, such as an empty cup.
- Optional: nRF Connect on a phone, to see what each scale advertises if matching fails.
- To watch Streamline while Decaid is in the background, a browser with Chrome 89 or later. The
  Teclast tablet that ships with the DE1 has Chrome 78, which loads Streamline as a blank page, so
  use a phone or the Mac at `http://<tablet-ip>:3000` instead.

Before starting:

- Set Decaid's log level to **FINEST** under **Advanced**. Decaid records the plugin's `host.log`
  lines at FINEST, so at the default FINE level none of the plugin lines this plan asks for
  (`reports weight in`, the stall lines) appear.
- Note each scale's **Sleep** setting in its power-on menu. A Lunar set to 5 minutes switches
  itself off during section 4's 10-minute idle test.

## 0. Install the plugin

Decaid's **GitHub Branch** install expects the plugin at the root of the repository (one
wrapper folder deep at most). This repository keeps it in `acaia-scale.reaplugin/`, so a branch
install of `main` fails with "Plugin package has no manifest.json".

Pick one:

- **Test branch (recommended).** Claude publishes a `hardware-test` branch holding only
  `manifest.json` and `plugin.js` at its root. In Decaid: **Plugins**, cog menu, **Install
  plugin**, **GitHub Branch**, repository `zshenker/decaid-acaia-plugin`, branch
  `hardware-test`. Approve `transport.ble`. When Claude pushes a fix, use **Check for updates**
  on the Plugins page; no reinstall.
- **ZIP.** Run `scripts/package.sh`, copy the ZIP to the tablet (`adb push <zip>
  /sdcard/Download/`), then **Install plugin**, **ZIP file**. Repeat for every fix.

Then, with the plugin loaded:

1. Forget the scale in Decaid's device settings, if the built-in driver had it saved.
2. Wake the scale and scan. Select it as the preferred scale.

## 1. Matching

Pass: Decaid's device list shows the scale as a plugin device (its ID differs from the
built-in one), and the log shows the plugin's connection lines.

If the built-in driver still takes it, the scale's name does not start with `ACAIAL`, `ACAIAP`,
`LUNAR`, `PEARL`, `PROCH`, `PYXIS`, `CINCO` or `INFOS`. Open nRF Connect, scan, and note the
advertised name and service UUIDs. That is a finding for #5, not a failure to work around. Record
the advertised services either way; the README keeps a table of them per model.

## 2. Weight, tare and battery (grams)

1. Scale set to grams. Place the cup; note the scale display and Decaid's reading.
2. Tare from Decaid, not with the scale's button. Pass: both read 0.0 within a second. Decaid
   also tares at the start of every shot ("Scale tare confirmed" in the log), so section 5
   covers this if no tare control is to hand.
3. Remove the cup. Pass: Decaid shows the negative weight, matching the display.
4. Pass: Decaid shows a battery level that roughly matches the scale, and
   `GET /api/v1/scale/info` returns the same `batteryLevel`.

## 3. Units (#1336, #9)

The plugin takes the unit from each weight's decimal places, and Decaid allows 5 seconds from the
start of a connection for the first weight.

1. **Start-up, per unit (g, oz):** with the scale off, set the unit, turn it on and let Decaid
   connect. Pass: it connects first time and the log has `Acaia scale reports weight in <unit>`.
   Note the time from the plugin's connection lines to the first weight.
2. **Accuracy:** with the cup on, Decaid's grams equal the display converted to grams, within the
   display's resolution.
3. **Negative weight:** tare with the cup on, remove it. Pass: the sign is right in oz.
4. **Unit change while idle (record only):** connected in grams, switch to ounces. Record whether
   a new `reports weight in` line appears and how long after the press. Changing units during a
   shot is unsupported, so this is information for the README, not pass or fail. On the Lunar and
   Pearl the unit is only set in the power-on menu, during which the scale is not connected, so
   this step does not apply to them.

A Pearl keeps advertising while it is in its settings menu but does not answer initialisation
there, so Decaid's connect attempts fail, with growing backoff, until the menu is closed. That is
expected. A Lunar stops advertising in its menu.

## 4. Idle streaming and stall recovery

1. Set the scale's Sleep setting longer than 10 minutes, or off, then leave the scale connected
   and untouched for 10 minutes. If it sleeps anyway, record when, and check the readings up to
   that point.
2. Pass: no "sent no valid frame for 3 seconds" line in the log. If there are such lines, note
   whether weights resumed afterwards; this is the "does an idle legacy scale keep streaming"
   question.
3. Switch the scale off. Pass: Decaid shows it disconnected within about 8 seconds. When Android
   reports the link loss, as it did for a Lunar, the disconnect is immediate and there is no
   "stayed silent after re-identifying" line.
4. Switch it back on. Pass: it reconnects through the plugin, through the background watch or a
   scan.

## 5. Shots and stop-at-weight

Use one profile with a stop-at-weight target, the same dose and grind each time.

1. Three shots with the plugin. Note the target weight, the final yield Decaid locks ("Final
   yield … locked" in the log), the display reading as soon as the drips stop, and whether Decaid
   stopped the shot itself. Do not wait a minute to read the display: hot water loses weight as it
   cools (1.2 g in 25 seconds on one Lunar shot), so a later reading comes out low.
2. Unload the plugin, select the scale again under the built-in driver, and pull three more.
3. Pass: the plugin stops every shot, and its overshoot past the target is within about 0.5 g of
   the built-in driver's average. A larger gap points at JavaScript latency.

## 6. Machine sleep

1. Scale power mode **Disconnect** (Decaid settings). Let the machine sleep. Pass: the scale
   disconnects without a reconnect attempt, and reconnects through the plugin once the machine
   wakes.
2. Scale power mode **Display Off**. The plugin currently declares `disconnectToSleep`, so the
   expected result is the same as step 1. Record what happens; staying connected in this mode
   is a separate variant, tested after everything above passes.

## 7. Back to the built-in driver

Unload the plugin. Pass: the scale connects through the built-in driver again after you select
it.

## Results

| Section | Lunar | Pearl | Notes |
|---|---|---|---|
| Firmware, model year | not recorded | not run | |
| 1 Matching | pass | not run | |
| 2 Weight, tare, battery | pass | not run | Tare from Decaid tested at shot start |
| 3 Units: start-up g/oz/kg, accuracy, negative | pass g, oz | not run | No kg on the Lunar; 2.0–2.1 s to connect |
| 3 Units: idle change (record only) | not applicable | not applicable | Unit is set only in the power-on menu |
| 4 Idle, stall, recovery | pass | not run | Scale slept after 6 minutes (Sleep 5) |
| 5 Shots (overshoot plugin / built-in) | 34.67 g mean / 35.0 g | not run | One built-in grams shot only |
| 6 Sleep: Disconnect / Display Off | pass / not run | not run | |
| 7 Built-in again | not run | not run | |

Lunar results are from the session on PR #2 (plugin 1d43b94, Decaid `main` ca9c3782 with
decentespresso/decaid#1358, Teclast tablet, Android 12). The plugin log lines were not visible in
that session because the log level was left at FINE.

## How Claude helps

Claude only reads from the tablet unless you say otherwise: it does not tare, connect or
change settings through the API without your go-ahead, and never talks to the machine.

- **Before:** build the ZIP (or publish the `hardware-test` branch). `scripts/capture.mjs` records
  `ws/v1/scale/snapshot` and `ws/v1/logs` from the tablet to `captures/<label>.jsonl` with
  arrival times; it sends nothing to Decaid.
- **During:** tell Claude the tablet's IP and the section you are starting ("section 5, plugin,
  shot 2"). It runs the capture and stops it when you say.
- **After each section:** Claude reads the capture and `GET /api/v1/logs`, and reports sample
  rate, gaps, unit consistency, the time from target weight to the stop, and any plugin
  warnings. It fills in the results table.
- **When something fails:** Claude reproduces it as a node test from the captured log, fixes the
  plugin, pushes to `hardware-test`, and you **Check for updates** and rerun that section.
- **At the end:** Claude drafts the results comment for decentespresso/decaid#1336, prepares the
  Display Off variant if you want it, and tags the release when you say so.
