# Preprocessing and quality checks

[`scripts/preprocess.py`](../scripts/preprocess.py) takes one Chords-Web CSV from `data/raw/`, converts it to EDF and runs the standard checks on it. It needs only [uv](https://docs.astral.sh/uv/), which installs the script's own dependencies on first run:

```bash
uv run scripts/preprocess.py data/raw/2026-12-09.csv
```

It prints a summary and writes four files to `data/processed/`:

| File | What |
|---|---|
| `<date>_raw.edf` | The recording as EDF+, with lost samples filled in and every problem marked as an annotation |
| `<date>_filtered.edf` | The same, band-passed 1 to 40 Hz: the copy to analyse |
| `<date>_qc.json` | Every check below, with its numbers |
| `<date>_qc.png` | Per channel: amplitude over time, a spectrogram and the spectrum |

EDF is the most widely read EEG format. MNE-Python, EEGLAB and EDFbrowser all open it, and EEG-BIDS accepts it as raw data.

## The approach: change little, check a lot

Delorme (2023) ran the same datasets through the usual automated pipelines of EEGLAB, FieldTrip, MNE and Brainstorm. High-pass filtering and bad-channel interpolation were the only automated steps that helped. The rest made no difference or made things worse, re-referencing among them. So the script leaves the signal alone apart from one filter, and spends its effort on checks and marks.

Three channels also rule out much of the standard toolbox:

- **ICA** splits a recording into as many components as there are channels: three here, too few to separate eyes, muscle and brain.
- **Average reference** and **interpolating a bad channel** both need many electrodes around the head.
- **PREP's correlation and RANSAC checks** judge each channel by how well the others predict it (Bigdely-Shamlo et al., 2015). With three channels, that comparison has no basis.

## What the script does

### 1. Read the CSV and convert to counts

Chords-Web saves each sample as the filtered ADC count × 2/4096 ([filters.tsx](https://github.com/upsidedownlabs/Chords-Web/blob/main/src/components/filters.tsx)). The script multiplies by 2048 to get ADC counts back. There is no conversion to microvolts: Upside Down Labs publishes no amplifier gain or ADC reference for the NPG Lite. So every threshold below is either in counts or relative to the channel itself, never a fixed µV rule such as the common ±100 µV.

### 2. Put lost samples back

The board numbers samples 0 to 255 and starts over. A jump of k in that counter means k − 1 samples were lost over Bluetooth. The script fills each gap with a straight line and marks it `BAD_lost_samples`. That way the timeline still matches the clock and the block timings. A loss of 256 samples or more can't be seen, because the counter comes back to the same value. The protocol excludes a session that loses more than 5%.

### 3. Mark the start-up transient

Chords-Web's always-on high-pass filter starts from rest, so the first seconds of every file swing while it settles. The first 2 s are marked `BAD_startup`. In [the source](https://github.com/upsidedownlabs/Chords-Web/blob/main/src/components/filters.tsx) the filter's coefficients are those of a 0.1 Hz high-pass, though the docs say 1 Hz.

### 4. Detect filters that were on while recording

The protocol records with every optional Chords-Web filter off, because filters that were on get saved into the file. If the power at 50 Hz is less than a tenth of its neighbours', the 50 Hz notch was on. Real EEG has no hole there.

### 5. Filter a copy, 1 to 40 Hz

The filtered EDF uses MNE's default band-pass, a zero-phase FIR filter, which follows the guidance in Widmann et al. (2015) and de Cheveigné & Nelken (2019). The 1 Hz high-pass removes slow drift. At 40 Hz the low-pass's transition band ends near 50 Hz, so mains and its harmonics are gone without a separate notch. So is most muscle noise, which dominates scalp EEG above 20 Hz (Whitham et al., 2007). The raw EDF keeps the signal unfiltered for any other choice later.

### 6. Check each channel

| Check | How | Flag |
|---|---|---|
| Flat | Robust SD (1.4826 × the median absolute deviation) of the whole channel | Under 2 counts: the signal moves by a couple of ADC steps, so probably nothing is connected |
| Flat seconds | Share of 1 s windows with SD under 2 counts | Over 10% |
| Amplitude drift | Typical 1 s SD in the last third ÷ the first third | Over 3× either way: the electrode contact likely changed |
| High-frequency noise | PREP's ratio: spread of the signal above 50 Hz ÷ spread below 50 Hz | None yet. PREP flags a channel that stands out from the others; with three channels, compare it across sessions instead |
| Interference peaks | Narrow peaks more than 5× above the spectrum around them | Any: mains or another electrical source |
| Alpha | The peak frequency in 7 to 13 Hz, and alpha's share of the power in 1 to 40 Hz | None: a sanity check. With eyes closed, a working channel shows an alpha rhythm (Barry et al., 2007) |

### 7. Mark bad stretches

- **`BAD_amplitude <channel>`:** 1 s windows of the filtered signal whose peak-to-peak is more than 6 robust SDs above that channel's typical window. This catches blinks, movement and cable knocks. The threshold is relative to the channel because there are no microvolts to set an absolute one.
- **`BAD_muscle`:** MNE's `annotate_muscle_zscore`, which looks for bursts in the 110 to 140 Hz band, where muscle activity stands out ([MNE docs](https://mne.tools/stable/generated/mne.preprocessing.annotate_muscle_zscore.html)). It uses MNE's default threshold of z = 4. The protocol's jaw clenches should show up here as markers.

Flat channels are left out of both, and the summary gives the share of each channel marked bad.

## Changing a threshold

Every threshold is a named constant at the top of the script. The protocol fixes its exclusion rules before any analysis. Thresholds here follow the same rule: a change goes in the protocol's change log, and every session is rerun.

## References

- Bigdely-Shamlo, N. et al. (2015). The PREP pipeline: standardized preprocessing for large-scale EEG analysis. *Frontiers in Neuroinformatics* 9, 16. [doi:10.3389/fninf.2015.00016](https://doi.org/10.3389/fninf.2015.00016)
- Barry, R. J. et al. (2007). EEG differences between eyes-closed and eyes-open resting conditions. *Clinical Neurophysiology* 118, 2765–2773. [doi:10.1016/j.clinph.2007.07.028](https://doi.org/10.1016/j.clinph.2007.07.028)
- de Cheveigné, A. & Nelken, I. (2019). Filters: when, why, and how (not) to use them. *Neuron* 102, 280–293. [doi:10.1016/j.neuron.2019.02.039](https://doi.org/10.1016/j.neuron.2019.02.039)
- Delorme, A. (2023). EEG is better left alone. *Scientific Reports* 13, 2372. [doi:10.1038/s41598-023-27528-0](https://doi.org/10.1038/s41598-023-27528-0)
- Whitham, E. M. et al. (2007). Scalp electrical recording during paralysis: quantitative evidence that EEG frequencies above 20 Hz are contaminated by EMG. *Clinical Neurophysiology* 118, 1877–1888. [doi:10.1016/j.clinph.2007.04.027](https://doi.org/10.1016/j.clinph.2007.04.027)
- Widmann, A., Schröger, E. & Maess, B. (2015). Digital filter design for electrophysiological data – a practical approach. *Journal of Neuroscience Methods* 250, 34–46. [doi:10.1016/j.jneumeth.2014.08.002](https://doi.org/10.1016/j.jneumeth.2014.08.002)
