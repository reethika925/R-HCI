// Scripted reading simulations with known ground truth.
//
// Synthetic readers read a scrolling multi-paragraph page laid out like the
// app's reader column. Some paragraphs are "difficult" (reading slows 1.8-3x
// and lines are reread); some normal paragraphs are read carefully but
// without difficulty (1.2-1.5x), which is the main source of false triggers.
// Gaze is corrupted with webcam-like error whose magnitude and sample rate
// are drawn from the WebQAmGaze participants (eval/results/webqamgaze-noise.json,
// produced by npm run eval:webqamgaze), plus slow drift and dropouts.
//
// Run: npm run eval:simulate  [--sessions 200] [--seed 1] [--export-session path]

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AttentionEngine, DEFAULT_OPTIONS } from "../public/attention.js";
import { args, fixed, mean, pct, rng, scoreOffers, table, writeJSON, writeText } from "./lib.mjs";

const options = args({ sessions: 200, seed: 1, out: "eval/results", "export-session": "" });
const noisePath = join(options.out, "webqamgaze-noise.json");
const noise = existsSync(noisePath)
  ? JSON.parse(readFileSync(noisePath, "utf8"))
  : { validationErrorSamples: [40, 60, 83, 110, 160], sampleRateSamples: [15, 22, 29, 30, 30], source: "fallback defaults (run eval:webqamgaze first)" };

const VIEWPORT = { width: 1280, height: 720 };
const COLUMN = { left: 270, width: 740, lineHeight: 35, wordsPerLine: 12, top: 170, gap: 34, padY: 5 };

function makePage(random) {
  const paragraphs = [];
  let y = COLUMN.top;
  const count = 8;
  for (let index = 0; index < count; index += 1) {
    const words = 40 + Math.floor(random() * 70);
    const lines = Math.ceil(words / COLUMN.wordsPerLine);
    const top = y;
    const bottom = top + lines * COLUMN.lineHeight + COLUMN.padY * 2;
    paragraphs.push({ id: String(index + 1), left: COLUMN.left - 20, right: COLUMN.left + COLUMN.width, top, bottom, words, lines });
    y = bottom + COLUMN.gap;
  }
  return { paragraphs, height: y + 200 };
}

// Produce the reader's true eye movements: [{t, x, y, region}] in document px, plus scroll events.
function readPage(page, reader, random) {
  const fixations = [];
  const scrolls = [];
  let t = 0;
  let scrollY = 0;
  const ensureVisible = (lineY) => {
    if (lineY - scrollY > VIEWPORT.height * 0.7 || lineY - scrollY < VIEWPORT.height * 0.1) {
      const target = Math.max(0, Math.min(lineY - VIEWPORT.height * 0.25, page.height - VIEWPORT.height));
      const start = scrollY;
      for (let step = 1; step <= 12; step += 1) {
        scrollY = start + ((target - start) * step) / 12;
        scrolls.push([t, scrollY]);
        t += 25;
      }
      t += 200; // re-find the line
    }
  };
  for (const paragraph of page.paragraphs) {
    const factor = reader.factor.get(paragraph.id);
    const difficult = reader.difficult.has(paragraph.id);
    for (let line = 0; line < paragraph.lines; line += 1) {
      const lineY = paragraph.top + COLUMN.padY + line * COLUMN.lineHeight + COLUMN.lineHeight / 2;
      ensureVisible(lineY);
      const wordsInLine = Math.min(COLUMN.wordsPerLine, paragraph.words - line * COLUMN.wordsPerLine);
      const readLine = (y) => {
        for (let word = 0; word < wordsInLine; word += 1) {
          const duration = Math.max(80, reader.msPerWord * factor * (1 + 0.35 * random.normal()));
          const x = COLUMN.left + ((word + 0.5) / COLUMN.wordsPerLine) * COLUMN.width;
          fixations.push({ t, x, y, duration, region: paragraph.id, scrollY });
          t += duration;
        }
      };
      readLine(lineY);
      if (difficult && line > 0 && random() < 0.35) readLine(lineY - COLUMN.lineHeight); // regression to previous line
      if (random() < 0.01) { fixations.push({ t, x: null, y: null, duration: 1000 + random() * 2000, region: null, scrollY }); t = fixations.at(-1).t + fixations.at(-1).duration; }
    }
  }
  return { fixations, scrolls, endT: t };
}

