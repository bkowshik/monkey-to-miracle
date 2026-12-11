"""Summarise every recording into the numbers and curves the Journey page draws.

    python scripts/journey.py

Each session is one recording, a CSV in data/raw/ named by its date. The raw
data stays out of git; this script reads it and writes a small summary,
_data/journey.json, which Jekyll inlines into the Journey page. Run it after
adding a recording and commit _data/journey.json.

Each recording is summarised once and cached in data/processed/journey-cache/
(local, like the raw data), so a daily run only reads the new recording. The
cache is redone when the recording or this script changes; --rebuild redoes all.
About 2.5 KB of summary per session: 100 sessions make a page of about 250 KB.

The summary is public, so it holds only coarse, relative numbers: shares of
power, frequencies, ratios, times and counts. Nothing in it is in the
recording's own units (ADC counts), and no curve is finer than 15 s or 0.5 Hz.
check_public() refuses to write a field outside that list.

Per session it keeps:

- alpha share over time: 8-12 Hz power as a share of 1-40 Hz power, the
  median of each 15 s, to the nearest percent;
- the eye edges found from that alpha, and the blocks cut from them;
- three checks that the recording can be trusted:
  1. alpha reacts to the eyes: eyes-closed over eyes-open alpha power, before
     and after the meditation;
  2. the eyes-closed baseline repeats: alpha centre frequency, alpha share and
     the spectrum of the eyes-closed rest before the meditation, in 0.5 Hz
     bins, to the nearest 0.1% of power;
  3. the blocks match the timer: time from eyes closing to the final eyes
     opening against the timer's 706 s, and blinks per minute in each block.

The edge and block rules follow notebooks/02_compare_sessions.ipynb.
"""

import argparse
import hashlib
import json
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import signal

FS = 500.0
COUNTS_PER_UNIT = 2048  # recording scale: value = counts * 2 / 2**12
WIN_S = 4  # spectrogram window (s); 0.25 Hz resolution
STEP_S = 1  # spectrogram step (s)
CURVE_BIN_S = 15  # the published alpha curve is one median per this many seconds
ALPHA_EYES_CLOSED = 0.20  # alpha share above this = eyes closed
BAD_PTP = 400  # a window swinging more than this (ADC counts) is a blink or movement
MARGIN_S = 5  # seconds trimmed after an edge, to skip the transition

# The timer's cues, in seconds from its start (docs/session-timeline.md).
CUES = [
    (0, "Record"),
    (60, "Close your eyes"),
    (180, "Start the meditation"),
    (646, "End of meditation"),
    (766, "Open your eyes"),
]
CLOSE_CUE_S, OPEN_CUE_S = 60, 766
INSTRUCTIONS_S = 46
AUDIO_S = INSTRUCTIONS_S + 7 * 60
TIMER_END_CUE_S = 646

THRESHOLDS = {
    "reactivity_min": 2.0,  # eyes-closed alpha at least this many times eyes-open
    "centre_band_hz": 0.5,  # alpha centre within this of the median of all sessions
    "timing_s": 5,  # eyes closed for 706 s, give or take this
    "blink_ratio_min": 3.0,  # eyes-open blink rate at least this many times eyes-closed
}

SPECTRUM_BIN_HZ = 0.5
SPECTRUM_HZ = [1 + SPECTRUM_BIN_HZ * (i + 0.5) for i in range(int(29 / SPECTRUM_BIN_HZ))]  # bin centres, 1-30 Hz
MAX_SERIES = 80  # no published list of numbers may be longer than this

BLOCK_ORDER = ["open/pre", "closed/pre", "instructions", "meditation", "closed/post", "open/post"]
BANDS = {"delta": (1, 4), "theta": (4, 8), "alpha": (8, 12), "beta": (12, 30)}


def first_run(t, cond, start, stop, min_len):
    """Start of the first stretch of min_len windows in [start, stop) where cond holds."""
    run = 0
    for i, (ti, c) in enumerate(zip(t, cond)):
        if not (start <= ti < stop):
            run = 0
            continue
        run = run + 1 if c else 0
        if run >= min_len:
            return float(t[i - min_len + 1])
    return None


