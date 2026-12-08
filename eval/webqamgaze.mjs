// Replays WebQAmGaze (Ribeiro et al., 2023) webcam eye-tracking data through
// the exact attention engine used in the browser (public/attention.js).
//
// Setup:   npm run data:webqamgaze    (sparse clone into data/webqamgaze)
// Run:     npm run eval:webqamgaze
//
// What is measured
//  A. Region classification. Text is split into K horizontal bands of lines
//     (K = 2, 3, 4) and single lines. In normal-reading (NR) trials readers
//     progress top to bottom, so the band expected at time t is the band
//     holding line floor(t / duration * lines). We report agreement between
//     the engine's classified region and that expectation, against a
//     time-shuffled baseline that keeps both marginals. This is a proxy
//     ground truth (rereading and early finishing violate it), so it
//     understates true accuracy; the gap above shuffled chance is the signal.
//  B. Attended-region identification. In information-seeking (IS) trials the
//     question is shown first, so readers should concentrate on the band that
//     contains the answer span. We compare how often that band receives the
//     most dwell, and its dwell lift (dwell share / word share), between IS
//     trials and NR trials of the same kind of text, where the question came
//     only afterwards.
//  C. Trigger logic. Offers on the answer band in IS trials count as hits,
//     offers elsewhere as false; NR offer rate is reported as the base rate.
//     Each participant's ms-per-word baseline comes from their own NR trials.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AttentionEngine, DEFAULT_OPTIONS } from "../public/attention.js";
import { args, bootstrapCI, ci, fixed, mean, median, pairedTTest, parseCSV, pct, pval, quantile, scoreOffers, spearman, table, writeJSON, writeText } from "./lib.mjs";

const options = args({ data: "data/webqamgaze/scripts", out: "eval/results", langs: "EN,ES,DE" });
const PRE = join(options.data, "pre_processed_data");
const TARGETS = join(options.data, "target_dataframes");
if (!existsSync(PRE) || !existsSync(TARGETS)) {
  console.error(`WebQAmGaze not found under ${options.data}. Run: npm run data:webqamgaze`);
  process.exit(1);
}
const langs = new Set(options.langs.split(","));

// ---------- participants (filters from the dataset's own loading notebook) ----------
const participants = [];
let seen = 0;
for (const file of readdirSync(PRE).filter((name) => name.endsWith(".json"))) {
  seen += 1;
  const p = JSON.parse(readFileSync(join(PRE, file), "utf8"));
  const keep = !String(p.worker_id).includes("link") && langs.has(p.set_language) && p.approved_flag > 0 && p.fixation_error === false
    && p.target_error === false && p.webgazer_sample_rate > 10 && p.avg_roi_last_val > 0 && p.screen_x > 1110 && p.screen_y > 615;
  if (!keep) continue;
  try {
    p.raw = JSON.parse(p.webgazer_raw_data);
  } catch { continue; }
  delete p.webgazer_raw_data;
  delete p.webgazer_filtered_data;
  p.id = `P${participants.length + 1}`; // never report worker ids
  delete p.worker_id;
  participants.push(p);
}

// ---------- layouts from word bounding boxes (1280x720 render) ----------
const layoutCache = new Map();
function layoutsForSet(set) {
  if (layoutCache.has(set)) return layoutCache.get(set);
  const path = join(TARGETS, `target_dataframe_${set}.csv`);
  const texts = new Map();
  if (existsSync(path)) {
    for (const row of parseCSV(readFileSync(path, "utf8"))) {
      const entry = texts.get(row.text_name) || { words: [], spans: new Map() };
      const box = { x: Number(row.x), y: Number(row.y), w: Number(row.width), h: Number(row.height) };
      if (Number(row.is_word) > 0 || row.is_word === "True") entry.words.push(box);
      else entry.spans.set(row.target_name, box);
      texts.set(row.text_name, entry);
    }
    for (const entry of texts.values()) entry.lines = groupLines(entry.words);
  }
  layoutCache.set(set, texts);
  return texts;
}

function groupLines(words) {
  const sorted = [...words].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];
  for (const word of sorted) {
    const line = lines.at(-1);
    if (line && Math.abs(word.y - line.y) < word.h / 2) line.words.push(word);
    else lines.push({ y: word.y, words: [word] });
  }
  return lines.map((line) => ({
    words: line.words.length,
    left: Math.min(...line.words.map((w) => w.x)),
    right: Math.max(...line.words.map((w) => w.x + w.w)),
    top: Math.min(...line.words.map((w) => w.y)),
    bottom: Math.max(...line.words.map((w) => w.y + w.h)),
  }));
}