function makeReader(page, random) {
  const ids = page.paragraphs.map((p) => p.id);
  const difficult = new Set();
  while (difficult.size < 2) difficult.add(random.pick(ids));
  const factor = new Map();
  for (const id of ids) {
    if (difficult.has(id)) factor.set(id, 1.8 + random() * 1.2);
    else if (random() < 0.15) factor.set(id, 1.2 + random() * 0.3); // careful, not confused
    else factor.set(id, Math.exp(0.12 * random.normal()));
  }
  return { msPerWord: 250 * Math.exp(0.25 * random.normal()), difficult, factor };
}

// Turn true fixations into a webcam sample stream.
function track(reading, errorPx, rateHz, random) {
  const samples = [];
  const step = 1000 / rateHz;
  const angle = random() * Math.PI * 2;
  let bias = { x: Math.cos(angle) * errorPx * 0.7, y: Math.sin(angle) * errorPx * 0.7 };
  const jitter = errorPx * 0.5;
  let index = 0;
  let scrollIndex = 0;
  let scrollY = 0;
  for (let t = 0; t < reading.endT; t += step * (0.8 + 0.4 * random())) {
    while (index + 1 < reading.fixations.length && reading.fixations[index + 1].t <= t) index += 1;
    while (scrollIndex < reading.scrolls.length && reading.scrolls[scrollIndex][0] <= t) scrollY = reading.scrolls[scrollIndex++][1];
    const fixation = reading.fixations[index];
    bias = { x: bias.x + random.normal() * 0.2, y: bias.y + random.normal() * 0.2 }; // slow drift
    if (fixation.x === null || random() < 0.03) { samples.push({ t, x: null, y: null, truth: fixation.region, scrollY }); continue; }
    const vx = fixation.x + bias.x + random.normal() * jitter;
    const vy = fixation.y - scrollY + bias.y + random.normal() * jitter; // viewport coordinates
    samples.push({ t, x: vx, y: vy, truth: fixation.region, scrollY });
  }
  return samples;
}

function simulateSession(seed, errorScale, engineOptions) {
  const random = rng(seed);
  const page = makePage(random);
  const reader = makeReader(page, random);
  const reading = readPage(page, reader, random);
  const errorPx = random.pick(noise.validationErrorSamples) * errorScale;
  const rateHz = Math.max(random.pick(noise.sampleRateSamples), 5);
  const samples = track(reading, errorPx, rateHz, random);
  const engine = new AttentionEngine(page.paragraphs, engineOptions);
  const entered = new Map();
  for (const f of reading.fixations) if (f.region && !entered.has(f.region)) entered.set(f.region, f.t);
  const offers = [];
  let correct = 0, labelled = 0;
  let scrollIndex = 0;
  for (const sample of samples) {
    while (scrollIndex < reading.scrolls.length && reading.scrolls[scrollIndex][0] <= sample.t) engine.scroll(reading.scrolls[scrollIndex++][0]);
    for (const event of engine.push(sample.t, sample.x, sample.y === null ? null : sample.y + sample.scrollY)) {
      if (event.type === "offer") offers.push({ region: event.region, t: event.t, latencyMs: event.t - (entered.get(event.region) ?? event.t), signals: event.signals });
    }
    if (sample.truth) { labelled += 1; if (engine.current === sample.truth) correct += 1; }
  }
  return { page, reader, reading, samples, offers, errorPx, rateHz, accuracy: correct / labelled, minutes: reading.endT / 60000 };
}

