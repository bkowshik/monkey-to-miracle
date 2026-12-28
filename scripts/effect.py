"""Does the EEG change with the meditation, or only with time?

    python scripts/effect.py                     # the full report
    python scripts/effect.py --skip 2026-12-11   # leave a noisy day out

scripts/journey.py runs the same checks after every recording and publishes their
verdicts on the Journey page. This prints the numbers behind them. It uses the EEG
channel only and writes nothing.

Three questions are asked of every sitting (QUESTIONS):

- minutes: what changes through the seven minutes, the seventh against the first;
- rests: what the sitting leaves behind, the rest after against the rest before;
- meditation: what sets the seven minutes apart from the two rests together. The
  meditation sits midway between the rests, so a steady drift nearly cancels here.

Alpha falls through every sitting, so none of the three proves anything on meditation
days alone. Each is put to the silent days, by checks with rules that stay the same
as days are added:

1. One by one: for each question, does any measure differ between the two kinds of
   day? Relabels the days in every possible way. p is the share of labellings in
   which luck gives some measure, in any of the questions, a gap as large as the real
   one, so looking at many measures and three questions is paid for. This check
   decides whether a difference is seen.
2. Together: do the silent days stand out over all measures and questions? The same
   relabelling, on the average gap. It finds small changes spread over many measures,
   and misses a large change in one: in made-up sittings it missed alpha doubling over 40 days.
3. Planted: alpha is raised by a known amount during the meditation, on meditation
   days only, and looked for in the third question. An effect the checks miss when it
   is planted can't be ruled out.
4. The end: with the cues hidden, does the EEG shift when the meditation ends? Every
   moment from the instructions on is tried as the end, and the true one ranked.
5. Day to day: is the rest before the sitting drifting with the date? Over every
   order of the days, corrected for all measures.

BAR is stricter than the usual 0.05 because the checks run after every sitting.
In simulated sittings with no effect at all, a daily look at check 1 over 60 days
crossed 0.05 at some point in 35% of runs, and 0.005 in 6%. With few days even a perfect split
can't reach the bar: the verdict is then "early", not "not seen".
"""

import argparse
from itertools import combinations, permutations
from math import comb, factorial
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import signal, stats

import journey as J

FS = J.FS
WIN = int(J.WIN_S * FS)
STEP_S = 2
BURST = 1.5  # alpha is in a burst above this many times its median in the rest before
LEAN = 0.95  # flag a measure when the lean is at least this sure, either way
BAR = 0.005  # p at or under this counts as seen; strict, because it is checked after every sitting
MAX_ORDERS = 20000  # above this many orders or labellings, draw them at random
PLANTED = (1.1, 1.25, 1.5, 2.0, 3.0)  # alpha power during the meditation, times this
SHARP = 1.25  # catching a planted rise this small makes the checks sharp enough
EDGE_S = 40  # a moment this close to either end of the search can't be tried as the end of the meditation
# name: what it compares
QUESTIONS = {
    "minutes": "the seventh minute of the meditation against the first",
    "rests": "the rest after against the rest before",
    "meditation": "the meditation against the two rests together",
}

# name: (what it is, how a difference is shown)
MEASURES = {
    "theta": ("theta power, 4-8 Hz", "%"),
    "alpha": ("alpha power, 8-12 Hz", "%"),
    "beta": ("beta power, 13-30 Hz", "%"),
    "alpha_peak": ("alpha above the background", "%"),
    "theta_peak": ("theta above the background", "%"),
    "slope": ("steepness of the background", ""),
    "alpha_centre": ("alpha centre frequency", " Hz"),
    "complexity": ("signal complexity (Lempel-Ziv)", ""),
    "spread": ("spread of the spectrum (entropy)", ""),
    "burst_time": ("time spent in alpha bursts", ""),
    "alpha_swing": ("how much alpha waxes and wanes", ""),
}


def lempel_ziv(bits):
    """Distinct patterns in a string of bits, scaled by its length: higher is less predictable."""
    s, seen, i, j = bits.tobytes(), set(), 0, 1
    while i + j <= len(s):
        if s[i:i + j] in seen:
            j += 1
        else:
            seen.add(s[i:i + j])
            i, j = i + j, 1
    return len(seen) * np.log2(len(s)) / len(s)


