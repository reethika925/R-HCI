// Attention engine shared by the live reader (browser) and the offline
// evaluation harness (Node). It has no DOM dependencies: callers pass in
// timestamped gaze samples, region boxes and scroll events, and the engine
// returns events. Keeping it pure is what makes recorded-data replay and
// scripted simulation test exactly the logic that runs in the browser.
//
// Signals (from the project abstract):
//   dwell   - total reading time (TRT) the smoothed gaze spends in a region,
//             plus the length of the current uninterrupted visit
//   pause   - time since the reader last scrolled
//   pace    - TRT relative to the reader's own expected time for that region
//             (words x learned ms-per-word baseline)
// An offer is made only when all three agree, so a long-but-normal paragraph
// or a quick glance does not trigger help.

export const DEFAULT_OPTIONS = Object.freeze({
  smoothingMs: 600, // median filter window applied to raw gaze
  marginPx: 48, // points this close to a region still count for it
  switchSamples: 3, // consecutive smoothed samples needed to change region
  gapMs: 800, // off-region / lost-face time tolerated before a visit ends
  maxStepMs: 250, // cap on the time credited per sample (handles dropouts)
  minVisitMs: 1500, // current visit must be at least this long
  minDwellMs: 3000, // absolute floor on TRT before offering
  pauseMs: 1500, // reader must not have scrolled for this long
  paceRatio: 1.6, // TRT / expected time needed to offer
  priorMsPerWord: 260, // ~230 wpm; replaced by the reader's own pace as it is learned
  priorWeight: 2, // pseudo-observations backing the prior
  cooldownMs: 6000, // minimum time between any two offers
  redismissFactor: 2, // after a dismissal, re-offer only if the ratio doubles
});

function median(values) {
  const ordered = [...values].sort((a, b) => a - b);
  const mid = ordered.length >> 1;
  return ordered.length % 2 ? ordered[mid] : (ordered[mid - 1] + ordered[mid]) / 2;
}

function distanceToBox(x, y, box) {
  const dx = Math.max(box.left - x, 0, x - box.right);
  const dy = Math.max(box.top - y, 0, y - box.bottom);
  return Math.hypot(dx, dy);
}

export function classifyPoint(x, y, regions, marginPx = DEFAULT_OPTIONS.marginPx) {
  let best = null;
  let bestDistance = Infinity;
  for (const region of regions) {
    const distance = distanceToBox(x, y, region);
    if (distance < bestDistance) {
      best = region;
      bestDistance = distance;
    }
  }
  return best && bestDistance <= marginPx ? String(best.id) : null;
}

export class AttentionEngine {
  constructor(regions = [], options = {}) {
    this.options = { ...DEFAULT_OPTIONS, ...options };
    this.reset();
    this.setRegions(regions);
  }

  reset() {
    this.window = [];
    this.stats = new Map();
    this.current = null;
    this.candidate = null;
    this.candidateCount = 0;
    this.lastOnRegionT = null;
    this.lastT = null;
    this.visitStart = null;
    this.lastScrollT = -Infinity;
    this.lastOfferT = -Infinity;
    this.paceObservations = [];
    this.order = new Map();
  }

  setRegions(regions) {
    this.regions = regions.map((region) => ({ ...region, id: String(region.id) }));
    this.regions.forEach((region, index) => {
      this.order.set(region.id, index);
      if (!this.stats.has(region.id)) {
        this.stats.set(region.id, { trt: 0, visits: 0, offered: false, dismissedAtRatio: null, baselineRecorded: false });
      }
    });
  }

  stat(id) {
    return this.stats.get(id);
  }

  region(id) {
    return this.regions.find((region) => region.id === id);
  }

  // Reader's ms-per-word, learned from regions they read through without
  // getting help; the prior keeps it sensible before any are observed.
  baselineMsPerWord() {
    const { priorMsPerWord, priorWeight } = this.options;
    const total = this.paceObservations.reduce((sum, value) => sum + value, 0);
    return (priorMsPerWord * priorWeight + total) / (priorWeight + this.paceObservations.length);
  }

  signals(id, t) {
    const region = this.region(id);
    const stat = this.stat(id);
    if (!region || !stat) return null;
    const words = Math.max(region.words || 1, 1);
    const baseline = this.baselineMsPerWord();
    const expectedMs = words * baseline;
    return {
      trtMs: stat.trt,
      visitMs: this.current === id && this.visitStart !== null ? t - this.visitStart : 0,
      sinceScrollMs: t - this.lastScrollT,
      paceRatio: stat.trt / expectedMs,
      expectedMs,
      baselineMsPerWord: baseline,
      words,
    };
  }

