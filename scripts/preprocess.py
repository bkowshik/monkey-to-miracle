# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "pandas", "scipy", "mne>=1.8", "edfio>=0.4", "matplotlib"]
# ///
"""Check one Chords-Web recording and convert it to EDF.

    uv run scripts/preprocess.py data/raw/2026-12-09.csv

For each CSV it writes, into data/processed/:

    <date>_raw.edf       the recording as EDF+, in ADC counts, with lost samples
                         filled in and every problem found marked as an annotation
    <date>_filtered.edf  the same, band-passed 1-40 Hz: the copy to analyse
    <date>_qc.json       every check and number below
    <date>_qc.png        amplitude over time, spectrogram and spectrum per channel

and prints a summary. docs/preprocessing.md explains each check and why.
"""

import argparse
import datetime as dt
import json
from pathlib import Path

import edfio
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import mne
import numpy as np
import pandas as pd
from scipy.ndimage import median_filter
from scipy.signal import find_peaks, spectrogram, welch

FS = 500  # NPG Lite over Bluetooth; fixed in its firmware
CHANNELS = ["Channel1", "Channel2", "Channel3"]
SCALE = 2048  # Chords-Web saves filtered ADC counts x 2/4096; x 2048 gives counts back
STARTUP_S = 2.0  # Chords-Web's high-pass starts from rest: a transient at the start
LINE_HZ = 50  # mains in India
BAND = (1.0, 40.0)  # analysis band for the filtered copy

# Thresholds, in ADC counts or as ratios. See docs/preprocessing.md.
LOST_MAX_PCT = 5.0  # protocol: exclude a session that lost more
FLAT_COUNTS = 2.0  # robust SD below a couple of ADC codes: nothing is connected
DRIFT_RATIO = 3.0  # amplitude in the last third vs the first third
AMPLITUDE_Z = 6.0  # 1-s peak-to-peak this far above the channel's own typical value
MUSCLE_Z = 4.0  # MNE's default for 110-140 Hz bursts
NOTCH_RATIO = 0.1  # 50 Hz power this far below its neighbours: a notch was on
PEAK_RATIO = 5.0  # a narrow spectral peak this far above the smoothed spectrum: interference

COLORS = ["#257de0", "#f47230", "#00b894"]  # one per channel, fixed order
INK, INK_2, GRID = "#191919", "#666666", "#e7e7e7"
BAD_FILL = "#dc3c3d"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("csv", nargs="+", type=Path, help="Chords-Web CSV(s) in data/raw/")
    parser.add_argument("--out", type=Path, default=Path("data/processed"))
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    for path in args.csv:
        process(path, args.out)


def process(path: Path, out: Path) -> None:
    counter, x = load(path)
    x, gaps = fill_gaps(counter, x)
    n = x.shape[1]
    annotations = [(0.0, STARTUP_S, "BAD_startup")]
    annotations += [(g["at_s"], g["lost"] / FS, "BAD_lost_samples") for g in gaps if g["lost"]]

    xf = mne.filter.filter_data(x, FS, *BAND, verbose=False)
    keep = slice(int(STARTUP_S * FS), n)  # every check skips the start-up transient
    lost = sum(g["lost"] or 0 for g in gaps)

    qc = {
        "file": path.name,
        "duration_s": round(n / FS, 2),
        "samples_lost": lost,
        "samples_lost_pct": round(100 * lost / n, 3),
        "gaps": gaps,
        "notch_was_on": False,
        "channels": {},
    }
    f, psd = welch(x[:, keep], fs=FS, nperseg=4 * FS)
    good = []
    for i, ch in enumerate(CHANNELS):
        m = channel_checks(x[i, keep], xf[i, keep], f, psd[i])
        qc["channels"][ch] = m
        qc["notch_was_on"] |= bool(m["line_50hz_ratio"] < NOTCH_RATIO)
        if not m["flat"]:
            good.append(i)
            for t in m.pop("_bad_seconds"):
                annotations.append((STARTUP_S + t, 1.0, f"BAD_amplitude {ch}"))
        else:
            m.pop("_bad_seconds")

    if good:
        info = mne.create_info([CHANNELS[i] for i in good], FS, "eeg")
        raw = mne.io.RawArray(x[good], info, verbose=False)
        muscle, _ = mne.preprocessing.annotate_muscle_zscore(
            raw, threshold=MUSCLE_Z, ch_type="eeg", min_length_good=0.2, verbose=False
        )
        annotations += [
            (a["onset"], a["duration"], "BAD_muscle") for a in muscle if a["onset"] + a["duration"] > STARTUP_S
        ]

    annotations.sort()
    qc["bad_pct"] = bad_percent(annotations, n, good)
    qc["annotations"] = [{"onset_s": round(o, 3), "duration_s": round(d, 3), "label": t} for o, d, t in annotations]
    qc["flags"] = flags(qc)

    stem = path.stem
    write_edf(out / f"{stem}_raw.edf", x, annotations, stem, "HP:0.1Hz" + (" N:50Hz" if qc["notch_was_on"] else ""))
    write_edf(out / f"{stem}_filtered.edf", xf, annotations, stem, f"HP:{BAND[0]:g}Hz LP:{BAND[1]:g}Hz")
    (out / f"{stem}_qc.json").write_text(json.dumps(qc, indent=2) + "\n")
    plot(out / f"{stem}_qc.png", x, xf, annotations, qc, stem)
    report(qc, out, stem)


