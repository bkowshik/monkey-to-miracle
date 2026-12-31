"""Summarise every recording into the numbers and curves the Journey page draws.

    python scripts/journey.py

Each session is one recording, a CSV in data/raw/ named by its date and its kind:
2026-12-16-meditation.csv, or 2026-12-17-silent.csv for a silent day, the same
sitting without the meditation. The page compares the two kinds. The raw data
stays out of git; this script reads it and writes a small summary,
_data/journey.json, which Jekyll inlines into the Journey page. Run it after
adding a recording and commit _data/journey.json.

Each recording is summarised once and cached in data/processed/journey-cache/
(local, like the raw data), so a daily run only reads the new recording. The
cache is redone when the recording or either script changes; --rebuild redoes all.
About 1.5 KB of summary per session: 100 sessions add about 150 KB to the page.

The summary is public, so it holds only coarse, relative numbers: shares of
power, frequencies, ratios, times and counts. Nothing in it is in the
recording's own units (ADC counts), and no curve is finer than about 30 s. Only what
the page draws is written: public() picks those fields from each summary.
check_public() refuses to write a field outside that list.

Each recording is first filtered with a 50 Hz notch and a 45 Hz low-pass, the
filters Chords-Web applies when they are on. A session that was already
filtered barely changes; one where mains hum got through (2026-12-11) can then
be read like the rest.

Per session it keeps:

- the state of mind: theta, alpha and beta as shares of 4-30 Hz power, in the
  eyes-closed rest before the meditation, in the meditation, and in the eyes-closed
  rest after it, every 30 s;
- the change in each rhythm's own power that each of the three questions asks about
  (QUESTIONS in scripts/effect.py): the seventh minute of the meditation against the
  first, the rest after against the rest before, and the meditation against the two
  rests together. Shares push each other around: one can fall only because another
  grew. These can't, so days are compared on them;
- the same change in more detail, for two of the questions: each rhythm in every minute of
  the meditation against the first, and every 1 Hz of the rest after against the rest before;
- alpha share over time: 8-12 Hz power as a share of 1-40 Hz power, the
  median of each 30 s, to the nearest percent;
- the course of the seven minutes: five metrics from the first second of the meditation to
  the last, in steps of 30 s (COURSE), against the day's own average;
- how far its eyes closing was from the timer's cue, to line the days up;
- three checks that the recording can be trusted:
  1. alpha reacts to the eyes: eyes-closed over eyes-open alpha power, before
     and after the meditation;
  2. the eyes-closed baseline repeats: alpha centre frequency of the
     eyes-closed rest before the meditation;
  3. the blocks match the timer: time from eyes closing to the final eyes
     opening against the timer's 706 s, and blinks per minute in each block.

Over all sessions it keeps the verdicts of scripts/effect.py: whether the answer to each
question differs between meditation days and silent days, by rules that stay the same as
days are added.

The eye edges come from the recording, not the clock: alpha's share stays above
ALPHA_EYES_CLOSED for 10 s when the eyes close, and below it for 5 s when they open.
Eyes closing and the final eyes opening are searched for from their cues on: the
timer starts after the recording, so neither can come sooner. Where a detected
eye edge is plainly wrong, MANUAL_EDGES sets it by hand for that day.

The eyes open briefly to tap play, and the tap itself is not recorded. So the
meditation is cut to hold whenever it came: from when the instructions are surely
over to before the audio could have stopped.
"""

import argparse
import hashlib
import json
import re
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import signal

FS = 500.0
COUNTS_PER_UNIT = 2048  # recording scale: value = counts * 2 / 2**12
WIN_S = 4  # spectrogram window (s); 0.25 Hz resolution
STEP_S = 1  # spectrogram step (s)
CHART_STEP_S = 30  # every curve on the page has one point per this many seconds, so none looks noisier than another
ALPHA_EYES_CLOSED = 0.20  # alpha share above this = eyes closed
BAD_PTP = 400  # a window swinging more than this (ADC counts) is a blink or movement
BLINK_MADS = 10  # a blink is this many robust SDs high; at 5, eyes-closed ripples counted as blinks
NOTCH_HZ = 50  # mains frequency, removed before anything else
LOWPASS_HZ = 45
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
SITTING_S = 840  # the end of the chart: 14 minutes

# Eye edges set by hand (seconds from Record), where the recording shows the detected one is wrong.
MANUAL_EDGES = {}  # e.g. {"2026-12-15": {"close": 70}}

