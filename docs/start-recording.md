# Start a recording

NPG Lite → [Chords-Web](https://chords.upsidedownlabs.tech/), in Chrome on a MacBook.

## Once

### 1. Flash the BLE firmware

1. Switch the NPG Lite on. Plug it into the Mac with a USB-C cable.
2. In Chrome, open [NPG Lite Flasher Web](https://upsidedownlabs.github.io/NPG-Lite-Flasher-Web/).
3. Click **Connect Device**. Pick the board's port (`cu.usbmodem…`) and click **Connect**.
4. Under the Chords firmwares, select **Chords BLE**.
5. Click **Flash Firmware**. Wait for `Firmware flash complete` in the log.
6. Unplug the USB cable. Switch the board off and on.

Board not found? Hold **BOOT**, tap **RESET**, release **BOOT**, then click **Connect Device** again.

### 2. Give Chrome Bluetooth access

System Settings → Privacy & Security → Bluetooth → turn on **Google Chrome**.

## Every session

### 1. Prepare the Mac

- Unplug the MacBook's charger. It adds mains noise.
- Turn Bluetooth on.
- Keep the screen awake: in Terminal, run `caffeinate -d` and leave it running. Chords-Web does not keep the screen awake over Bluetooth.

### 2. Place the electrodes

1. Rub a little Nuprep gel on each site in small circles. Wipe with an alcohol swab. Let it dry.
2. Stick on the gel electrodes. Snap on the cables:

| Wire | Pin | Goes on |
|---|---|---|
| Green | A0P (Channel 1 +) | Forehead |
| Orange | A0N (Channel 1 −) | Left earlobe |
| White | REF | Right earlobe |

Use the same spots every session.

### 3. Switch on the board

- USB cable unplugged.
- Flip the on/off switch. The LED lights red.

### 4. Connect

1. In Chrome, open [chords.upsidedownlabs.tech](https://chords.upsidedownlabs.tech/). Click **Visualize Now**.
2. In the bottom bar, click **BLE** (Bluetooth icon).
3. In Chrome's popup, select **NPG-Lite-3CH:XX:XX**. Click **Pair**.
4. The traces start to move. The board's LED turns blue.

### 5. Set channels and filters

Only CH1 is wired. CH2 and CH3 are flat.

1. **Settings** (gear icon): click **CH2** and **CH3** to turn them off. **Channels Count** reads 1.
2. **Filter**: in the **CH1** row, click the **brain** icon and **50Hz**. Both turn green.
   - Brain: 45 Hz low-pass. Keeps the EEG bands, cuts muscle noise above.
   - 50Hz: notch. Cuts mains hum. Use **60Hz** in the US.

Filters are written into the CSV, and a 1 Hz high-pass is always on. Use the same filters every session. They cannot be changed while recording.

### 6. Check the signal (30 s)

- Blink: a sharp dip on CH1, one per blink.
- Clench the jaw: bursts of fast noise.
- Close the eyes for 10 s: a ~10 Hz ripple may appear (alpha).
- Flat or drifting trace: press the electrodes down and check the snaps.

### 7. Record

1. Sit in the posture.
2. Click **Record** (red circle). The elapsed time and the end time (**∞**) appear bottom left. Leave the end time at ∞.
3. Run the session: [Session timeline](session-timeline.md).
4. Click **Stop** (the same button).

### 8. Save and finish

1. Click **Files** (archive icon). Click **Download** next to `ChordsWeb-YYYYMMDD-HHMMSS.csv`. The button only shows while the board is connected.
2. Click **Disconnect**. Switch the board off.
3. Stop `caffeinate` with Ctrl-C. Plug the charger back in.

## The file

- Columns: `Counter`, `Channel1`. The channels on in **Settings** when you download are the ones written.
- 500 samples per second. A 13:46 session is about 413,000 rows.
- `Counter` goes up by 1 per row and wraps from 255 to 0. A jump means dropped samples.
- Values are filtered ADC counts (12-bit), not microvolts.
- Recordings also stay in Chrome until deleted in **Files**.

## If something goes wrong

| Problem | Fix |
|---|---|
| No `NPG` device in the popup | Board on? BLE firmware flashed? Chrome allowed in Privacy & Security → Bluetooth? Board not connected to another tab? Power-cycle the board. |
| No popup at all | In `chrome://flags`, enable **Experimental Web Platform features**. Relaunch Chrome. |
| Disconnects mid-recording | Chords-Web stops the recording after 1 s without data. What came before is kept. Move the Mac closer, reconnect, record again. |
| Strong 50 Hz hum | Charger and USB unplugged? Electrodes pressed firmly? |
| Red battery icon with `!` (far right) | Normal for the first ~10 s. If it stays, click it. **Old Firmware Detected** means flash **Chords BLE** again. |

## Sources

- [Chords-Web docs](https://docs.upsidedownlabs.tech/software/chords/chords-web/index.html) and [source](https://github.com/upsidedownlabs/Chords-Web): buttons, filters, CSV format.
- [NPG Lite docs](https://docs.upsidedownlabs.tech/hardware/bioamp/neuro-play-ground-lite/index.html) and [Explorer Pack](https://docs.upsidedownlabs.tech/kits/npg-lite-kits/npg-lite-explorer/index.html): pins, electrode layout.
- [Chords BLE firmware](https://github.com/upsidedownlabs/chords-arduino-firmware): device name, LED colours, 500 Hz.
- [Skin preparation](https://docs.upsidedownlabs.tech/guides/usage-guides/skin-preparation/index.html) and [EEG recording quality](https://docs.upsidedownlabs.tech/guides/troubleshoot/recording_quality_eeg/index.html).
