import { test } from "node:test";
import assert from "node:assert/strict";
import { AttentionEngine, classifyPoint } from "../public/attention.js";

// Three stacked paragraphs, 100 words each, 200px tall.
const regions = [1, 2, 3].map((id, index) => ({ id, left: 0, right: 800, top: index * 220, bottom: index * 220 + 200, words: 100 }));
const center = (id) => ({ x: 400, y: (id - 1) * 220 + 100 });

function read(engine, id, fromT, ms, step = 50, jitter = 0) {
  const events = [];
  const { x, y } = center(id);
  for (let t = fromT; t < fromT + ms; t += step) {
    const dx = jitter ? (Math.sin(t) * jitter) : 0;
    events.push(...engine.push(t, x + dx, y - dx));
  }
  return events;
}

test("classifyPoint uses a margin around boxes", () => {
  assert.equal(classifyPoint(400, 100, regions), "1");
  assert.equal(classifyPoint(400, 210, regions, 48), "1"); // gap between 1 and 2, nearer 1
  assert.equal(classifyPoint(400, 900, regions, 48), null);
});

test("normal-pace reading produces no offers and teaches the baseline", () => {
  const engine = new AttentionEngine(regions);
  const events = [...read(engine, 1, 0, 25000), ...read(engine, 2, 25000, 25000), ...read(engine, 3, 50000, 20000)];
  assert.equal(events.filter((event) => event.type === "offer").length, 0);
  assert.ok(engine.paceObservations.length >= 2);
  assert.ok(Math.abs(engine.baselineMsPerWord() - 250) < 30, `baseline ${engine.baselineMsPerWord()}`);
});

test("a slowdown relative to the reader's own pace triggers one offer", () => {
  const engine = new AttentionEngine(regions);
  read(engine, 1, 0, 25000);
  const events = read(engine, 2, 25000, 70000);
  const offers = events.filter((event) => event.type === "offer");
  assert.equal(offers.length, 1);
  assert.equal(offers[0].region, "2");
  assert.ok(offers[0].signals.paceRatio >= 1.6);
});

test("fast readers get offers sooner than the prior alone would give", () => {
  const fast = new AttentionEngine(regions);
  read(fast, 1, 0, 12000);
  read(fast, 2, 12000, 12000);
  const offer = read(fast, 3, 24000, 60000).find((event) => event.type === "offer");
  assert.ok(offer, "expected an offer");
  assert.ok(offer.t - 24000 < 40000, `offer after ${offer.t - 24000}ms`);
});

test("recent scrolling suppresses offers", () => {
  const engine = new AttentionEngine(regions, { minDwellMs: 1000, paceRatio: 0.01 });
  const events = [];
  for (let t = 0; t < 10000; t += 50) {
    if (t % 1000 === 0) engine.scroll(t);
    events.push(...engine.push(t, 400, 100));
  }
  assert.equal(events.filter((event) => event.type === "offer").length, 0);
});

test("dismissal suppresses re-offers until the ratio doubles", () => {
  const engine = new AttentionEngine(regions, { cooldownMs: 0 });
  const first = read(engine, 1, 0, 45000).find((event) => event.type === "offer");
  assert.ok(first);
  engine.dismiss("1", first.t);
  const soon = read(engine, 1, 45000, 10000).filter((event) => event.type === "offer");
  assert.equal(soon.length, 0);
  const later = read(engine, 1, 55000, 60000).filter((event) => event.type === "offer");
  assert.equal(later.length, 1);
});

test("hysteresis ignores brief jumps and short face loss", () => {
  const engine = new AttentionEngine(regions);
  read(engine, 1, 0, 3000);
  const jump = [engine.push(3000, 400, 540), engine.push(3050, 400, 100)].flat();
  assert.equal(jump.filter((event) => event.type === "enter").length, 0);
  const lost = [engine.push(3100, null, null), engine.push(3500, null, null), engine.push(3600, 400, 100)].flat();
  assert.equal(lost.filter((event) => event.type === "leave").length, 0);
  assert.equal(engine.current, "1");
});
