# Reading Companion

A browser reading companion that estimates coarse, paragraph-level attention from a standard laptop webcam (WebGazer.js) and offers optional, dismissible LLM help (simplify, explain, define) when a paragraph seems to slow the reader down. Video is processed in the browser and never stored; only the paragraph the reader asks about is sent, and only to a local Ollama model.

## Run

```bash
ollama pull qwen2.5:7b     # once
npm start                  # http://localhost:3000
```

No `npm install` is needed. WebGazer and its face models are vendored in `public/vendor/` (`npm run vendor:webgazer` rebuilds them). Override the model with `OLLAMA_MODEL=qwen2.5:3b npm start`.

In the calibration dialog, pick a tracker:

| Tracker | Notes |
|---|---|
| **WebGazer** (default) | Runs in the browser, so it works on any OS. Click at least 9 dots while looking at them. |
| MediaPipe | The optional local Python service (`gaze_service.py`, macOS, needs `.venv-gaze` with OpenCV + MediaPipe). Often steadier than WebGazer. |
| Mouse as gaze | No camera. For demos and for testing the offer flow. |

Manual paragraph selection always works, with or without a camera.

## How attention is estimated

All of this logic is in `public/attention.js`. It has no DOM dependencies, so the browser and the offline evaluation run the same code.

1. **Region classification.** A 600 ms median filter smooths gaze, which is then mapped to the nearest paragraph within a 48 px margin. The engine only switches paragraph after the new one has held for several samples, and gaps of up to 800 ms (blinks, lost face) are tolerated.
2. **Signals.**
   - **Dwell:** total reading time in the paragraph, plus the length of the current visit.
   - **Pause:** time since the last scroll.
   - **Pace:** dwell ÷ (words × the reader's own ms-per-word). The ms-per-word figure is learned from paragraphs the reader moved past without needing help, starting from a prior of about 230 wpm.
3. **Trigger.** An offer appears only when all three agree. The defaults are a visit of at least 1.5 s, dwell of at least 3 s, no scroll for at least 1.5 s, and pace of at least 1.6×. There is a 6 s cooldown between offers.
   - A dismissed paragraph is offered again only if its pace ratio doubles.
   - An unanswered offer fades once the reader has moved on for 4 s.

## Evaluation

```bash
npm run data:webqamgaze    # sparse clone of WebQAmGaze (CC-BY 4.0, ~220 MB) into data/
npm run eval               # WebQAmGaze replay + scripted simulation -> eval/results/REPORT.md
npm run eval:latency       # LLM latency (needs npm start + Ollama running)
npm run eval:replay        # replay sessions recorded in the app (data/sessions/)
npm test                   # engine unit tests
```

| Script | What it tests |
|---|---|
| `eval/webqamgaze.mjs` | Replays raw WebGazer samples from 224 filtered participants (1,960 trials) against word bounding boxes. Covers region classification against a reading-order proxy, whether dwell finds the answer region in information-seeking trials, and trigger precision and recall. |
| `eval/simulate.mjs` | Scripted readers on a scrolling page with known difficult paragraphs. Webcam error and sample rate are drawn from the WebQAmGaze participants. Reports region accuracy, precision, recall, false offers per minute, time to offer, a noise sweep and ablations. |
| `eval/replay-session.mjs` | Replays real sessions recorded in the app, optionally with new thresholds. Reports accept/dismiss/ignore rates and LLM latency, and checks that replay reproduces the live offers. |
| `eval/latency.mjs` | Round-trip latency for each assistance mode. |

To record a study session, open **Study session**, tick **Record**, read, then click **Save session**. A session contains gaze coordinates, paragraph boxes, scrolls, offers, responses and latencies. It never contains video, and it is saved to `data/sessions/`, which git ignores.

### Results so far

See `eval/results/REPORT.md` for the full tables with confidence intervals.

- **Coarse regions are recoverable from real webcam data, but only coarsely.** On WebQAmGaze normal reading, the classified band matches the reading-order proxy 46% of the time with 3 bands, against 34% for time-shuffled chance. With 2 bands it is 64% against 51%. At line level the lift over chance falls to 5 points. Gaze moves down the page over time in 86% of trials (median ρ = 0.41).
- **Dwell tracks purposeful attention.** When readers know the question in advance, the band containing the answer gets the most dwell in 48% of trials (chance 33%; 40% when the question comes afterwards), and that band's dwell lift rises from 1.04× to 1.14×.
- **The trigger favours the right region on real data, but only modestly.** On information-seeking trials, offers land on the answer band 44–46% of the time (chance 33%). Recall is low at the default thresholds, because these short, fast trials rarely run past the reader's own pace.
- **In simulation, normalising for pace is what keeps false triggers down.** At WebQAmGaze-level error (~96 px), the full rule reaches 86% precision and 95% recall with 0.07 false offers per minute. Dwell alone falls to 33% precision and 0.97 false offers per minute. Accuracy degrades steadily as error grows: at 2× error (~190 px), region accuracy is 73% and F1 is 0.78.
- **Latency.** The trigger fires about 34 s into a difficult paragraph, a cost of requiring the reader to be slower than their own pace. LLM replies from local qwen2.5:7b take 2.4–4.2 s median, depending on the mode.

### Limitations

- WebQAmGaze has no labels for confusion. The reading-order proxy and the answer region stand in for ground truth, so the region-classification figures understate true accuracy.
- WebQAmGaze texts fit on one screen, so the scroll and pause signals are only tested in simulation. There they add nothing, because simulated readers scroll only between lines. Testing them needs real recorded sessions.
- The simulated reading behaviour is a model. Real-user sessions recorded in the app are the next step.

## Privacy

- Webcam frames are processed in the browser (WebGazer) or by the local Python service (MediaPipe). Neither stores them.
- WebGazer runs with `saveDataAcrossSessions(false)`, so nothing goes to localStorage or IndexedDB.
- The MediaPipe calibration preview needs a random per-run token and stops once calibration finishes.
- Assistance requests contain only the selected paragraph and go only to `http://127.0.0.1:11434`.

## Licences

WebGazer.js is GPLv3 (LGPLv3 for small companies). See the header in `public/vendor/webgazer.js`. The face models are TF.js MediaPipe/BlazeFace models (Apache 2.0). WebQAmGaze is CC-BY 4.0 (Ribeiro et al., 2023, arXiv:2303.17876).