def load(path: Path) -> tuple[np.ndarray, np.ndarray]:
    df = pd.read_csv(path)
    expected = ["Counter", *CHANNELS]
    if list(df.columns) != expected:
        raise SystemExit(f"{path}: expected columns {expected}, got {list(df.columns)}")
    if df.isna().any().any():
        raise SystemExit(f"{path}: has empty values")
    return df["Counter"].to_numpy(), df[CHANNELS].to_numpy().T * SCALE


def fill_gaps(counter: np.ndarray, x: np.ndarray) -> tuple[np.ndarray, list[dict]]:
    """Put lost samples back as straight lines, so the timeline matches the clock.

    The board's counter goes 0..255 and wraps. A jump of k means k-1 samples were
    lost. A repeat (jump of 0) is either a duplicate or 256 lost: it can't be told
    apart, so it is reported and left alone.
    """
    step = np.diff(counter) % 256
    gaps, parts, start, added = [], [], 0, 0
    for i in np.flatnonzero(step != 1):
        lost = int(step[i]) - 1
        at_s = round((i + 1 + added) / FS, 3)
        if lost < 1:
            gaps.append({"at_s": at_s, "lost": None, "note": "counter repeated"})
            continue
        parts += [x[:, start : i + 1], np.linspace(x[:, i], x[:, i + 1], lost + 2, axis=1)[:, 1:-1]]
        gaps.append({"at_s": at_s, "lost": lost})
        start, added = i + 1, added + lost
    parts.append(x[:, start:])
    return np.concatenate(parts, axis=1), gaps


