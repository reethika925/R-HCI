// Shared helpers for the evaluation scripts.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// RFC 4180-ish CSV parser (quoted fields, embedded commas/quotes/newlines).
export function parseCSV(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { field += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") { row.push(field); field = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += char;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [header, ...body] = rows;
  return body.filter((cells) => cells.length === header.length).map((cells) => Object.fromEntries(header.map((name, i) => [name, cells[i]])));
}

// Deterministic PRNG (mulberry32) so simulations are reproducible.
export function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.normal = () => {
    const u = Math.max(next(), 1e-12);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next());
  };
  next.pick = (list) => list[Math.floor(next() * list.length)];
  return next;
}

export const sum = (values) => values.reduce((total, value) => total + value, 0);
export const mean = (values) => (values.length ? sum(values) / values.length : NaN);
export function quantile(values, q) {
  if (!values.length) return NaN;
  const ordered = [...values].sort((a, b) => a - b);
  const position = (ordered.length - 1) * q;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return ordered[low] + (ordered[high] - ordered[low]) * (position - low);
}
export const median = (values) => quantile(values, 0.5);

export function spearman(xs, ys) {
  const rank = (values) => {
    const order = values.map((value, index) => [value, index]).sort((a, b) => a[0] - b[0]);
    const ranks = new Array(values.length);
    for (let i = 0; i < order.length; ) {
      let j = i;
      while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j += 1;
      for (let k = i; k <= j; k += 1) ranks[order[k][1]] = (i + j) / 2;
      i = j + 1;
    }
    return ranks;
  };
  const rx = rank(xs);
  const ry = rank(ys);
  const mx = mean(rx);
  const my = mean(ry);
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < rx.length; i += 1) {
    num += (rx[i] - mx) * (ry[i] - my);
    dx += (rx[i] - mx) ** 2;
    dy += (ry[i] - my) ** 2;
  }
  return num / Math.sqrt(dx * dy);
}

// Percentile bootstrap CI for a statistic over independent units (e.g. participants).
export function bootstrapCI(units, statistic, { iterations = 2000, seed = 7 } = {}) {
  const random = rng(seed);
  const values = [];
  for (let i = 0; i < iterations; i += 1) {
    const sample = units.map(() => units[Math.floor(random() * units.length)]);
    const value = statistic(sample);
    if (Number.isFinite(value)) values.push(value);
  }
  return [quantile(values, 0.025), quantile(values, 0.975)];
}

export const pct = (value, digits = 1) => (Number.isFinite(value) ? `${(value * 100).toFixed(digits)}%` : "–");
export const fixed = (value, digits = 2) => (Number.isFinite(value) ? value.toFixed(digits) : "–");
export const ci = ([low, high], format = pct) => `[${format(low)}, ${format(high)}]`;

export function table(headers, rows) {
  return [`| ${headers.join(" | ")} |`, `|${headers.map(() => "---").join("|")}|`, ...rows.map((row) => `| ${row.join(" | ")} |`)].join("\n");
}

export function writeJSON(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(data, null, 2));
}

export function writeText(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

export function args(defaults) {
  const parsed = { ...defaults };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i].replace(/^--/, "");
    if (!(key in defaults)) throw new Error(`Unknown option --${key}. Options: ${Object.keys(defaults).map((name) => `--${name}`).join(" ")}`);
    const value = typeof defaults[key] === "boolean" ? true : argv[++i];
    parsed[key] = typeof defaults[key] === "number" ? Number(value) : value;
  }
  return parsed;
}

// Score engine offers against ground-truth target regions.
export function scoreOffers(trials) {
  // trials: [{offers:[{region,t,latencyMs?}], targets:Set<string>, minutes, targetsHitCountable:boolean}]
  let offers = 0, hits = 0, targets = 0, found = 0, falseOffers = 0, minutes = 0;
  const latencies = [];
  for (const trial of trials) {
    minutes += trial.minutes;
    targets += trial.targets.size;
    const hitRegions = new Set();
    for (const offer of trial.offers) {
      offers += 1;
      if (trial.targets.has(offer.region)) {
        hits += 1;
        if (!hitRegions.has(offer.region) && Number.isFinite(offer.latencyMs)) latencies.push(offer.latencyMs);
        hitRegions.add(offer.region);
      } else falseOffers += 1;
    }
    found += hitRegions.size;
  }
  const precision = offers ? hits / offers : NaN;
  const recall = targets ? found / targets : NaN;
  return {
    offers, hits, falseOffers, targets, found, minutes,
    precision, recall,
    f1: precision + recall ? (2 * precision * recall) / (precision + recall) : NaN,
    falsePerMinute: minutes ? falseOffers / minutes : NaN,
    latencyMedianMs: median(latencies),
    latencyP90Ms: quantile(latencies, 0.9),
  };
}

// ---------- inferential statistics (paired t-test, as in CSE518 Lecture 19) ----------
function logGamma(x) {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x;
  const tmp = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  let ser = 1.000000000190015;
  for (const value of c) ser += value / ++y;
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}
function betaContinuedFraction(a, b, x) {
  let qab = a + b, qap = a + 1, qam = a - 1, c = 1, d = 1 - (qab * x) / qap;
  d = 1 / (Math.abs(d) < 1e-30 ? 1e-30 : d);
  let h = d;
  for (let m = 1; m <= 200; m += 1) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d; d = 1 / (Math.abs(d) < 1e-30 ? 1e-30 : d);
    c = 1 + aa / c; c = Math.abs(c) < 1e-30 ? 1e-30 : c;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d; d = 1 / (Math.abs(d) < 1e-30 ? 1e-30 : d);
    c = 1 + aa / c; c = Math.abs(c) < 1e-30 ? 1e-30 : c;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < 3e-12) break;
  }
  return h;
}
function incompleteBeta(a, b, x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (front * betaContinuedFraction(a, b, x)) / a : 1 - (front * betaContinuedFraction(b, a, 1 - x)) / b;
}
// Two-sided paired t-test on matched pairs [[a, b], ...].
export function pairedTTest(pairs) {
  const diffs = pairs.map(([a, b]) => a - b).filter(Number.isFinite);
  const n = diffs.length;
  const m = mean(diffs);
  const sd = Math.sqrt(diffs.reduce((total, d) => total + (d - m) ** 2, 0) / (n - 1));
  const t = m / (sd / Math.sqrt(n));
  const df = n - 1;
  const p = incompleteBeta(df / 2, 0.5, df / (df + t * t));
  return { n, meanDiff: m, sd, t, df, p, cohenD: m / sd };
}
export const pval = (p) => (p < 0.001 ? "p < .001" : `p = ${p.toFixed(3).replace(/^0/, "")}`);
