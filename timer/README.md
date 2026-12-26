# Timer

> Speaks each cue of a session, so I can keep my eyes closed.

<img src="screenshot.png" alt="The timer in light mode on a meditation day, 5:16 left in the meditation block" width="460">

One HTML page, nothing to install. It runs the 13:46 session from the [session timeline](../docs/session-timeline.md): five blocks of 1 – 2 – 7:46 – 2 – 1 minutes. At each cue it rings a soft bell and speaks: "Session started. Keep your eyes open", "Close your eyes", "Start the meditation", "End of meditation. Keep your eyes closed", "Open your eyes" and, at the end, "Stop the recording".

## Use

1. Open `index.html` in a browser and press **Test sound** to check the volume.
2. Press **Toss**: a fair coin picks a silent day or a meditation day. The result stays on screen and is not saved. To toss again, reload the page.
3. Start the EEG recording ([setup](../docs/start-recording.md)), then press **Start**. The first cue plays right away: if you do not hear it, turn the volume up before closing your eyes.
4. Follow the cues. Keep the window visible: browsers slow timers in hidden tabs. The page keeps the screen awake where the browser allows it.
5. When it says so, stop the recording and press **Download log**.

## Log

A tab-separated file, `timer-YYYYMMDD-HHMMSS.tsv`, with one row per event:

| Column | What it holds |
|---|---|
| `onset_s` | Seconds since **Start** |
| `clock` | Wall-clock time, 24-hour |
| `event` | `start`, `close eyes`, `start meditation`, `end meditation`, `open eyes`, `stop recording`; also `stopped early`, `page hidden` and `page visible` |

## Theme

The switcher at the top right picks **System**, **Light** or **Dark**. System follows the computer's setting. A Light or Dark choice is remembered in that browser.

## Test mode

Add `?speed=N` to the URL to run N times faster: `index.html?speed=60` runs a whole session in about 14 seconds.
