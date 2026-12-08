// Replays recorded reading sessions (saved from the app's "Study session"
// panel into data/sessions/) through the attention engine, optionally with
// different settings, and summarises what happened live.
//
// Run: npm run eval:replay -- [--path data/sessions] [--paceRatio 2] [--minDwellMs 3000] [--pauseMs 1500]
//
// Reported per session and in total:
//  - live offers and how the reader responded (accepted / dismissed / ignored);
//    accepted / responded is an in-situ precision estimate
//  - offers the engine makes on replay with the chosen settings, and their
//    agreement with the live offers (sanity check that replay == live)
//  - LLM response latency (round trip and model time)
//  - precision/recall when the file carries ground truth (simulated sessions)

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { AttentionEngine } from "../public/attention.js";
import { args, fixed, median, pct, quantile, scoreOffers, table } from "./lib.mjs";

const options = args({ path: "data/sessions", paceRatio: NaN, minDwellMs: NaN, pauseMs: NaN, minVisitMs: NaN });
const overrides = Object.fromEntries(["paceRatio", "minDwellMs", "pauseMs", "minVisitMs"].filter((key) => Number.isFinite(options[key])).map((key) => [key, options[key]]));

if (!existsSync(options.path)) {
  console.error(`No sessions at ${options.path}. Record one in the app (Study session > Record), or try: npm run eval:replay -- --path eval/results/sample-session.json`);
  process.exit(1);
}
const files = statSync(options.path).isDirectory() ? readdirSync(options.path).filter((name) => name.endsWith(".json")).map((name) => join(options.path, name)) : [options.path];

function replay(session) {
  const engineOptions = { ...session.engineOptions, ...overrides };
  const layouts = [...session.layouts].sort((a, b) => a.t - b.t);
  const engine = new AttentionEngine(layouts[0]?.regions || [], engineOptions);
  const calibratedAt = session.events.find((event) => event.type === "calibrated")?.t ?? -Infinity;
  let layoutIndex = 0, scrollIndex = 0;
  const offers = [];
  const entered = new Map();
  for (const [t, x, y, scrollY] of session.samples) {
    if (t < calibratedAt) continue;
    while (layoutIndex + 1 < layouts.length && layouts[layoutIndex + 1].t <= t) engine.setRegions(layouts[++layoutIndex].regions);
    while (scrollIndex < session.scrolls.length && session.scrolls[scrollIndex][0] <= t) engine.scroll(session.scrolls[scrollIndex++][0]);
    for (const event of engine.push(t, x, y === null ? null : y + scrollY)) {
      if (event.type === "enter" && !entered.has(event.region)) entered.set(event.region, t);
      if (event.type === "offer") offers.push({ region: event.region, t, latencyMs: t - (entered.get(event.region) ?? t) });
    }
  }
  return offers;
}

const rows = [];
const assists = [];
const truthTrials = [];
for (const file of files) {
  const session = JSON.parse(readFileSync(file, "utf8"));
  const count = (type) => session.events.filter((event) => event.type === type).length;
  const liveOffers = session.events.filter((event) => event.type === "offer");
  const replayed = replay(session);
  const matched = liveOffers.filter((live) => replayed.some((offer) => offer.region === live.region && Math.abs(offer.t - live.t) < 1500)).length;
  const minutes = session.samples.length ? (session.samples.at(-1)[0] - session.samples[0][0]) / 60000 : 0;
  assists.push(...session.events.filter((event) => event.type === "assist"));
  if (session.groundTruth) truthTrials.push({ offers: replayed, targets: new Set(session.groundTruth.difficult), minutes });
  const accepted = count("offer_accept"), dismissed = count("offer_dismiss"), ignored = count("offer_ignored");
  rows.push([
    file.split("/").at(-1), session.tracker || "–", fixed(minutes, 1), session.samples.length,
    liveOffers.length, accepted, dismissed, ignored,
    accepted + dismissed + ignored ? pct(accepted / (accepted + dismissed + ignored)) : "–",
    replayed.length, liveOffers.length ? pct(matched / liveOffers.length) : "–",
  ]);
}

console.log(`Replay settings: ${Object.keys(overrides).length ? JSON.stringify(overrides) : "as recorded"}\n`);
console.log(table(["Session", "Tracker", "Minutes", "Samples", "Live offers", "Accepted", "Dismissed", "Ignored", "Accept rate", "Replay offers", "Live offers reproduced"], rows));
if (assists.length) {
  const total = assists.map((a) => a.totalMs), model = assists.map((a) => a.modelMs).filter(Number.isFinite);
  console.log(`\nLLM responses: ${assists.length} · round trip median ${fixed(median(total) / 1000, 2)} s (p90 ${fixed(quantile(total, 0.9) / 1000, 2)} s) · model time median ${fixed(median(model) / 1000, 2)} s`);
}
if (truthTrials.length) {
  const score = scoreOffers(truthTrials);
  console.log(`\nGround truth (simulated sessions): precision ${pct(score.precision)} · recall ${pct(score.recall)} · false offers/min ${fixed(score.falsePerMinute)} · median time to offer ${fixed(score.latencyMedianMs / 1000, 1)} s`);
}
