# Start a recording

NPG Lite → [Chords-Web](https://chords.upsidedownlabs.tech/), Chrome on a MacBook.

## Once

### Flash the firmware

1. Board on. USB-C into the Mac.
2. Open [NPG Lite Flasher Web](https://upsidedownlabs.github.io/NPG-Lite-Flasher-Web/).
3. **Connect Device** → `cu.usbmodem…` → **Connect**.
4. **Chords BLE** → **Flash Firmware**.
5. Wait for `Firmware flash complete`.
6. Unplug USB. Board off, then on.

Not found? Hold **BOOT**, tap **RESET**, release **BOOT**. Retry.

### Allow Bluetooth

System Settings → Privacy & Security → Bluetooth → **Google Chrome** on.

## Every session

### 1. Mac

- Unplug the charger.
- Bluetooth on.
- Terminal: `caffeinate -d`.

### 2. Electrodes

1. Nuprep on each spot. Wipe with alcohol. Let dry.
2. Gel electrodes on. Snap the wires:

| Wire | Pin | Role | Spot |
|---|---|---|---|
| Green | A0P | Active | Fpz: mid-forehead, 3–4 cm above the bridge of the nose |
| Orange | A0N | Reference | M1: left mastoid, the bony bump behind the left ear |
| White | REF | Ground | M2: right mastoid, the bony bump behind the right ear |

![Top and left-side views of the head: green, the active electrode, on Fpz mid-forehead; orange, the reference, on the left mastoid (M1); white, the ground, on the right mastoid (M2)](electrodes.svg)

The same three spots every session. New stickers? Add a line to the [sticker log](stickers.md).

- **Active**: the electrode over the spot being measured.
- **Reference**: the electrode the active one is measured against. Channel 1 records active minus reference: Fpz minus M1.
- **Ground**: holds the amplifier at the body's level. It is not part of the signal.

The board labels the ground pin `REF`. In EEG terms the reference is the electrode on `A0N`.

### 3. Connect

1. USB out. Board on. LED red.
2. Open [chords.upsidedownlabs.tech](https://chords.upsidedownlabs.tech/) → **Visualize Now**.
3. **BLE** → **NPG-Lite-3CH:XX:XX** → **Pair**. LED blue.

### 4. Set up

1. Gear → turn off **CH2** and **CH3**.
2. **Filter** → top row → **brain** and **50Hz**. Both green.

Filters are saved into the file. Keep them the same every session.

### 5. Check (30 s)

- Blink: a dip on CH1.
- Eyes closed: maybe a ~10 Hz ripple.
- Flat or drifting: press the electrodes, check the snaps.

### 6. Record

1. Sit in posture. Click the **red circle**.
2. Run the [session](session-timeline.md).
3. Click it again to stop.

### 7. Save

1. **Files** (archive icon) → **Download**. Before you disconnect.
2. **Disconnect**. Board off.
3. Ctrl-C in Terminal. Charger back in.
4. Move the file to `data/raw/` and name it by its date and kind: `2026-12-16-meditation.csv`, or `2026-12-17-silent.csv` for a silent day, the same sitting with the app muted and no meditation. The Journey page compares the two.

## The file

- Columns: `Counter`, `Channel1`, `Channel2`, `Channel3`. Only `Channel1` is wired; the other two read close to zero. 500 rows per second, about 415,000 per session.
- Each value is the 12-bit ADC reading scaled by 2 / 4096. Multiply by 2048 to get ADC counts back.
- No µV. Converting needs the amplifier gain and the ADC full-scale voltage, and Upside Down Labs publishes neither, nor the schematic (checked December 2026: docs, PDF manual, firmware).
- So work in relative numbers: shares of power, ratios, frequencies. The unknown gain cancels in them. A threshold in counts, like `BAD_PTP = 400`, holds only for this board, firmware and filter settings.
- To get µV later: ask Upside Down Labs for the gain, or record a sine of known µV through a voltage divider and read off counts per µV.
- The filters from step 4 are applied before saving: a 45 Hz low-pass with the DC offset removed, and a 50 Hz notch.
- `scripts/journey.py` applies the notch and low-pass again, so a session where hum got through can still be read. Keep the filters on anyway: on 11 December, hum made up two-thirds of the signal.
- `Counter` goes up by 1 and wraps at 255. A jump means dropped samples.

## Fixes

| Problem | Fix |
|---|---|
| No NPG in the popup | Board on? Chrome allowed Bluetooth? Power-cycle the board. |
| No popup | `chrome://flags` → **Experimental Web Platform features** on. Relaunch. |
| Drops mid-recording | Move the Mac closer. Reconnect. Record again. |
| 50 Hz hum | Charger and USB out? Electrodes pressed firm? |
| Red battery `!` stays | Click it. **Old Firmware Detected** → flash again. |

Sources: [Chords-Web docs](https://docs.upsidedownlabs.tech/software/chords/chords-web/index.html), [Chords-Web code](https://github.com/upsidedownlabs/Chords-Web), [NPG Lite](https://docs.upsidedownlabs.tech/hardware/bioamp/neuro-play-ground-lite/index.html), [firmware](https://github.com/upsidedownlabs/chords-arduino-firmware), [skin prep](https://docs.upsidedownlabs.tech/guides/usage-guides/skin-preparation/index.html).