def r(x, nd=3):
    """Round for JSON; NaN and None become null."""
    if x is None or not np.isfinite(x):
        return None
    return round(float(x), nd) if nd else int(round(float(x)))


def blink_times(x):
    """Times (s) of large slow deflections: blinks, on a forehead electrode."""
    b, a = signal.butter(2, [0.5, 6], btype="band", fs=FS)
    y = signal.filtfilt(b, a, x)
    mad = 1.4826 * np.median(np.abs(y - np.median(y)))
    peaks, _ = signal.find_peaks(np.abs(y), height=5 * mad, distance=int(0.3 * FS))
    return peaks / FS


def summarise(path: Path) -> dict:
    df = pd.read_csv(path)
    x = df["Channel1"].to_numpy() * COUNTS_PER_UNIT
    duration = len(x) / FS
    steps = np.diff(df["Counter"].to_numpy()) % 256
    samples_lost = int((steps - 1).sum())

    nper = int(WIN_S * FS)
    f, t, S = signal.spectrogram(x, fs=FS, nperseg=nper, noverlap=nper - int(STEP_S * FS), window="hann")
    t = t - WIN_S / 2  # label each window by its start
    starts = (t * FS).astype(int)
    bad = np.array([np.ptp(x[s:s + nper]) for s in starts]) > BAD_PTP

    def power(lo, hi):
        return S[(f >= lo) & (f < hi)].sum(0)

    alpha = power(8, 12) / power(1, 40)
    alpha_smooth = pd.Series(alpha).rolling(5, center=True, min_periods=1).median().to_numpy()

    # Eye edges, from alpha.
    hi = alpha_smooth > ALPHA_EYES_CLOSED
    e = {"close": first_run(t, hi, 20, 150, 10)}
    e["play_open"] = first_run(t, ~hi, e["close"] + 60, 300, 5) if e["close"] is not None else None
    e["reclose"] = first_run(t, hi, e["play_open"], 330, 10) if e["play_open"] is not None else None
    e["final_open"] = first_run(t, ~hi, OPEN_CUE_S - 20, t[-1], 5)
    found = all(v is not None for v in e.values())

    blocks = {}
    if found:
        post_start = max(e["reclose"] + AUDIO_S, TIMER_END_CUE_S) + MARGIN_S
        blocks = {
            "open/pre": (2, e["close"]),
            "closed/pre": (e["close"] + MARGIN_S, e["play_open"]),
            "instructions": (e["reclose"], e["reclose"] + INSTRUCTIONS_S),
            "meditation": (e["reclose"] + INSTRUCTIONS_S, e["play_open"] + AUDIO_S),
            "closed/post": (post_start, e["final_open"]),
            "open/post": (e["final_open"] + MARGIN_S, duration - WIN_S),
        }

    # Per-block numbers. Band shares and frequencies come from clean windows only.
    blinks = blink_times(x)
    spectrum = None
    alpha_power = {}
    block_rows = []
    for name in BLOCK_ORDER:
        if name not in blocks:
            continue
        a, z = blocks[name]
        m = (t >= a) & (t + WIN_S <= z)
        good = m & ~bad
        row = {
            "name": name,
            "start": r(a, 0),
            "end": r(z, 0),
            "rejected": r(1 - good.sum() / max(m.sum(), 1), 2),
            "blinks_per_min": r(((blinks >= a) & (blinks < z)).sum() / ((z - a) / 60), 1),
        }
        # Absolute alpha power is in ADC counts: used here for the check 1 ratio, never published.
        # Median over all windows, blinks included: the eyes-open blocks have too few clean ones.
        alpha_power[name] = float(np.median(power(8, 12)[m])) if m.any() else None
        if good.sum() >= 5:
            p = S[:, good].mean(axis=1)
            total = p[(f >= 1) & (f < 40)].sum()
            for band, (lo, hi_) in BANDS.items():
                row[band] = r(p[(f >= lo) & (f < hi_)].sum() / total, 3)
            am = (f >= 7) & (f <= 13)
            row["alpha_centre_hz"] = r((f[am] * p[am]).sum() / p[am].sum(), 2)
            row["alpha_peak_hz"] = r(f[am][np.argmax(p[am])], 2)
            if name == "closed/pre":
                share = p / total
                spectrum = [
                    r(share[(f >= c - SPECTRUM_BIN_HZ / 2) & (f < c + SPECTRUM_BIN_HZ / 2)].sum() * 100, 1)
                    for c in SPECTRUM_HZ
                ]
        block_rows.append(row)
    by_name = {b["name"]: b for b in block_rows}

    # Check 1: alpha reacts to the eyes.
    def ratio(closed, opened):
        c, o = alpha_power.get(closed), alpha_power.get(opened)
        return r(c / o, 1) if c and o else None

    reactivity = {"pre": ratio("closed/pre", "open/pre"), "post": ratio("closed/post", "open/post")}

    # Check 3: blocks match the timer.
    span = e["final_open"] - e["close"] if found else None
    timing = {
        "closed_span_s": r(span, 0),
        "expected_span_s": OPEN_CUE_S - CLOSE_CUE_S,
        "drift_s": r(span - (OPEN_CUE_S - CLOSE_CUE_S), 0) if span is not None else None,
        **{f"blinks_{k.replace('/', '_')}": by_name.get(k, {}).get("blinks_per_min")
           for k in ("open/pre", "closed/pre", "closed/post", "open/post")},
    }

    # One median per CURVE_BIN_S seconds, to the nearest percent.
    curve = [r(np.median(alpha[(t >= a) & (t < a + CURVE_BIN_S)]), 2) for a in np.arange(0, t[-1], CURVE_BIN_S)]
    return {
        "date": path.stem,
        "duration_s": r(duration, 0),
        "samples_lost": samples_lost,
        "edges": {k: r(v, 0) for k, v in e.items()},
        # Shift that lines this session up with the timer: its eyes closed at the "Close your eyes" cue.
        "offset_s": r(e["close"] - CLOSE_CUE_S, 0) if e["close"] is not None else 0,
        "blocks": block_rows,
        # Bin i covers [i * step_s, (i + 1) * step_s) seconds from Record.
        "alpha": {"step_s": CURVE_BIN_S, "share": curve},
        # Eyes-closed rest before the meditation: % of 1-40 Hz power in each bin of SPECTRUM_HZ.
        "spectrum": spectrum,
        "checks": {"reactivity": reactivity, "timing": timing},
    }