THRESHOLDS = {
    "reactivity_min": 2.0,  # before: eyes-closed alpha at least this many times eyes-open
    "reactivity_post_min": 1.5,  # after: lower, because alpha fades through the sitting
    "centre_band_hz": 0.5,  # alpha centre within this of the median of all sessions
    "timing_s": 10,  # eyes closed for 706 s, give or take this; alpha only places an edge to a few seconds
    "blink_ratio_min": 3.0,  # eyes-open blink rate at least this many times eyes-closed
}

KINDS = ("meditation", "silent")  # every recording's name ends in its kind: 2026-12-16-meditation.csv

MAX_SERIES = 80  # no published list of numbers may be longer than this

BLOCK_ORDER = ["open/pre", "closed/pre", "instructions", "meditation", "closed/post", "open/post"]
BANDS = {"delta": (1, 4), "theta": (4, 8), "alpha": (8, 12), "beta": (12, 30)}
# The rhythms that describe the state of mind, as shares of STATE_RANGE power. Delta is
# left out: on a forehead electrode it is mostly eye movement, even with the eyes closed.
STATE_BANDS = ("theta", "alpha", "beta")
STATE_RANGE = (4, 30)
MEDITATION_PARTS = 7  # about a minute each; every part is compared with the first
REST_PARTS = 4  # each eyes-closed rest, about two minutes, in steps of about 30 s

# The course of the seven minutes: five metrics, all cut into the same 14 parts of 30 s, so the charts
# can be read against each other. How far to trust each one: every part was split into two halves that
# share no data, and the halves' curves compared, on the first nine days (1 is perfect agreement):
#   gaps 0.85   muscle 0.87   speed 0.63   swings 0.57   complexity 0.65
# At 60 s only swings gains much (0.77). Theta reaches 0.32, and 0.50 at 60 s, so it is left out. Beta
# is left out because muscle swamps it.
COURSE = ("gaps", "muscle", "speed", "swings", "complexity")
COURSE_PARTS = 14
GAP_LEVEL = 0.5  # alpha is in a gap below this many times its median height in the rest before
MUSCLE_BAND = (30, 45)


def recordings(raw: Path) -> list[Path]:
    """Every recording, by date. Stops if any file's name does not say what it is."""
    paths = sorted(raw.glob("*.csv"))
    unclear = [p.name for p in paths if not re.fullmatch(rf"\d{{4}}-\d{{2}}-\d{{2}}-({'|'.join(KINDS)})", p.stem)]
    if unclear:
        raise SystemExit(f"{raw}: name these DATE-{' or DATE-'.join(KINDS)}.csv first: {', '.join(unclear)}")
    return paths


def session_date(path: Path) -> str:
    """2026-12-16 from 2026-12-16-meditation.csv."""
    return path.stem[:10]


def session_kind(path: Path) -> str:
    """meditation from 2026-12-16-meditation.csv."""
    return path.stem[11:]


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


def clean(x):
    """The 50 Hz notch and 45 Hz low-pass, run forwards and backwards so nothing shifts in time."""
    b, a = signal.iirnotch(NOTCH_HZ, 30, fs=FS)
    sos = signal.butter(4, LOWPASS_HZ, btype="low", fs=FS, output="sos")
    return signal.sosfiltfilt(sos, signal.filtfilt(b, a, x))


def blink_times(x):
    """Times (s) of large slow deflections: blinks, on a forehead electrode."""
    b, a = signal.butter(2, [0.5, 6], btype="band", fs=FS)
    y = signal.filtfilt(b, a, x)
    mad = 1.4826 * np.median(np.abs(y - np.median(y)))
    peaks, _ = signal.find_peaks(np.abs(y), height=BLINK_MADS * mad, distance=int(0.3 * FS))
    return peaks / FS


def timer_steps() -> list[float]:
    """Where each step of the alpha curve starts, in seconds of the timer, and where the last one ends.

    Each stretch of the sitting is cut into whole steps of about CHART_STEP_S, so no step mixes eyes open and closed."""
    play = next(t for t, label in CUES if label == "Start the meditation")
    marks = [0, CLOSE_CUE_S, play, play + INSTRUCTIONS_S, TIMER_END_CUE_S, OPEN_CUE_S, SITTING_S]
    starts = [a + (z - a) * i / n for a, z in zip(marks, marks[1:]) for n in [round((z - a) / CHART_STEP_S)] for i in range(n)]
    return [round(s, 1) for s in starts] + [SITTING_S]