def band_pass(x, lo, hi):
    return signal.sosfiltfilt(signal.butter(4, [lo, hi], "band", fs=FS, output="sos"), x)


def measure(x, blocks):
    """Every measure in each clean 4 s window from eyes closing to eyes opening."""
    envelope = np.abs(signal.hilbert(band_pass(x, *J.BANDS["alpha"])))
    broad = band_pass(x, 1, 45)
    a, z = blocks["closed/pre"]
    burst_level = BURST * np.median(envelope[int(a * FS):int(z * FS)])
    rows = []
    for t in np.arange(a, blocks["closed/post"][1] - J.WIN_S, STEP_S):
        i = int(t * FS)
        w = x[i:i + WIN]
        if np.ptp(w) > J.BAD_PTP:
            continue
        f, p = signal.welch(w, FS, nperseg=WIN // 2, noverlap=3 * WIN // 8)
        # The background: a straight line through the log-log spectrum, leaving alpha out of the fit.
        fit = (f >= 3) & (f <= 40) & ~((f >= 7) & (f <= 14))
        tilt, level = np.polyfit(np.log(f[fit]), np.log(p[fit]), 1)

        def power(lo, hi):
            return np.log(p[(f >= lo) & (f < hi)].mean())

        def above(lo, hi):
            m = (f >= lo) & (f < hi)
            return power(lo, hi) - np.log(np.exp(level + tilt * np.log(f[m])).mean())

        am = (f >= 7) & (f <= 13)
        share = p[(f >= 1) & (f < 40)]
        share = share / share.sum()
        e = envelope[i:i + WIN]
        b = broad[i:i + WIN:4]
        rows.append({
            "t": t,
            "theta": power(4, 8),
            "alpha": power(8, 12),
            "beta": power(13, 30),
            "alpha_peak": above(8, 12),
            "theta_peak": above(4, 7),
            "slope": -tilt,
            "alpha_centre": (f[am] * p[am]).sum() / p[am].sum(),
            "complexity": lempel_ziv((b > np.median(b)).astype(np.uint8)),
            "spread": -(share * np.log(share)).sum() / np.log(len(share)),
            "burst_time": (e > burst_level).mean(),
            "alpha_swing": e.std() / e.mean(),
        })
    return pd.DataFrame(rows)


def block_means(windows, blocks):
    """Mean of each measure in the rest before, the meditation, its first and last minute, and the rest after."""
    def mean(a, z):
        return windows[(windows.t >= a) & (windows.t + J.WIN_S <= z)][list(MEASURES)].mean()

    a, z = blocks["meditation"]
    part = (z - a) / J.MEDITATION_PARTS
    spans = {"before": blocks["closed/pre"], "during": (a, z), "first": (a, a + part), "last": (z - part, z),
             "after": blocks["closed/post"]}
    return pd.DataFrame({k: mean(*span) for k, span in spans.items()})


def plant(x, blocks, times):
    """The recording with alpha power during the meditation multiplied by `times`."""
    a, z = (int(v * FS) for v in blocks["meditation"])
    gate = np.zeros(len(x))
    gate[a:z] = 1
    return x + gate * (np.sqrt(times) - 1) * band_pass(x, *J.BANDS["alpha"])


def end_rank(windows, blocks):
    """Where the true end of the meditation ranks among all moments tried: near 0 is first, 0.5 is chance.

    Each moment is scored by how much better the measures fit with a step there, on top of a steady drift."""
    a, z = blocks["meditation"][0], blocks["closed/post"][1]
    w = windows[(windows.t >= a) & (windows.t + J.WIN_S <= z)]
    t = w.t.to_numpy()
    y = w[list(MEASURES)].to_numpy()
    y = (y - y.mean(0)) / y.std(0)
    drift = np.c_[np.ones(len(t)), t - t.mean()]

    def left(design):
        return ((y - design @ np.linalg.lstsq(design, y, rcond=None)[0]) ** 2).sum()

    moments = np.arange(a + EDGE_S, z - EDGE_S, 2 * STEP_S)
    misfit = np.array([left(np.c_[drift, t >= m]) for m in moments])
    end = (blocks["meditation"][1] + blocks["closed/post"][0]) / 2
    true = misfit[np.argmin(np.abs(moments - end))]
    return float(((misfit < true).sum() + 0.5) / len(moments))


def digest(x, blocks, kind):
    """All the checks need from one recording, small enough to cache. None if a block or minute has no clean EEG."""
    def means(signal_, windows=None):
        m = block_means(measure(signal_, blocks) if windows is None else windows, blocks)
        return {col: [float(v) for v in m.loc[list(MEASURES), col]] for col in m}

    windows = measure(x, blocks)
    out = {"kind": kind, "end_rank": end_rank(windows, blocks), "means": {"1": means(x, windows)}}
    if kind == "meditation":
        out["means"].update({f"{k:g}": means(plant(x, blocks, k)) for k in PLANTED})
    values = [v for m in out["means"].values() for col in m.values() for v in col]
    return out if np.isfinite(values).all() else None


def digest_file(path, summary):
    """digest() of a recording that scripts/journey.py has summarised. None if its eye edges were not found."""
    blocks = {b["name"]: (b["start"], b["end"]) for b in summary["blocks"]}
    if not blocks:
        return None
    x = J.clean(pd.read_csv(path)["Channel1"].to_numpy() * J.COUNTS_PER_UNIT)
    return digest(x, blocks, J.session_kind(path))


def changes(digests, times=1.0):
    """What each question compares: one row per day, one column per measure."""
    def of(d):
        m = d["means"].get(f"{times:g}", d["means"]["1"])  # a silent day has nothing planted in it
        m = {k: np.array(v) for k, v in m.items()}
        return {"minutes": m["last"] - m["first"], "rests": m["after"] - m["before"],
                "meditation": m["during"] - (m["before"] + m["after"]) / 2}

    return {q: np.array([of(d)[q] for d in digests]) for q in QUESTIONS}


def gap(med, sil):
    """Meditation days minus silent days: the gap, its 90% range, and the chance it is above zero."""
    n, k = len(med), len(sil)
    df = n + k - 2
    sd = np.sqrt((((med - med.mean(0)) ** 2).sum(0) + ((sil - sil.mean(0)) ** 2).sum(0)) / df)
    g, se = med.mean(0) - sil.mean(0), sd * np.sqrt(1 / n + 1 / k)
    half = stats.t.ppf(0.95, df) * se
    return g, g - half, g + half, stats.t.cdf(g / se, df)


def lowest_p(n_med, n_sil):
    """The smallest p that relabelling can give. With equal numbers every split counts twice, once each way round."""
    return (2 if n_med == n_sil else 1) / comb(n_med + n_sil, n_sil)


def sittings_needed(n_med, n_sil):
    """Fewest further sittings, and how many of them silent, before a perfect split could reach the bar."""
    for more in range(100):
        fits = [s for s in range(more + 1) if n_sil + s and lowest_p(n_med + more - s, n_sil + s) <= BAR]
        if fits:
            return more, fits[0]
    raise ValueError("BAR is out of reach")


def relabel(change, silent):
    """p for the average gap over all measures, and for each measure against the largest gap luck gives any of them."""
    n, k = len(silent), int(silent.sum())
    if comb(n, k) <= MAX_ORDERS:
        ways = np.zeros((comb(n, k), n))
        for row, idx in zip(ways, combinations(range(n), k)):
            row[list(idx)] = 1
    else:  # too many to try: the real one and a random draw
        rng = np.random.default_rng(0)
        ways = np.array([silent] + [rng.permutation(silent) for _ in range(MAX_ORDERS - 1)], float)
    ways = np.vstack([silent.astype(float), ways])  # the real labels first, to read off; not counted twice below
    x = change - change.mean(0)
    sil = ways @ x / k
    med = (x.sum(0) - ways @ x) / (n - k)
    inside = np.maximum((x ** 2).sum(0) - k * sil ** 2 - (n - k) * med ** 2, 1e-12)
    size = np.abs(med - sil) / np.sqrt(inside / (n - 2) * (1 / k + 1 / (n - k)))
    average, largest = size.mean(1), size.max(1)
    together = (average[1:] >= average[0] - 1e-9).mean()
    single = np.array([(largest[1:] >= v - 1e-9).mean() for v in size[0]])
    return float(together), single


def day_trend(values):
    """Rank correlation of each measure with the date, with p over every order, corrected for all measures."""
    n = len(values)
    ranks = stats.rankdata(values, axis=0) - (n + 1) / 2
    order = np.arange(n) - (n - 1) / 2
    scale = np.sqrt((ranks ** 2).sum(0) * (order ** 2).sum())
    if factorial(n) <= MAX_ORDERS:
        orders = np.array(list(permutations(order)))
    else:
        rng = np.random.default_rng(0)
        orders = np.array([order] + [rng.permutation(order) for _ in range(MAX_ORDERS - 1)])
    rho = order @ ranks / scale
    biggest = np.abs(orders @ ranks / scale).max(1)
    return rho, np.array([(biggest >= abs(v) - 1e-9).mean() for v in rho])


def planted_rises(digests, silent):
    """For each planted rise in alpha: is it caught, that is, larger than the 90% range leaves to luck?"""
    i = list(MEASURES).index("alpha")
    plain = changes(digests)["meditation"][:, i]
    out = {}
    for times in PLANTED:
        v = changes(digests, times)["meditation"][:, i]
        g, lo, _, _ = gap(v[~silent], v[silent])
        out[times] = bool(g - gap(plain[~silent], plain[silent])[0] > g - lo)
    return out


def verdict(p, lowest):
    """seen: at or under the bar. early: too few days for any p to get there. none: enough days, no difference."""
    return "seen" if p <= BAR else "early" if lowest > BAR else "none"


def checks(digests):
    """The verdicts the Journey page shows. None until there are 4 sittings with both kinds among them."""
    digests = [d for d in digests if d]
    silent = np.array([d["kind"] == "silent" for d in digests], bool)
    n, n_sil = len(digests), int(silent.sum())
    if n < 4 or not 0 < n_sil < n:
        return None
    together, single = relabel(np.hstack(list(changes(digests).values())), silent)
    lowest = lowest_p(n - n_sil, n_sil)
    r = J.r
    asked = {}
    for q, p in zip(QUESTIONS, single.reshape(len(QUESTIONS), -1)):
        best = int(np.argmin(p))
        asked[q] = {"p": r(p[best]), "lowest": r(lowest), "measure": list(MEASURES)[best], "verdict": verdict(p[best], lowest)}
    sittings, of_silent = sittings_needed(n - n_sil, n_sil)

    rises = planted_rises(digests, silent)
    caught = min((t for t in PLANTED if all(rises[u] for u in PLANTED if u >= t)), default=None)
    missed = max((t for t in PLANTED if caught is None or t < caught), default=None)

    ranks = np.array([d["end_rank"] for d in digests])
    med = ranks[~silent]
    end_p = float(stats.irwinhall(len(med)).cdf(med.sum()))  # the sum of that many uniform ranks
    ahead = relabel(ranks[:, None], silent)[0] <= BAR and med.mean() < ranks[silent].mean()
    if end_p > BAR:
        end = "none"
    else:  # the end shows, but the cue is spoken on silent days too, so it must show more than there
        end = "seen" if ahead else "early" if lowest > BAR else "none"

    before = np.array([d["means"]["1"]["before"] for d in digests])
    _, drift_p = day_trend(before)
    d = int(np.argmin(drift_p))
    return {
        "bar": BAR,
        "measures": len(MEASURES),
        "more_sittings": sittings,
        "more_silent": of_silent,
        **asked,
        "together": {"p": r(together), "lowest": r(lowest), "verdict": verdict(together, lowest)},
        "planted": {"caught": caught, "missed": missed, "sharp": SHARP,
                    "verdict": "seen" if caught is not None and caught <= SHARP else "early"},
        "end": {"rank": r(med.mean(), 2), "rank_silent": r(ranks[silent].mean(), 2), "p": r(end_p), "verdict": end},
        "drift": {"p": r(drift_p[d]), "measure": list(MEASURES)[d], "first": r(before[0, d], 2), "last": r(before[-1, d], 2),
                  "verdict": verdict(drift_p[d], 2 / factorial(n))},
    }


def show(v, unit):
    if unit == "%":  # powers are kept as logs
        return f"{100 * (np.exp(v) - 1):+.0f}%"
    return f"{v:+.2f}{unit}"


def report(digests, silent):
    names = list(MEASURES)
    change = changes(digests)

    print("What every sitting does (days moving the same way)\n")
    print(f"   {'':34s}" + "".join(f"{q:>18s}" for q in QUESTIONS))
    for i, name in enumerate(names):
        label, unit = MEASURES[name]
        cells = []
        for q in QUESTIONS:
            v = change[q][:, i]
            same = max((v > 0).sum(), (v < 0).sum())
            cells.append(f"{show(v.mean(), unit):>10s} {same:>3d}/{len(v)}")
        print(f"   {label:34s}" + "".join(f"{c:>18s}" for c in cells))

    c = checks(digests)
    if c is None:
        print("\nThe checks need at least 4 sittings, with both kinds of day among them.")
        return

    ps = relabel(np.hstack(list(change.values())), silent)[1].reshape(len(QUESTIONS), -1)
    for (q, asks), p in zip(QUESTIONS.items(), ps):
        g, lo, hi, lean = gap(change[q][~silent], change[q][silent])
        print(f"\n{asks[0].upper()}{asks[1:]}: average, days that rise, lowest to highest; then meditation days minus silent days\n")
        print(f"   {'':34s}{'meditation days':>40s}{'silent days':>40s}{'gap':>10s}{'90% range':>22s}   {'lean':12s}{'p':>6s}")
        for i, name in enumerate(names):
            label, unit = MEASURES[name]
            cells = [f"{show(v.mean(), unit)} {(v > 0).sum()}/{len(v)} ({show(v.min(), unit)} to {show(v.max(), unit)})"
                     for v in (change[q][~silent, i], change[q][silent, i])]
            sure = max(lean[i], 1 - lean[i])
            side = f"{sure:.0%} {'higher' if lean[i] > 0.5 else 'lower'}"
            flag = "  <-" if sure >= LEAN else ""
            print(f"   {label:34s}{cells[0]:>40s}{cells[1]:>40s}{show(g[i], unit):>10s}"
                  f"{show(lo[i], unit) + ' to ' + show(hi[i], unit):>22s}   {side:12s}{p[i]:>6.2f}{flag}")
        flagged = int((np.maximum(lean, 1 - lean) >= LEAN).sum())
        print(f"   {flagged} of {len(names)} flagged; luck alone flags about {2 * (1 - LEAN) * len(names):.0f}.")
    print("\n   Lean: how sure the side of the gap is; 50% is a coin toss.")
    print("   p: the share of labellings in which luck gives some measure, in any question, a gap as large as this one.")

    def rise(v):
        return "none" if v is None else f"+{100 * (v - 1):.0f}%"

    t, pl, e, d = (c[k] for k in ("together", "planted", "end", "drift"))
    print(f"\nThe checks, against a bar of p = {BAR}\n")
    for q in QUESTIONS:
        s = c[q]
        print(f"   1. {q:12s} {s['verdict']:6s} p = {s['p']} for the closest: {MEASURES[s['measure']][0]}; the lowest these days allow is {s['lowest']}")
    print(f"   2. together     {t['verdict']:6s} p = {t['p']}; the lowest these days allow is {t['lowest']}")
    print(f"   3. planted      {pl['verdict']:6s} smallest rise in alpha caught {rise(pl['caught'])}, largest missed {rise(pl['missed'])}")
    print(f"   4. the end      {e['verdict']:6s} p = {e['p']}; the true end ranks {e['rank']:.0%} of the way down, {e['rank_silent']:.0%} on silent days")
    print(f"   5. day to day   {d['verdict']:6s} p = {d['p']} for {MEASURES[d['measure']][0]}, {d['first']} on the first day, {d['last']} on the last")
    if c["more_sittings"]:
        print(f"\n   1 and 2 can't reach the bar before {c['more_sittings']} more sittings, {c['more_silent']} of them silent.")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--raw", type=Path, default=Path("data/raw"))
    parser.add_argument("--skip", nargs="*", default=[], metavar="DATE", help="days to leave out")
    args = parser.parse_args()

    digests = []
    for path in J.recordings(args.raw):
        day = J.session_date(path)
        if day in args.skip:
            continue
        d = digest_file(path, J.summarise(path))
        if d is None:
            print(f"{day}: left out, its eye edges were not found or a block has no clean EEG")
            continue
        digests.append(d)
    silent = np.array([d["kind"] == "silent" for d in digests], bool)
    print(f"{len(digests)} sittings: {(~silent).sum()} meditation, {silent.sum()} silent\n")
    report(digests, silent)


if __name__ == "__main__":
    main()