def grade(sessions: list[dict]) -> None:
    """Pass or flag each check, in place. Check 2 compares each session with the median of all."""
    T = THRESHOLDS
    base = {s["date"]: next((b for b in s["blocks"] if b["name"] == "closed/pre"), {}) for s in sessions}
    centres = [b["alpha_centre_hz"] for b in base.values() if b.get("alpha_centre_hz") is not None]
    median_centre = float(np.median(centres)) if centres else None
    for s in sessions:
        c = s["checks"]
        rx = [v for v in c["reactivity"].values() if v is not None]
        c["reactivity"]["ok"] = len(rx) == 2 and min(rx) >= T["reactivity_min"]

        b = base[s["date"]]
        centre = b.get("alpha_centre_hz")
        c["baseline"] = {
            "alpha_centre_hz": centre,
            "alpha_share": b.get("alpha"),
            "median_centre_hz": r(median_centre, 2),
            "ok": centre is not None and abs(centre - median_centre) <= T["centre_band_hz"],
        }

        tm = c["timing"]
        closed = max(tm["blinks_closed_pre"] or 0, tm["blinks_closed_post"] or 0, 0.5)
        opened = [v for v in (tm["blinks_open_pre"], tm["blinks_open_post"]) if v is not None]
        tm["blink_ratio"] = r(min(opened) / closed, 1) if opened else None
        tm["ok"] = (
            tm["drift_s"] is not None
            and abs(tm["drift_s"]) <= T["timing_s"]
            and tm["blink_ratio"] is not None
            and tm["blink_ratio"] >= T["blink_ratio_min"]
        )