def course(x, blocks) -> dict | None:
    """The COURSE metrics through the meditation, one number per part. None where a part, or all of it, has too little clean EEG.

    gaps: share of the time alpha is under GAP_LEVEL times its height in the rest before.
    muscle: 30-45 Hz power, times the day's own average.
    speed: alpha centre frequency, Hz above or below the day's own average.
    swings: how much alpha's height varies within the part (SD over mean), times the day's own average.
    complexity: Lempel-Ziv complexity of 4 s pieces, times the day's own average."""
    import effect  # here, not at the top: effect.py imports this file

    envelope = np.abs(signal.hilbert(effect.band_pass(x, *BANDS["alpha"])))
    broad = effect.band_pass(x, 1, LOWPASS_HZ)
    a, z = blocks["closed/pre"]
    gap = envelope < GAP_LEVEL * np.median(envelope[int(a * FS):int(z * FS)])
    start, stop = blocks["meditation"]
    n = int(2 * FS)
    rows, pieces = [], []
    for t in np.arange(start, stop - 2, 1):
        i = int(t * FS)
        w, e = x[i:i + n], envelope[i:i + n]
        if np.ptp(w) > BAD_PTP:
            continue
        f, p = signal.periodogram(w, FS, window="hann")
        am = (f >= 7) & (f <= 13)
        muscle = p[(f >= MUSCLE_BAND[0]) & (f < MUSCLE_BAND[1])].sum()
        rows.append((t + 1, gap[i:i + n].mean(), muscle, (f[am] * p[am]).sum(), p[am].sum(), e.mean(), (e ** 2).mean()))
    for t in np.arange(start, stop - WIN_S, 2):
        i = int(t * FS)
        if np.ptp(x[i:i + int(WIN_S * FS)]) <= BAD_PTP:
            b = broad[i:i + int(WIN_S * FS):4]
            pieces.append((t + WIN_S / 2, effect.lempel_ziv((b > np.median(b)).astype(np.uint8))))

    if not rows or not pieces:
        return None
    rows, pieces = np.array(rows), np.array(pieces)

    def per_part(table, step, number):
        part = (stop - start) / COURSE_PARTS
        which = ((table[:, 0] - start) / part).astype(int)
        enough = part / step / 2  # at least half of the part is clean
        return np.array([number(table[which == k].mean(0)) if (which == k).sum() >= enough else np.nan for k in range(COURSE_PARTS)])

    gaps = per_part(rows, 1, lambda m: m[1])
    muscle = per_part(rows, 1, lambda m: np.log(m[2]))
    speed = per_part(rows, 1, lambda m: m[3] / m[4])
    swings = per_part(rows, 1, lambda m: np.sqrt(m[6] - m[5] ** 2) / m[5])
    complexity = per_part(pieces, 2, lambda m: m[1])
    out = {
        "gaps": gaps,
        "muscle": np.exp(muscle - np.nanmean(muscle)),
        "speed": speed - np.nanmean(speed),
        "swings": swings / np.nanmean(swings),
        "complexity": complexity / np.nanmean(complexity),
    }
    # Complexity moves by 1-3%, and the page averages the gaps into minutes, so those two keep a third decimal.
    return {k: [r(v, 3 if k in ("gaps", "complexity") else 2) for v in out[k]] for k in COURSE}