  scroll(t) {
    this.lastScrollT = t;
  }

  dismiss(id, t) {
    const stat = this.stat(String(id));
    if (!stat) return;
    const signals = this.signals(String(id), t);
    stat.dismissedAtRatio = signals ? signals.paceRatio : Infinity;
    stat.offered = false;
  }

  // Called when the reader leaves a region. A forward move after a visit that
  // did not need help is evidence of the reader's normal pace.
  closeVisit(nextId) {
    const id = this.current;
    if (id === null) return;
    const stat = this.stat(id);
    const region = this.region(id);
    const forward = nextId !== null && (this.order.get(nextId) ?? -1) > (this.order.get(id) ?? -1);
    if (forward && stat && region && !stat.baselineRecorded && !stat.offered && stat.dismissedAtRatio === null) {
      const prior = this.options.priorMsPerWord;
      const observed = stat.trt / Math.max(region.words || 1, 1);
      // Ignore skims and clamp outliers so one odd paragraph cannot dominate.
      if (observed > prior * 0.25) this.paceObservations.push(Math.min(Math.max(observed, prior * 0.4), prior * 2.5));
      stat.baselineRecorded = true;
    }
  }

  // Push one gaze sample. x/y may be null when the tracker lost the face.
  // Returns an array of events: {type: "enter"|"leave"|"offer", region, t, signals?}
  push(t, x, y) {
    const events = [];
    const o = this.options;
    const dt = this.lastT === null ? 0 : Math.min(Math.max(t - this.lastT, 0), o.maxStepMs);
    this.lastT = t;

    let observed = null;
    if (x !== null && y !== null && Number.isFinite(x) && Number.isFinite(y)) {
      this.window.push({ t, x, y });
      while (this.window.length && this.window[0].t < t - o.smoothingMs) this.window.shift();
      const sx = median(this.window.map((point) => point.x));
      const sy = median(this.window.map((point) => point.y));
      observed = classifyPoint(sx, sy, this.regions, o.marginPx);
    }

    // Hysteresis: a new region (or "nowhere") must persist before we switch.
    if (observed === this.current) {
      this.candidate = null;
      this.candidateCount = 0;
    } else if (observed !== null) {
      this.candidateCount = observed === this.candidate ? this.candidateCount + 1 : 1;
      this.candidate = observed;
    }
    if (observed !== null) this.lastOnRegionT = t;

    const switchTo = observed !== null && this.candidate === observed && this.candidateCount >= o.switchSamples ? observed : undefined;
    const lost = this.current !== null && this.lastOnRegionT !== null && t - this.lastOnRegionT > o.gapMs;

    if (switchTo !== undefined || lost) {
      const next = switchTo !== undefined ? switchTo : null;
      if (this.current !== null) {
        this.closeVisit(next);
        events.push({ type: "leave", region: this.current, t });
      }
      this.current = next;
      this.candidate = null;
      this.candidateCount = 0;
      this.visitStart = next === null ? null : t;
      if (next !== null) {
        this.stat(next).visits += 1;
        events.push({ type: "enter", region: next, t });
      }
    }

    if (this.current !== null && observed === this.current) {
      this.stat(this.current).trt += dt;
    }

    const offer = this.maybeOffer(t);
    if (offer) events.push(offer);
    return events;
  }

  maybeOffer(t) {
    const o = this.options;
    const id = this.current;
    if (id === null) return null;
    const stat = this.stat(id);
    if (stat.offered || t - this.lastOfferT < o.cooldownMs) return null;
    const s = this.signals(id, t);
    if (s.visitMs < o.minVisitMs || s.trtMs < o.minDwellMs || s.sinceScrollMs < o.pauseMs) return null;
    const needed = stat.dismissedAtRatio === null ? o.paceRatio : Math.max(o.paceRatio, stat.dismissedAtRatio * o.redismissFactor);
    if (s.paceRatio < needed) return null;
    stat.offered = true;
    this.lastOfferT = t;
    return { type: "offer", region: id, t, signals: s };
  }
}

// Utility used by the browser and the evaluators: count words in a string.
export function countWords(text) {
  return (String(text).match(/\S+/g) || []).length;
}