// Group lines into k contiguous bands (k = "line" keeps every line).
function bands(lines, k) {
  const count = k === "line" ? lines.length : k;
  if (lines.length < count) return null;
  const groups = Array.from({ length: count }, () => []);
  lines.forEach((line, index) => groups[Math.floor((index * count) / lines.length)].push(line));
  const regions = groups.map((group, index) => ({
    id: String(index),
    left: Math.min(...group.map((l) => l.left)),
    right: Math.max(...group.map((l) => l.right)),
    top: Math.min(...group.map((l) => l.top)),
    bottom: Math.max(...group.map((l) => l.bottom)),
    words: group.reduce((total, l) => total + l.words, 0),
  }));
  const lineToBand = lines.map((_, index) => Math.floor((index * count) / lines.length));
  return { regions, lineToBand };
}

function bandOfBox(regions, box) {
  const cy = box.y + box.h / 2;
  let best = null, distance = Infinity;
  for (const region of regions) {
    const d = cy < region.top ? region.top - cy : cy > region.bottom ? cy - region.bottom : 0;
    if (d < distance) { best = region.id; distance = d; }
  }
  return best;
}

// ---------- trials ----------
function trialsOf(p) {
  const out = [];
  const texts = layoutsForSet(p.set_name);
  // Raw coordinates are in the participant's screen space; the stimulus was a
  // 1280x720 area centred on screen (offset verified against the dataset's
  // own filtered data, within ~3px).
  const ox = (p.screen_x - 1280) / 2;
  const oy = (p.screen_y - 720) / 2 - 3;
  for (let n = 0; p[`trial_${n}_name`]; n += 1) {
    const name = p[`trial_${n}_name`];
    const text = texts.get(name);
    const raw = p.raw[name];
    if (!text || !raw || raw.length < 20 || text.lines.length < 2) continue;
    const question = String(p[`question_${n}_name`] || "").replace(/^q_after_/, "");
    out.push({
      participant: p.id,
      name,
      kind: name.startsWith("meco_") ? "meco" : "xquad",
      condition: p[`trial_${n}_condition`],
      durationMs: Number(p[`trial_${n}_time`]),
      words: text.words.length,
      lines: text.lines,
      answer: text.spans.get(question) || null,
      samples: raw.map(([x, y, t]) => [t, x - ox, y - oy]).sort((a, b) => a[0] - b[0]),
    });
  }
  return out;
}

const trials = participants.flatMap(trialsOf);
const byParticipant = (list) => {
  const map = new Map();
  for (const item of list) map.set(item.participant, [...(map.get(item.participant) || []), item]);
  return [...map.values()];
};

function run(trial, regions, engineOptions = {}) {
  const engine = new AttentionEngine(regions, engineOptions);
  engine.scroll(0); // the page appears at trial start
  const classified = [];
  const offers = [];
  for (const [t, x, y] of trial.samples) {
    for (const event of engine.push(t, x, y)) if (event.type === "offer") offers.push({ region: event.region, t, latencyMs: t });
    classified.push([t, engine.current]);
  }
  return { engine, classified, offers };
}

// ---------- A. region classification ----------
const granularities = [2, 3, 4, "line"];
const nrTrials = trials.filter((trial) => trial.condition === "nr");
const analysisA = [];
for (const k of granularities) {
  const perTrial = [];
  for (const trial of nrTrials) {
    const layout = bands(trial.lines, k);
    if (!layout) continue;
    const { classified } = run(trial, layout.regions);
    const duration = Math.max(trial.durationMs, trial.samples.at(-1)[0]);
    const pairs = [];
    for (const [t, current] of classified) {
      if (current === null) continue;
      const line = Math.min(Math.floor((t / duration) * trial.lines.length), trial.lines.length - 1);
      pairs.push([Number(current), layout.lineToBand[line]]);
    }
    if (pairs.length < 10) { perTrial.push({ participant: trial.participant, coverage: 0, exact: NaN, near: NaN, chance: NaN }); continue; }
    const count = layout.regions.length;
    const predicted = new Array(count).fill(0), expected = new Array(count).fill(0);
    let exact = 0, near = 0;
    for (const [p, e] of pairs) {
      predicted[p] += 1; expected[e] += 1;
      if (p === e) exact += 1;
      if (Math.abs(p - e) <= 1) near += 1;
    }
    let chance = 0, nearChance = 0;
    for (let i = 0; i < count; i += 1) for (let j = 0; j < count; j += 1) {
      const pij = (predicted[i] / pairs.length) * (expected[j] / pairs.length);
      if (i === j) chance += pij;
      if (Math.abs(i - j) <= 1) nearChance += pij;
    }
    perTrial.push({ participant: trial.participant, coverage: pairs.length / classified.length, exact: exact / pairs.length, near: near / pairs.length, chance, nearChance });
  }
  const groups = byParticipant(perTrial.filter((row) => Number.isFinite(row.exact)));
  const participantMean = (key) => (sample) => mean(sample.map((rows) => mean(rows.map((row) => row[key]))));
  analysisA.push({
    regions: k === "line" ? "lines" : k,
    trials: perTrial.length,
    participants: groups.length,
    coverage: mean(perTrial.map((row) => row.coverage)),
    exact: participantMean("exact")(groups), exactCI: bootstrapCI(groups, participantMean("exact")),
    chance: participantMean("chance")(groups),
    near: participantMean("near")(groups), nearCI: bootstrapCI(groups, participantMean("near")),
    nearChance: participantMean("nearChance")(groups),
    lift: participantMean("exact")(groups) - participantMean("chance")(groups),
    liftCI: bootstrapCI(groups, (sample) => participantMean("exact")(sample) - participantMean("chance")(sample)),
    test: pairedTTest(groups.map((rows) => [mean(rows.map((row) => row.exact)), mean(rows.map((row) => row.chance))])),
  });
}