def channel_checks(raw: np.ndarray, filt: np.ndarray, f: np.ndarray, psd: np.ndarray) -> dict:
    robust_sd = 1.4826 * np.median(np.abs(raw - np.median(raw)))

    sec = filt[: len(filt) // FS * FS].reshape(-1, FS)
    sd_1s = sec.std(axis=1)
    ptp = np.ptp(sec, axis=1)
    thirds = np.array_split(sd_1s, 3)
    drift = float(np.median(thirds[2]) / max(np.median(thirds[0]), 1e-9))
    mad = 1.4826 * np.median(np.abs(ptp - np.median(ptp)))
    bad_seconds = np.flatnonzero((ptp - np.median(ptp)) / max(mad, 1e-9) > AMPLITUDE_Z)

    def power(lo: float, hi: float) -> float:
        return float(psd[(f >= lo) & (f < hi)].mean())

    def line_ratio(hz: float) -> float:
        return power(hz - 0.5, hz + 0.75) / ((power(hz - 5, hz - 2) + power(hz + 2, hz + 5)) / 2)

    # PREP's high-frequency noise measure: what is above 50 Hz against what is below
    low = mne.filter.filter_data(raw, FS, None, 50.0, verbose=False)
    hf_ratio = np.median(np.abs(raw - low)) / max(np.median(np.abs(low)), 1e-9)

    alpha = (f >= 7) & (f <= 13)
    return {
        "robust_sd_counts": round(float(robust_sd), 2),
        "flat": bool(robust_sd < FLAT_COUNTS),
        "flat_seconds_pct": round(100 * float(np.mean(sd_1s < FLAT_COUNTS)), 1),
        "amplitude_drift": round(drift, 2),
        "line_50hz_ratio": round(line_ratio(LINE_HZ), 4),
        "spectral_peaks_hz": spectral_peaks(f, psd),
        "hf_noise_ratio": round(float(hf_ratio), 3),
        "alpha_peak_hz": round(float(f[alpha][psd[alpha].argmax()]), 2),
        "band_power_pct": {
            name: round(100 * power(lo, hi) * (hi - lo) / (power(*BAND) * (BAND[1] - BAND[0])), 1)
            for name, (lo, hi) in {
                "delta": (1, 4),
                "theta": (4, 8),
                "alpha": (8, 13),
                "beta": (13, 30),
                "gamma": (30, 40),
            }.items()
        },
        "bad_amplitude_seconds": int(len(bad_seconds)),
        "_bad_seconds": bad_seconds.tolist(),
    }


def spectral_peaks(f: np.ndarray, psd: np.ndarray) -> list[float]:
    """Narrow peaks well above the spectrum around them: mains, or other interference."""
    step = f[1] - f[0]
    ratio = psd / median_filter(psd, size=int(round(5 / step)) | 1, mode="nearest")
    ratio[(f < 1) | (f > 0.9 * FS / 2)] = 0
    peaks, _ = find_peaks(ratio, height=PEAK_RATIO, distance=int(1 / step))
    return [round(float(f[k]), 2) for k in peaks]


def bad_percent(annotations: list, n: int, good: list[int]) -> dict:
    """Share of the recording under a BAD annotation, per channel and for any channel."""
    out = {}
    for i, ch in enumerate(CHANNELS):
        if i not in good:
            out[ch] = 100.0
            continue
        mask = np.zeros(n, bool)
        for onset, dur, label in annotations:
            if label.startswith("BAD_amplitude") and not label.endswith(ch):
                continue
            mask[int(onset * FS) : int((onset + dur) * FS)] = True
        out[ch] = round(100 * float(mask.mean()), 1)
    return out


def flags(qc: dict) -> list[str]:
    out = []
    if qc["samples_lost_pct"] > LOST_MAX_PCT:
        out.append(f"EXCLUDE: {qc['samples_lost_pct']}% of samples lost (protocol limit {LOST_MAX_PCT}%)")
    if any(g["lost"] is None for g in qc["gaps"]):
        out.append("Counter repeated somewhere: a duplicate sample or 256 lost, can't tell which")
    if qc["notch_was_on"]:
        out.append("Chords-Web's 50 Hz notch was on while recording; the protocol says all filters off")
    for ch, m in qc["channels"].items():
        if m["flat"]:
            out.append(f"{ch} is flat (robust SD {m['robust_sd_counts']} counts): probably not connected")
            continue
        if not 1 / DRIFT_RATIO <= m["amplitude_drift"] <= DRIFT_RATIO:
            out.append(
                f"{ch} amplitude changed {m['amplitude_drift']}x from first to last third: "
                "electrode contact may have changed"
            )
        if m["flat_seconds_pct"] > 10:
            out.append(f"{ch} is flat for {m['flat_seconds_pct']}% of seconds")
        if m["spectral_peaks_hz"]:
            peaks = ", ".join(f"{hz:g}" for hz in m["spectral_peaks_hz"][:6])
            more = "..." if len(m["spectral_peaks_hz"]) > 6 else ""
            out.append(f"{ch} has narrow spectral peaks (interference) at {peaks}{more} Hz")
    return out


def write_edf(path: Path, x: np.ndarray, annotations: list, stem: str, prefilter: str) -> None:
    pad = (-x.shape[1]) % FS  # EDF stores whole 1-s records
    x = np.pad(x, ((0, 0), (0, pad)), mode="edge")
    notes = list(annotations)
    if pad:
        notes.append((round((x.shape[1] - pad) / FS, 3), pad / FS, "BAD_padding"))
    try:
        recording = edfio.Recording(startdate=dt.date.fromisoformat(stem))
    except ValueError:
        recording = None
    edf = edfio.Edf(
        [
            edfio.EdfSignal(
                sig, FS, label=ch, physical_dimension="count", transducer_type="NPG Lite", prefiltering=prefilter
            )
            for ch, sig in zip(CHANNELS, x, strict=True)
        ],
        recording=recording,
        data_record_duration=1,
        annotations=[edfio.EdfAnnotation(o, d, t) for o, d, t in notes],
    )
    edf.write(path)


def plot(path: Path, x: np.ndarray, xf: np.ndarray, annotations: list, qc: dict, stem: str) -> None:
    plt.rcParams.update(
        {
            "font.size": 9,
            "text.color": INK,
            "axes.labelcolor": INK_2,
            "axes.edgecolor": "#c2c2c2",
            "xtick.color": INK_2,
            "ytick.color": INK_2,
            "axes.grid": True,
            "grid.color": GRID,
            "grid.linewidth": 0.6,
            "axes.spines.top": False,
            "axes.spines.right": False,
        }
    )
    fig, axes = plt.subplots(
        len(CHANNELS),
        3,
        figsize=(15, 3.2 * len(CHANNELS)),
        gridspec_kw={"width_ratios": [2.2, 2.2, 1.2]},
        constrained_layout=True,
    )
    keep = slice(int(STARTUP_S * FS), x.shape[1])
    minutes = np.arange(xf.shape[1] // FS) / 60

    for i, ch in enumerate(CHANNELS):
        m, color = qc["channels"][ch], COLORS[i]
        a_amp, a_spec, a_psd = axes[i]

        sd = xf[:, : len(minutes) * FS].reshape(len(CHANNELS), -1, FS)[i].std(axis=1)
        for onset, dur, label in annotations:
            if label.startswith("BAD_amplitude") and not label.endswith(ch):
                continue
            a_amp.axvspan(onset / 60, (onset + dur) / 60, color=BAD_FILL, alpha=0.18, lw=0)
        a_amp.plot(minutes, np.maximum(sd, 0.1), color=color, lw=1.2)
        a_amp.axhline(FLAT_COUNTS, color=INK_2, lw=0.8, ls="--")
        a_amp.set_yscale("log")
        a_amp.set_ylabel("SD per second, 1-40 Hz (counts)")
        a_amp.set_title(f"{ch}: amplitude over time (red = marked bad)", loc="left", fontsize=10)

        if m["flat"]:
            a_spec.text(
                0.5, 0.5, "flat: no spectrogram", ha="center", va="center", transform=a_spec.transAxes, color=INK_2
            )
            a_spec.set_axis_off()
        else:
            fs_, ts, sxx = spectrogram(x[i, keep], fs=FS, nperseg=2 * FS, noverlap=FS)
            band = fs_ <= 40
            a_spec.pcolormesh(
                (ts + STARTUP_S) / 60,
                fs_[band],
                10 * np.log10(sxx[band] + 1e-12),
                cmap="Blues",
                shading="auto",
                vmin=np.percentile(10 * np.log10(sxx[band] + 1e-12), 5),
            )
            a_spec.axhspan(8, 13, xmin=0, xmax=0.01, color=INK_2)
            a_spec.grid(False)
        a_spec.set_ylabel("Frequency (Hz)")
        a_spec.set_title(f"{ch}: spectrogram, 0-40 Hz (alpha 8-13 Hz marked)", loc="left", fontsize=10)

        f, p = welch(x[i, keep], fs=FS, nperseg=4 * FS)
        a_psd.semilogy(f[1:], p[1:], color=color, lw=1.2)
        a_psd.axvline(LINE_HZ, color=INK_2, lw=0.8, ls="--")
        shown = p[(f >= 1) & (f <= 0.9 * FS / 2)]
        a_psd.set_ylim(shown.min() / 3, shown.max() * 3)  # hide the roll-off at Nyquist
        a_psd.set_xlim(0, 0.9 * FS / 2)
        a_psd.set_ylabel("Power (counts²/Hz)")
        a_psd.set_title(f"{ch}: spectrum (dashed = 50 Hz)", loc="left", fontsize=10)

    for ax in axes[-1, :2]:
        ax.set_xlabel("Minutes from start")
    axes[-1, 2].set_xlabel("Frequency (Hz)")
    fig.suptitle(f"{stem}: quality checks", x=0.01, ha="left", fontsize=12, color=INK)
    fig.savefig(path, dpi=110, facecolor="white")
    plt.close(fig)


def report(qc: dict, out: Path, stem: str) -> None:
    rows = {
        "robust SD (counts)": "robust_sd_counts",
        "flat seconds (%)": "flat_seconds_pct",
        "amplitude drift (x)": "amplitude_drift",
        "50 Hz vs neighbours": "line_50hz_ratio",
        "HF noise ratio": "hf_noise_ratio",
        "alpha peak (Hz)": "alpha_peak_hz",
        "alpha power (%)": None,
        "bad amplitude seconds": "bad_amplitude_seconds",
        "marked bad (%)": None,
    }
    print(
        f"\n{qc['file']}: {qc['duration_s']} s, {qc['samples_lost']} samples lost "
        f"in {len(qc['gaps'])} gap(s) ({qc['samples_lost_pct']}%)"
    )
    print(f"{'':24s}" + "".join(f"{ch:>12s}" for ch in CHANNELS))
    for label, key in rows.items():
        vals = []
        for ch in CHANNELS:
            m = qc["channels"][ch]
            if m["flat"] and key not in ("robust_sd_counts", "flat_seconds_pct") and label != "marked bad (%)":
                vals.append(f"{'-':>12}")
                continue
            if label == "alpha power (%)":
                v = m["band_power_pct"]["alpha"]
            elif label == "marked bad (%)":
                v = qc["bad_pct"][ch]
            else:
                v = m[key]
            vals.append(f"{v:>12}")
        print(f"{label:24s}" + "".join(vals))
    print("\nFlags:" if qc["flags"] else "\nNo flags.")
    for line in qc["flags"]:
        print(f"  - {line}")
    print(f"\nWrote {out}/{stem}_raw.edf, _filtered.edf, _qc.json, _qc.png")


if __name__ == "__main__":
    main()