const conditions = [
  { label: "perfect tracker", scale: 0 },
  { label: "0.5× WebQAmGaze error", scale: 0.5 },
  { label: "1× WebQAmGaze error", scale: 1 },
  { label: "1.5× WebQAmGaze error", scale: 1.5 },
  { label: "2× WebQAmGaze error", scale: 2 },
];
const rules = [
  { label: "full rule (dwell + pause + pace)", options: {} },
  { label: "no pace normalisation (dwell ≥ 15 s + pause)", options: { paceRatio: 0, minDwellMs: 15000 } },
  { label: "no pause signal", options: { pauseMs: 0 } },
  { label: "pace ≥ 1.3×", options: { paceRatio: 1.3 } },
  { label: "pace ≥ 2.0×", options: { paceRatio: 2.0 } },
];

const results = [];
for (const condition of conditions) {
  for (const rule of rules) {
    if (condition.scale !== 1 && rule !== rules[0]) continue; // ablations at realistic noise only
    const sessions = [];
    for (let index = 0; index < options.sessions; index += 1) sessions.push(simulateSession(options.seed * 100000 + index, condition.scale, rule.options));
    const score = scoreOffers(sessions.map((s) => ({ offers: s.offers, targets: s.reader.difficult, minutes: s.minutes })));
    results.push({ condition: condition.label, rule: rule.label, sessions: sessions.length, regionAccuracy: mean(sessions.map((s) => s.accuracy)), meanErrorPx: mean(sessions.map((s) => s.errorPx)), ...score });
  }
}

if (options["export-session"]) {
  // A recording in the same format the browser saves, for testing eval/replay-session.mjs.
  const s = simulateSession(options.seed, 1, {});
  const session = {
    version: 1, simulated: true, startedAt: new Date().toISOString(), tracker: "simulated",
    viewport: VIEWPORT, engineOptions: DEFAULT_OPTIONS, text: { title: "Simulated reading", source: "eval/simulate.mjs" },
    layouts: [{ t: 0, viewport: VIEWPORT, regions: s.page.paragraphs.map(({ id, left, right, top, bottom, words }) => ({ id, left, right, top, bottom, words })) }],
    samples: s.samples.map((p) => [Math.round(p.t), p.x === null ? null : Math.round(p.x), p.y === null ? null : Math.round(p.y), Math.round(p.scrollY)]),
    scrolls: s.reading.scrolls.map(([t, y]) => [Math.round(t), Math.round(y)]),
    events: s.offers.map((offer) => ({ type: "offer", t: Math.round(offer.t), region: offer.region })),
    groundTruth: { difficult: [...s.reader.difficult] },
  };
  writeJSON(options["export-session"], session);
  console.log(`Wrote simulated session to ${options["export-session"]}`);
}

writeJSON(join(options.out, "simulation.json"), { generatedAt: new Date().toISOString(), noiseSource: noise.source, sessionsPerCondition: options.sessions, seed: options.seed, results });
const md = `## Scripted simulation

${options.sessions} simulated sessions per row (seed ${options.seed}). Each reads 8 paragraphs (40–110 words) on a scrolling page; 2 are difficult (1.8–3× slower with rereading), and ~15% of the rest are read carefully (1.2–1.5×) without difficulty. Webcam error and sample rate are drawn per session from ${noise.source}.

### Noise sensitivity (full rule)

${table(["Tracker", "Mean error", "Region accuracy", "Precision", "Recall", "F1", "False offers / min", "Median time to offer"], results.filter((r) => r.rule === rules[0].label).map((r) => [r.condition, `${fixed(r.meanErrorPx, 0)} px`, pct(r.regionAccuracy), pct(r.precision), pct(r.recall), fixed(r.f1), fixed(r.falsePerMinute), `${fixed(r.latencyMedianMs / 1000, 1)} s`]))}

### Ablations (1× WebQAmGaze error)

${table(["Rule", "Precision", "Recall", "F1", "False offers / min", "Median time to offer"], results.filter((r) => r.condition === "1× WebQAmGaze error").map((r) => [r.rule, pct(r.precision), pct(r.recall), fixed(r.f1), fixed(r.falsePerMinute), `${fixed(r.latencyMedianMs / 1000, 1)} s`]))}

Time to offer is measured from the reader's first entry into the difficult paragraph.
`;
writeText(join(options.out, "simulation.md"), md);
console.log(md);