const progressCorrelations = nrTrials.map((trial) => {
  const inside = trial.samples.filter(([, x, y]) => x > -100 && x < 1380 && y > -100 && y < 820);
  return inside.length > 20 ? spearman(inside.map((s) => s[0]), inside.map((s) => s[2])) : NaN;
}).filter(Number.isFinite);

// ---------- B. attended-region identification ----------
const K = 3;
function dwellProfile(trial) {
  const layout = bands(trial.lines, K);
  if (!layout || !trial.answer) return null;
  const answerBand = bandOfBox(layout.regions, trial.answer);
  const { engine } = run(trial, layout.regions);
  const trt = layout.regions.map((region) => engine.stat(region.id).trt);
  const total = trt.reduce((a, b) => a + b, 0);
  if (total < 1000) return null;
  const words = layout.regions.map((region) => region.words);
  const totalWords = words.reduce((a, b) => a + b, 0);
  const index = Number(answerBand);
  return {
    participant: trial.participant,
    condition: trial.condition,
    top: trt.indexOf(Math.max(...trt)) === index ? 1 : 0,
    lift: trt[index] / total / (words[index] / totalWords),
  };
}
const profiles = trials.filter((trial) => trial.kind === "xquad").map(dwellProfile).filter(Boolean);
const analysisB = ["is", "nr"].map((condition) => {
  const groups = byParticipant(profiles.filter((row) => row.condition === condition));
  const stat = (key) => (sample) => mean(sample.map((rows) => mean(rows.map((row) => row[key]))));
  return {
    condition, trials: groups.flat().length, participants: groups.length,
    top: stat("top")(groups), topCI: bootstrapCI(groups, stat("top")),
    lift: stat("lift")(groups), liftCI: bootstrapCI(groups, stat("lift")),
  };
});

// Paired t-test over participants who did both conditions (Lecture 19).
const pairedB = (key) => {
  const isBy = new Map(byParticipant(profiles.filter((r) => r.condition === "is")).map((rows) => [rows[0].participant, mean(rows.map((r) => r[key]))]));
  const nrBy = new Map(byParticipant(profiles.filter((r) => r.condition === "nr")).map((rows) => [rows[0].participant, mean(rows.map((r) => r[key]))]));
  return pairedTTest([...isBy].filter(([id]) => nrBy.has(id)).map(([id, value]) => [value, nrBy.get(id)]));
};
const testB = { top: pairedB("top"), lift: pairedB("lift") };

// ---------- C. trigger logic ----------
const baselines = new Map();
for (const group of byParticipant(nrTrials)) {
  baselines.set(group[0].participant, median(group.map((trial) => trial.durationMs / trial.words)));
}
function triggerRun(engineOptions, condition) {
  const scored = [];
  for (const trial of trials.filter((t) => t.kind === "xquad" && t.condition === condition)) {
    const layout = bands(trial.lines, K);
    if (!layout || !trial.answer) continue;
    const baseline = baselines.get(trial.participant) || DEFAULT_OPTIONS.priorMsPerWord;
    const { offers } = run(trial, layout.regions, { priorMsPerWord: baseline, priorWeight: 1e6, ...engineOptions });
    scored.push({ offers, targets: new Set([bandOfBox(layout.regions, trial.answer)]), minutes: trial.durationMs / 60000 });
  }
  return scoreOffers(scored);
}
const sweep = [
  ...[1.0, 1.3, 1.6, 2.0, 2.5].map((paceRatio) => ({ rule: `pace ≥ ${paceRatio}× (+dwell, pause)`, options: { paceRatio } })),
  ...[3000, 5000, 8000].map((minDwellMs) => ({ rule: `dwell-only ≥ ${minDwellMs / 1000}s`, options: { paceRatio: 0, minDwellMs } })),
];
const analysisC = sweep.map(({ rule, options: engineOptions }) => {
  const is = triggerRun(engineOptions, "is");
  const nr = triggerRun(engineOptions, "nr");
  return { rule, is, nrOffersPerMinute: nr.offers / nr.minutes, nrAnswerBandPrecision: nr.precision };
});

