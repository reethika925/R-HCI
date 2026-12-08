## WebQAmGaze replay

224 participants (of 605 files) passed the dataset's own quality filters (languages EN/ES/DE); 1960 text trials with word boxes. Raw WebGazer samples (median 28.9 Hz, median validation error 83 px) were replayed through `public/attention.js` with default settings. 95% CIs bootstrap over participants.

### A. Region classification (NR trials, reading-order proxy)

| Regions | Trials | Classified | Exact match | Shuffled chance | Lift over chance | Paired t-test vs chance | Within ±1 | ±1 chance |
|---|---|---|---|---|---|---|---|---|
| 2 | 980 | 95.3% | 63.8% [62.5%, 65.1%] | 50.6% | 13.2% [11.9%, 14.5%] | t(195) = 18.69, p < .001, d = 1.33 | 100.0% | 100.0% |
| 3 | 980 | 95.1% | 46.3% [44.9%, 47.6%] | 34.2% | 12.0% [10.7%, 13.4%] | t(195) = 16.53, p < .001, d = 1.18 | 89.6% | 81.1% |
| 4 | 967 | 95.1% | 36.1% [34.8%, 37.3%] | 25.6% | 10.5% [9.2%, 11.7%] | t(195) = 15.45, p < .001, d = 1.10 | 77.1% | 64.6% |
| lines | 980 | 94.2% | 17.0% [16.2%, 17.7%] | 11.9% | 5.1% [4.4%, 5.8%] | t(195) = 13.08, p < .001, d = 0.93 | 44.8% | 33.4% |

Time vs. vertical gaze position (Spearman ρ, 974 trials): median 0.41, positive in 86.2% of trials.

### B. Does dwell find the region the reader was looking for? (XQuAD texts, 3 bands)

| Condition | Trials | Answer band has most dwell | Chance | Dwell lift on answer band |
|---|---|---|---|---|
| Information seeking (question first) | 958 | 47.5% [43.9%, 51.1%] | 33.3% | 1.14× [1.09, 1.18] |
| Normal reading (question after) | 781 | 39.9% [36.4%, 43.4%] | 33.3% | 1.04× [1.00, 1.09] |

Paired t-test, IS vs NR within the 196 participants who did both: answer band most-dwelt t(195) = 2.80, p = .006, d = 0.20; dwell lift t(195) = 2.76, p = .006, d = 0.20.

### C. Trigger logic (IS trials: hit = offer on the answer band)

| Rule | Offers | Precision | Recall (trials) | False offers / min | Median time to hit | NR offers / min |
|---|---|---|---|---|---|---|
| pace ≥ 1× (+dwell, pause) | 391 | 43.7% | 17.4% | 0.56 | 21.6 s | 1.49 |
| pace ≥ 1.3× (+dwell, pause) | 249 | 44.2% | 11.2% | 0.35 | 24.6 s | 0.88 |
| pace ≥ 1.6× (+dwell, pause) | 166 | 45.8% | 7.8% | 0.23 | 24.3 s | 0.50 |
| pace ≥ 2× (+dwell, pause) | 107 | 39.3% | 4.3% | 0.17 | 26.8 s | 0.27 |
| pace ≥ 2.5× (+dwell, pause) | 72 | 34.7% | 2.6% | 0.12 | 36.4 s | 0.13 |
| dwell-only ≥ 3s | 1181 | 41.9% | 50.5% | 1.74 | 9.7 s | 3.19 |
| dwell-only ≥ 5s | 897 | 43.3% | 39.6% | 1.29 | 13.6 s | 2.69 |
| dwell-only ≥ 8s | 582 | 44.2% | 26.2% | 0.83 | 18.7 s | 1.93 |

Chance precision with 3 bands is 33.3%. The answer band is a proxy for "the region the reader needed", not for confusion.