def summarise(path: Path) -> dict:
    df = pd.read_csv(path)
    x = clean(df["Channel1"].to_numpy() * COUNTS_PER_UNIT)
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

    # Eye edges, from alpha, unless set by hand.
    hi = alpha_smooth > ALPHA_EYES_CLOSED
    manual = MANUAL_EDGES.get(session_date(path), {})
    e = {"close": manual.get("close", first_run(t, hi, CLOSE_CUE_S, 150, 10))}
    e["play_open"] = manual.get("play_open", first_run(t, ~hi, e["close"] + 60, 300, 5) if e["close"] is not None else None)
    e["reclose"] = manual.get("reclose", first_run(t, hi, e["play_open"], 330, 10) if e["play_open"] is not None else None)
    e["final_open"] = manual.get("final_open", first_run(t, ~hi, OPEN_CUE_S, t[-1], 5))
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
        block_rows.append(row)
    by_name = {b["name"]: b for b in block_rows}

    # State of mind: before, each part of the meditation, after. All with the eyes closed.
    def state_at(a, z):
        good = (t >= a) & (t + WIN_S <= z) & ~bad
        if good.sum() < 5:
            return dict.fromkeys(STATE_BANDS)
        p = S[:, good].mean(axis=1)
        total = p[(f >= STATE_RANGE[0]) & (f < STATE_RANGE[1])].sum()
        return {b: r(p[(f >= BANDS[b][0]) & (f < BANDS[b][1])].sum() / total, 3) for b in STATE_BANDS}

    # Power in a stretch, by frequency and by rhythm, for the changes the three questions ask about.
    def spectrum(a, z):
        good = (t >= a) & (t + WIN_S <= z) & ~bad
        return S[:, good].mean(axis=1) if good.sum() >= 5 else np.full(len(f), np.nan)

    def own_power(a, z):
        p = spectrum(a, z)
        return {b: p[(f >= BANDS[b][0]) & (f < BANDS[b][1])].sum() for b in STATE_BANDS}

    state = phases = change = by_minute = by_hz = None
    if found:
        m0, m1 = blocks["meditation"]
        cut = lambda a, z, n: [(a + (z - a) * i / n, a + (z - a) * (i + 1) / n) for i in range(n)]
        spans = [*cut(*blocks["closed/pre"], REST_PARTS), *cut(m0, m1, COURSE_PARTS), *cut(*blocks["closed/post"], REST_PARTS)]
        points = [state_at(a, z) for a, z in spans]
        state = {b: [pt[b] for pt in points] for b in STATE_BANDS}
        # The headline numbers: each rest measured whole, which is steadier than averaging its steps.
        whole = [state_at(*blocks["closed/pre"]), state_at(*blocks["closed/post"])]
        during_mean = {b: np.nanmean([np.nan if v is None else v for v in state[b][REST_PARTS:-REST_PARTS]]) for b in STATE_BANDS}
        phases = {b: [whole[0][b], r(during_mean[b], 3), whole[1][b]] for b in STATE_BANDS}
        before, during, after = (own_power(*blocks[k]) for k in ("closed/pre", "meditation", "closed/post"))
        minutes = [own_power(a, z) for a, z in cut(m0, m1, MEDITATION_PARTS)]
        first, last = minutes[0], minutes[-1]
        # The two rests together are their geometric mean, as in scripts/effect.py, which averages logs.
        change = {b: [r(last[b] / first[b] - 1, 2), r(after[b] / before[b] - 1, 2),
                      r(during[b] / np.sqrt(before[b] * after[b]) - 1, 2)] for b in STATE_BANDS}
        by_minute = {b: [r(m[b] / first[b] - 1, 2) for m in minutes] for b in STATE_BANDS}
        pre, post = ([p[(f >= hz) & (f < hz + 1)].sum() for hz in range(*STATE_RANGE)]
                     for p in (spectrum(*blocks["closed/pre"]), spectrum(*blocks["closed/post"])))
        by_hz = [r(b / a - 1, 2) for a, b in zip(pre, post)]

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

    # One median per step of the timer, to the nearest percent, lined up on this day's eyes closing.
    offset = r(e["close"] - CLOSE_CUE_S, 0) if e["close"] is not None else 0
    steps = [alpha[(t >= a + offset) & (t < z + offset)] for a, z in zip(timer_steps(), timer_steps()[1:])]
    curve = [r(np.median(s), 2) if len(s) else None for s in steps]
    return {
        "date": session_date(path),
        "kind": session_kind(path),
        "duration_s": r(duration, 0),
        "samples_lost": samples_lost,
        "edges": {k: r(v, 0) for k, v in e.items()},
        # Shift that lines this session up with the timer: its eyes closed at the "Close your eyes" cue.
        "offset_s": offset,
        "blocks": block_rows,
        "alpha": {"share": curve},  # one number per step of timer_steps()
        # Per band: REST_PARTS before, COURSE_PARTS in the meditation, REST_PARTS after; shares of STATE_RANGE power.
        "state": state,
        # Per band: [the rest before, the meditation, the rest after], the same shares.
        "phases": phases,
        # Per band: the change in own power each question asks about, in the order of QUESTIONS in
        # scripts/effect.py: -0.35 is 35% less.
        "change": change,
        # The first question minute by minute, per band, and the second for every 1 Hz of STATE_RANGE.
        "by_minute": by_minute,
        "by_hz": by_hz,
        # Per metric: one number per 30 s of the meditation (COURSE).
        "course": course(x, blocks) if found else None,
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
        pre, post = c["reactivity"]["pre"], c["reactivity"]["post"]
        c["reactivity"]["ok"] = (
            pre is not None
            and post is not None
            and pre >= T["reactivity_min"]
            and post >= T["reactivity_post_min"]
        )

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


def public(s: dict) -> dict:
    """The part of one session's summary that the Journey page draws. Nothing else is published."""
    c = s["checks"]
    return {
        "date": s["date"],
        "kind": s["kind"],
        "alpha": s["alpha"],
        "state": s["state"],
        "phases": s["phases"],
        "change": s["change"],
        "by_minute": s["by_minute"],
        "by_hz": s["by_hz"],
        "course": s["course"],
        "checks": {
            "reactivity": {k: c["reactivity"][k] for k in ("pre", "post", "ok")},
            "baseline": {k: c["baseline"][k] for k in ("alpha_centre_hz", "median_centre_hz", "ok")},
            "timing": {k: c["timing"][k] for k in ("drift_s", "blink_ratio", "ok")},
        },
    }


# Every key the public summary may hold. check_public() refuses anything else.
PUBLIC_KEYS = {
    # top level
    "updated", "sessions", "cues", "steps", "t", "label", "instructions_s", "thresholds", "days",
    *THRESHOLDS,
    # per session
    "date", "kind", "alpha", "share", "state", "phases", "change", "by_minute", "by_hz", *STATE_BANDS, "checks",
    "course", *COURSE,
    # checks
    "reactivity", "pre", "post", "ok", "baseline", "alpha_centre_hz", "median_centre_hz",
    "timing", "drift_s", "blink_ratio",
    # the effect checks: verdicts over all sessions
    "effect", "bar", "measures", "more_sittings", "more_silent", "verdict", "p", "lowest",
    "minutes", "rests", "meditation", "measure", "together", "planted", "caught", "missed", "sharp",
    "end", "rank", "rank_silent", "drift", "first", "last",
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

    import effect  # here, not at the top: effect.py imports this file

    paths = recordings(args.raw)
    version = hashlib.sha1(Path(__file__).read_bytes() + Path(effect.__file__).read_bytes()).hexdigest()[:12]
    args.cache.mkdir(parents=True, exist_ok=True)
    sessions, digests, fresh = [], [], []
    for p in paths:
        st = p.stat()
        key = f"{version}-{st.st_size}-{int(st.st_mtime)}"
        cached = args.cache / f"{session_date(p)}.json"
        entry = json.loads(cached.read_text()) if cached.exists() and not args.rebuild else {}
        if entry.get("key") != key:
            summary = summarise(p)
            entry = {"key": key, "summary": summary, "digest": effect.digest_file(p, summary)}
            cached.write_text(json.dumps(entry))
            fresh.append(session_date(p))
        sessions.append(entry["summary"])
        digests.append(entry["digest"])
    print(f"summarised {len(fresh)} new or changed recording(s){': ' + ', '.join(fresh) if fresh else ''}; {len(paths) - len(fresh)} from cache")
    grade(sessions)

    data = {
        "updated": date.today().isoformat(),
        "sessions": len(sessions),
        "cues": [{"t": t, "label": label} for t, label in CUES],
        "instructions_s": INSTRUCTIONS_S,
        "steps": timer_steps(),
        "thresholds": THRESHOLDS,
        "days": [public(s) for s in sessions],
        "effect": effect.checks(digests),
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
            f"  {s['date']} {s['kind']:10s}  alpha jump {c['reactivity']['pre']}x / {c['reactivity']['post']}x {mark(c['reactivity']['ok'])}"
            f" · baseline {c['baseline']['alpha_centre_hz']} Hz {mark(c['baseline']['ok'])}"
            f" · timing {c['timing']['drift_s']} s, blinks {c['timing']['blink_ratio']}x {mark(c['timing']['ok'])}"
            + (f" · own power after: " + ", ".join(f"{b} {s['change'][b][1]:+.0%}" for b in STATE_BANDS) if s["change"] else "")
        )
    if data["effect"]:
        print("  effect checks: " + ", ".join(f"{k} {v['verdict']}" for k, v in data["effect"].items() if isinstance(v, dict)))


if __name__ == "__main__":
    main()