# Every key the public summary may hold. check_public() refuses anything else.
PUBLIC_KEYS = {
    # top level
    "updated", "sessions", "cues", "t", "label", "instructions_s", "spectrum_hz", "thresholds", "days",
    *THRESHOLDS,
    # per session
    "date", "duration_s", "samples_lost", "edges", *("close", "play_open", "reclose", "final_open"),
    "offset_s", "blocks", "alpha", "step_s", "share", "spectrum", "checks",
    # per block
    "name", "start", "end", "rejected", "blinks_per_min", *BANDS, "alpha_centre_hz", "alpha_peak_hz",
    # checks
    "reactivity", "pre", "post", "ok", "baseline", "alpha_share", "median_centre_hz",
    "timing", "closed_span_s", "expected_span_s", "drift_s", "blink_ratio",
    *(f"blinks_{k}" for k in ("open_pre", "closed_pre", "closed_post", "open_post")),
}


def check_public(node, path="") -> None:
    """Raise if the summary holds a key outside PUBLIC_KEYS or a list of numbers longer than MAX_SERIES."""
    if isinstance(node, dict):
        for k, v in node.items():
            if k not in PUBLIC_KEYS:
                raise ValueError(f"{path}.{k} is not on the public list; add it to PUBLIC_KEYS only if it is coarse and relative")
            check_public(v, f"{path}.{k}")
    elif isinstance(node, list):
        if len(node) > MAX_SERIES and not all(isinstance(v, dict) for v in node):
            raise ValueError(f"{path} has {len(node)} values; the public limit is {MAX_SERIES}")
        for i, v in enumerate(node):
            check_public(v, f"{path}[{i}]")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--raw", type=Path, default=Path("data/raw"))
    parser.add_argument("--out", type=Path, default=Path("_data/journey.json"))
    parser.add_argument("--cache", type=Path, default=Path("data/processed/journey-cache"))
    parser.add_argument("--rebuild", action="store_true", help="summarise every recording again")
    args = parser.parse_args()

    paths = sorted(args.raw.glob("*.csv"))
    version = hashlib.sha1(Path(__file__).read_bytes()).hexdigest()[:12]
    args.cache.mkdir(parents=True, exist_ok=True)
    sessions, fresh = [], []
    for p in paths:
        st = p.stat()
        key = f"{version}-{st.st_size}-{int(st.st_mtime)}"
        cached = args.cache / f"{p.stem}.json"
        entry = json.loads(cached.read_text()) if cached.exists() and not args.rebuild else {}
        if entry.get("key") != key:
            entry = {"key": key, "summary": summarise(p)}
            cached.write_text(json.dumps(entry))
            fresh.append(p.stem)
        sessions.append(entry["summary"])
    print(f"summarised {len(fresh)} new or changed recording(s){': ' + ', '.join(fresh) if fresh else ''}; {len(paths) - len(fresh)} from cache")
    grade(sessions)

    data = {
        "updated": date.today().isoformat(),
        "sessions": len(sessions),
        "cues": [{"t": t, "label": label} for t, label in CUES],
        "instructions_s": INSTRUCTIONS_S,
        "spectrum_hz": SPECTRUM_HZ,
        "thresholds": THRESHOLDS,
        "days": sessions,
    }
    check_public(data)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(data, separators=(",", ":")) + "\n")
    kb = args.out.stat().st_size / 1024
    print(f"{len(sessions)} session(s) -> {args.out} ({kb:.0f} KB); the last {min(7, len(sessions))}:")
    for s in sessions[-7:]:
        c = s["checks"]
        mark = lambda ok: "ok" if ok else "FLAG"  # noqa: E731
        print(
            f"  {s['date']}  alpha jump {c['reactivity']['pre']}x / {c['reactivity']['post']}x {mark(c['reactivity']['ok'])}"
            f" · baseline {c['baseline']['alpha_centre_hz']} Hz {mark(c['baseline']['ok'])}"
            f" · timing {c['timing']['drift_s']} s, blinks {c['timing']['blink_ratio']}x {mark(c['timing']['ok'])}"
        )


if __name__ == "__main__":
    main()
