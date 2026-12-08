## Scripted simulation

200 simulated sessions per row (seed 1). Each reads 8 paragraphs (40–110 words) on a scrolling page; 2 are difficult (1.8–3× slower with rereading), and ~15% of the rest are read carefully (1.2–1.5×) without difficulty. Webcam error and sample rate are drawn per session from WebQAmGaze participants passing the dataset's quality filters.

### Noise sensitivity (full rule)

| Tracker | Mean error | Region accuracy | Precision | Recall | F1 | False offers / min | Median time to offer |
|---|---|---|---|---|---|---|---|
| perfect tracker | 0 px | 98.8% | 90.6% | 98.8% | 0.94 | 0.05 | 31.8 s |
| 0.5× WebQAmGaze error | 48 px | 96.5% | 89.9% | 98.3% | 0.94 | 0.05 | 33.1 s |
| 1× WebQAmGaze error | 96 px | 89.9% | 86.3% | 94.5% | 0.90 | 0.07 | 33.7 s |
| 1.5× WebQAmGaze error | 145 px | 81.7% | 81.1% | 85.8% | 0.83 | 0.10 | 34.3 s |
| 2× WebQAmGaze error | 193 px | 73.3% | 75.5% | 80.8% | 0.78 | 0.13 | 34.9 s |

### Ablations (1× WebQAmGaze error)

| Rule | Precision | Recall | F1 | False offers / min | Median time to offer |
|---|---|---|---|---|---|
| full rule (dwell + pause + pace) | 86.3% | 94.5% | 0.90 | 0.07 | 33.7 s |
| no pace normalisation (dwell ≥ 15 s + pause) | 32.7% | 98.8% | 0.49 | 0.97 | 15.9 s |
| no pause signal | 85.9% | 94.5% | 0.90 | 0.07 | 33.7 s |
| pace ≥ 1.3× | 63.3% | 98.5% | 0.77 | 0.27 | 27.1 s |
| pace ≥ 2.0× | 96.6% | 78.5% | 0.87 | 0.01 | 42.5 s |

Time to offer is measured from the reader's first entry into the difficult paragraph.