// ---------- noise profile for the simulator ----------
const offsets = participants.map((p) => p.avg_offset_r).filter(Number.isFinite);
const rates = participants.map((p) => p.webgazer_sample_rate).filter(Number.isFinite);
const noise = {
  source: "WebQAmGaze participants passing the dataset's quality filters",
  participants: participants.length,
  validationErrorPx: { p10: quantile(offsets, 0.1), p25: quantile(offsets, 0.25), median: median(offsets), p75: quantile(offsets, 0.75), p90: quantile(offsets, 0.9) },
  sampleRateHz: { p10: quantile(rates, 0.1), median: median(rates), p90: quantile(rates, 0.9) },
  validationErrorSamples: offsets,
  sampleRateSamples: rates,
};

// ---------- report ----------
const results = { generatedAt: new Date().toISOString(), filesSeen: seen, participants: participants.length, trials: trials.length, analysisA, testB, progressCorrelation: { trials: progressCorrelations.length, median: median(progressCorrelations), positive: mean(progressCorrelations.map((r) => (r > 0 ? 1 : 0))) }, analysisB, analysisC, engineDefaults: DEFAULT_OPTIONS };
writeJSON(join(options.out, "webqamgaze.json"), results);
writeJSON(join(options.out, "webqamgaze-noise.json"), noise);

const md = `## WebQAmGaze replay

${participants.length} participants (of ${seen} files) passed the dataset's own quality filters (languages ${[...langs].join("/")}); ${trials.length} text trials with word boxes. Raw WebGazer samples (median ${fixed(noise.sampleRateHz.median, 1)} Hz, median validation error ${fixed(noise.validationErrorPx.median, 0)} px) were replayed through \`public/attention.js\` with default settings. 95% CIs bootstrap over participants.

### A. Region classification (NR trials, reading-order proxy)

${table(["Regions", "Trials", "Classified", "Exact match", "Shuffled chance", "Lift over chance", "Paired t-test vs chance", "Within ±1", "±1 chance"], analysisA.map((row) => [row.regions, row.trials, pct(row.coverage), `${pct(row.exact)} ${ci(row.exactCI)}`, pct(row.chance), `${pct(row.lift)} ${ci(row.liftCI)}`, `t(${row.test.df}) = ${fixed(row.test.t)}, ${pval(row.test.p)}, d = ${fixed(row.test.cohenD)}`, `${pct(row.near)}`, pct(row.nearChance)]))}

Time vs. vertical gaze position (Spearman ρ, ${progressCorrelations.length} trials): median ${fixed(results.progressCorrelation.median)}, positive in ${pct(results.progressCorrelation.positive)} of trials.

### B. Does dwell find the region the reader was looking for? (XQuAD texts, ${K} bands)

${table(["Condition", "Trials", "Answer band has most dwell", "Chance", "Dwell lift on answer band"], analysisB.map((row) => [row.condition === "is" ? "Information seeking (question first)" : "Normal reading (question after)", row.trials, `${pct(row.top)} ${ci(row.topCI)}`, pct(1 / K), `${fixed(row.lift)}× ${ci(row.liftCI, fixed)}`]))}

Paired t-test, IS vs NR within the ${testB.top.n} participants who did both: answer band most-dwelt t(${testB.top.df}) = ${fixed(testB.top.t)}, ${pval(testB.top.p)}, d = ${fixed(testB.top.cohenD)}; dwell lift t(${testB.lift.df}) = ${fixed(testB.lift.t)}, ${pval(testB.lift.p)}, d = ${fixed(testB.lift.cohenD)}.

### C. Trigger logic (IS trials: hit = offer on the answer band)

${table(["Rule", "Offers", "Precision", "Recall (trials)", "False offers / min", "Median time to hit", "NR offers / min"], analysisC.map((row) => [row.rule, row.is.offers, pct(row.is.precision), pct(row.is.recall), fixed(row.is.falsePerMinute), Number.isFinite(row.is.latencyMedianMs) ? `${fixed(row.is.latencyMedianMs / 1000, 1)} s` : "–", fixed(row.nrOffersPerMinute)]))}

Chance precision with ${K} bands is ${pct(1 / K)}. The answer band is a proxy for "the region the reader needed", not for confusion.
`;
writeText(join(options.out, "webqamgaze.md"), md);
console.log(md);
