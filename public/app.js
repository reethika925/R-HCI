import { AttentionEngine, countWords } from "/attention.js";
import { TRACKERS } from "/trackers.js";

const $ = (selector) => document.querySelector(selector);
const response = $("#response");
const attentionCopy = $("#attention-copy");
const signalChip = $("#signal-chip");
const dialog = $("#calibration-dialog");
const gazeCursor = $("#gaze-cursor");
const trackingDot = $("#tracking-dot");
const trackingLabel = $("#tracking-label");
const offer = $("#help-offer");
const sampleHTML = $("#reader-body").innerHTML;
const sampleTitle = $("#reader-title").textContent;

let regions = [];
let engine;
let activeRegion = null;
let tracker = null;
let calibrating = false;
let calibrated = false;
let cursorWindow = [];
let speaking = false;
let currentOffer = null;
let lastSampleT = 0;

// ---------- session recording (gaze coordinates only, never video) ----------
const session = {
  recording: false,
  data: null,
  start() {
    this.recording = true;
    this.data = {
      version: 1,
      startedAt: new Date().toISOString(),
      tracker: tracker?.name || null,
      viewport: { width: innerWidth, height: innerHeight },
      engineOptions: engine.options,
      text: { title: $("#reader-title").textContent, source: $("#text-source").textContent },
      layouts: [],
      samples: [], // [t, x, y, scrollY]   (viewport px; null x/y = no face)
      scrolls: [], // [t, scrollY]
      events: [], // {type, t, ...}
    };
    this.layout();
  },
  layout() {
    if (!this.recording) return;
    this.data.layouts.push({ t: performance.now(), viewport: { width: innerWidth, height: innerHeight }, regions: documentBoxes() });
  },
  sample(t, x, y) {
    if (this.recording) this.data.samples.push([Math.round(t), x === null ? null : Math.round(x), y === null ? null : Math.round(y), Math.round(scrollY)]);
  },
  scroll(t) {
    if (this.recording) this.data.scrolls.push([Math.round(t), Math.round(scrollY)]);
  },
  event(type, details = {}) {
    if (this.recording) this.data.events.push({ type, t: Math.round(performance.now()), ...details });
    updateSessionStats();
  },
};

function updateSessionStats() {
  const stats = $("#session-stats");
  if (!session.recording) { stats.textContent = "Not recording."; return; }
  const counts = session.data.events.reduce((all, event) => ({ ...all, [event.type]: (all[event.type] || 0) + 1 }), {});
  stats.textContent = `${session.data.samples.length} gaze samples · ${counts.offer || 0} offers · ${counts.offer_accept || 0} accepted · ${counts.offer_dismiss || 0} dismissed`;
}

// ---------- regions ----------
function documentBoxes() {
  return regions.map((element) => {
    const box = element.getBoundingClientRect();
    return {
      id: element.dataset.region,
      left: box.left + scrollX,
      right: box.right + scrollX,
      top: box.top + scrollY,
      bottom: box.bottom + scrollY,
      words: countWords(element.textContent),
    };
  });
}

function buildRegions() {
  regions = [...document.querySelectorAll("#reader-body .reading-region")];
  regions.forEach((element, index) => {
    element.dataset.region = String(index + 1);
    element.onclick = () => {
      selectRegion(element, "manual");
      session.event("manual_select", { region: element.dataset.region });
    };
  });
  // The engine works in document coordinates, so scrolling moves the gaze, not the boxes.
  engine = new AttentionEngine(documentBoxes());
  activeRegion = null;
  hideOffer();
  $("#reading-progress").textContent = `${regions.length} paragraphs`;
  $("#region-label").textContent = "No region selected";
  session.layout();
}

function regionById(id) {
  return regions.find((element) => element.dataset.region === String(id));
}

function selectRegion(region, source) {
  if (!region) return;
  regions.forEach((item) => item.classList.toggle("active", item === region));
  activeRegion = region;
  $("#region-label").textContent = `Paragraph ${region.dataset.region}`;
  $("#reading-progress").textContent = `Paragraph ${region.dataset.region} of ${regions.length}`;
  if (source === "manual") {
    attentionCopy.textContent = "Paragraph selected. Choose the kind of help you want.";
    signalChip.textContent = "Selected";
    signalChip.classList.remove("ready");
  }
}

// ---------- help offer ----------
function showOffer(event) {
  const region = regionById(event.region);
  if (!region) return;
  currentOffer = { region: event.region, t: event.t, leftAt: null };
  selectRegion(region, "gaze");
  regions.forEach((item) => item.classList.toggle("attention", item === region));
  const pane = $(".reader-pane").getBoundingClientRect();
  const box = region.getBoundingClientRect();
  // Prefer the empty margin beside the paragraph (never covers text); fall back to below it.
  const besideFits = pane.right - box.right >= 170;
  offer.classList.toggle("beside", besideFits);
  offer.style.top = `${(besideFits ? box.top : box.bottom) - pane.top + 4}px`;
  offer.style.left = `${(besideFits ? box.right + 14 : box.left) - pane.left}px`;
  offer.hidden = false;
  attentionCopy.textContent = `You've spent about ${event.signals.paceRatio.toFixed(1)}× your usual time on this paragraph. Help is there if you want it.`;
  signalChip.textContent = "Help available";
  signalChip.classList.add("ready");
  session.event("offer", { region: event.region, signals: roundSignals(event.signals) });
}

function hideOffer() {
  offer.hidden = true;
  regions.forEach((item) => item.classList.remove("attention"));
  currentOffer = null;
  signalChip.textContent = tracker ? "Tracking" : "Idle";
  signalChip.classList.remove("ready");
}

function roundSignals(signals) {
  return Object.fromEntries(Object.entries(signals).map(([key, value]) => [key, Math.round(value * 100) / 100]));
}

// An unanswered offer disappears once the reader has moved on for a few seconds.
function expireOffer(t) {
  if (!currentOffer) return;
  const away = engine.current !== currentOffer.region;
  if (!away) { currentOffer.leftAt = null; return; }
  currentOffer.leftAt ??= t;
  if (t - currentOffer.leftAt > 4000) {
    session.event("offer_ignored", { region: currentOffer.region, afterMs: Math.round(t - currentOffer.t) });
    hideOffer();
    attentionCopy.textContent = "Tracking quietly. Help will be offered if a paragraph seems to slow you down.";
  }
}

// ---------- gaze ----------
function onSample({ t, x, y }) {
  lastSampleT = t;
  session.sample(t, x, y);
  if (x === null || y === null) {
    trackingDot.classList.remove("active");
    trackingLabel.textContent = "Face not detected";
  } else {
    cursorWindow.push({ t, x, y });
    while (cursorWindow[0].t < t - 500) cursorWindow.shift();
    const sx = median(cursorWindow.map((point) => point.x));
    const sy = median(cursorWindow.map((point) => point.y));
    for (const cursor of [gazeCursor, $("#calibration-gaze-cursor")]) {
      if (!cursor) continue;
      cursor.style.left = `${sx}px`;
      cursor.style.top = `${sy}px`;
      cursor.classList.add("visible");
    }
    trackingDot.classList.add("active");
    trackingLabel.textContent = `${tracker?.label || "Gaze"} · tracking`;
  }
  if (!calibrated || calibrating) return;

  const events = engine.push(t, x, y === null ? null : y + scrollY);
  for (const event of events) {
    if (event.type === "enter") {
      selectRegion(regionById(event.region), "gaze");
      session.event("enter", { region: event.region });
    } else if (event.type === "leave") {
      session.event("leave", { region: event.region });
    } else if (event.type === "offer") {
      showOffer(event);
    }
  }
  expireOffer(t);
  updateReadout(t);
}

function updateReadout(t) {
  const readout = $("#signal-readout");
  if (engine.current === null) { readout.hidden = true; return; }
  const signals = engine.signals(engine.current, t);
  readout.hidden = false;
  $("#sig-dwell").textContent = `${(signals.trtMs / 1000).toFixed(1)} s`;
  $("#sig-pace").textContent = `${signals.paceRatio.toFixed(2)}×`;
  $("#sig-pause").textContent = signals.sinceScrollMs > 60000 ? "> 60 s" : `${(signals.sinceScrollMs / 1000).toFixed(1)} s`;
}

function median(values) {
  const ordered = [...values].sort((a, b) => a - b);
  return ordered[Math.floor(ordered.length / 2)];
}

// ---------- calibration ----------
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function calibrationTargets() {
  const xs = [0.04, 0.16, 0.28, 0.39, 0.5, 0.61, 0.72, 0.84, 0.96];
  const ys = [0.12, 0.25, 0.38, 0.5, 0.63, 0.76, 0.88];
  return ys.flatMap((y) => xs.map((x) => ({ x, y })));
}

async function runCalibration() {
  const stage = $("#calibration-stage");
  stage.innerHTML = '<div id="calibration-gaze-cursor" aria-hidden="true"></div>';
  const finishButton = $("#finish-calibration");
  finishButton.hidden = false;
  finishButton.disabled = true;
  $("#calibration-progress").textContent = `0 samples · ${calibrationTargets().length} grid points`;
  $("#calibration-instructions").textContent = "Look at a green dot and click it while looking at it. Spread clicks across the screen. The red ring shows the predicted gaze.";

  await new Promise((resolve) => {
    let finishing = false;
    for (const target of calibrationTargets()) {
      const dot = document.createElement("button");
      dot.className = "target";
      dot.type = "button";
      dot.title = "Capture calibration point";
      dot.style.left = `${target.x * 100}%`;
      dot.style.top = `${target.y * 100}%`;
      dot.addEventListener("click", async () => {
        if (dot.disabled || finishing) return;
        dot.disabled = true;
        dot.classList.add("current");
        $("#calibration-instructions").textContent = "Keep looking at this dot while the sample is captured.";
        try {
          const box = dot.getBoundingClientRect();
          const result = await tracker.calibrate(box.left + box.width / 2, box.top + box.height / 2);
          finishButton.disabled = !result.calibrated;
          const error = result.error === undefined ? "learning your eyes" : `tracker was off by about ${(result.error * 100).toFixed(0)}% of the screen at that dot`;
          $("#calibration-progress").textContent = `${result.samples} samples · ${error}`;
          $("#calibration-instructions").textContent = result.calibrated
            ? "Keep correcting dots where the red ring is off, then finish."
            : `Capture at least ${9 - result.samples} more dots, spread across the screen.`;
        } catch (error) {
          $("#calibration-instructions").textContent = `Could not capture this dot: ${error.message}`;
        } finally {
          dot.classList.remove("current");
          dot.disabled = false;
        }
      });
      stage.append(dot);
    }
    finishButton.onclick = async () => {
      if (finishButton.disabled || finishing) return;
      finishing = true;
      finishButton.disabled = true;
      try {
        await tracker.finishCalibration();
        $("#calibration-progress").textContent = "Calibration complete";
        dialog.close();
        resolve();
      } catch (error) {
        finishing = false;
        finishButton.disabled = false;
        $("#calibration-instructions").textContent = error.message;
      }
    };
  });
}

async function launchCalibration() {
  if (calibrating) return;
  calibrating = true;
  const button = $("#start-calibration");
  button.disabled = true;
  button.textContent = "Opening camera...";
  try {
    const choice = $("#tracker-choice").value;
    if (!tracker || tracker.name !== choice) {
      await tracker?.stop();
      tracker = new TRACKERS[choice]();
      await tracker.start(onSample);
    }
    $("#tracker-choice").disabled = true;
    await tracker.waitUntilReady((message) => { $("#calibration-instructions").textContent = message; }, $("#camera-preview"));
    button.textContent = "Calibrating...";
    if (tracker.needsCalibration === false) dialog.close();
    else await runCalibration();
    calibrated = true;
    engine.reset();
    engine.setRegions(documentBoxes());
    if (session.data) session.data.tracker = tracker.name;
    session.event("calibrated", { tracker: tracker.name });
    attentionCopy.textContent = "Tracking quietly. Help will be offered if a paragraph seems to slow you down.";
    signalChip.textContent = "Tracking";
  } catch (error) {
    $("#calibration-instructions").textContent = `Camera setup could not finish: ${error.message}`;
    $("#calibration-progress").textContent = "Manual paragraph selection remains available";
  } finally {
    calibrating = false;
    button.disabled = false;
    button.textContent = "Recalibrate";
    $("#tracker-choice").disabled = false;
  }
}

async function stopTracking() {
  await tracker?.stop();
  tracker = null;
  calibrated = false;
  cursorWindow = [];
  gazeCursor.classList.remove("visible");
  trackingDot.classList.remove("active");
  trackingLabel.textContent = "Camera off";
  hideOffer();
  attentionCopy.textContent = "Gaze tracking is off. You can still choose a paragraph manually.";
  signalChip.textContent = "Paused";
  session.event("tracking_stopped");
}

// ---------- assistance ----------
async function requestHelp(mode, source) {
  if (!activeRegion) { response.innerHTML = "<p>Select a paragraph first.</p>"; return; }
  const region = activeRegion.dataset.region;
  if (source === "offer" && currentOffer) {
    session.event("offer_accept", { region: currentOffer.region, mode, afterMs: Math.round(performance.now() - currentOffer.t) });
    hideOffer();
  }
  document.querySelectorAll(".help-button").forEach((button) => (button.disabled = true));
  response.innerHTML = "<p>Generating assistance...</p>";
  $("#latency").textContent = "";
  const started = performance.now();
  try {
    const body = await api("/api/assist", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode, passage: activeRegion.textContent.trim() }) });
    const totalMs = Math.round(performance.now() - started);
    response.textContent = body.text;
    $("#latency").textContent = `${(totalMs / 1000).toFixed(1)} s · ${body.model}`;
    session.event("assist", { region, mode, source, totalMs, modelMs: body.modelMs, model: body.model });
  } catch (error) {
    response.innerHTML = "";
    const message = document.createElement("p");
    message.textContent = error.message;
    response.append(message);
    session.event("assist_error", { region, mode, source, error: error.message });
  } finally {
    document.querySelectorAll(".help-button").forEach((button) => (button.disabled = false));
  }
}

async function api(url, options) {
  const result = await fetch(url, options);
  const body = await result.json();
  if (!result.ok) throw new Error(body.error || "Request failed.");
  return body;
}

async function checkModel() {
  const status = $("#model-status");
  try {
    const model = await api("/api/status");
    const ready = model.online && model.available;
    status.textContent = ready ? `${model.model} configured` : model.provider === "groq" ? "Groq key missing" : model.provider === "openai" ? "OpenAI key missing" : model.online ? `${model.model} not pulled` : "Ollama unavailable";
    $("#provider-privacy").textContent = model.provider === "groq" ? "Webcam frames stay on this computer. When you request assistance, the selected paragraph is sent to Groq." : model.provider === "openai" ? "Webcam frames stay on this computer. When you request assistance, the selected paragraph is sent to OpenAI." : "Webcam frames stay on this computer. Requested paragraphs are sent to Ollama on this computer.";
    status.classList.toggle("offline", !ready);
  } catch {
    status.textContent = "Ollama unavailable";
    status.classList.add("offline");
  }
}

function readAloud() {
  if (!activeRegion || !("speechSynthesis" in window)) return;
  const button = $("#read-aloud-button");
  if (speaking) { speechSynthesis.cancel(); speaking = false; button.textContent = "Read aloud"; return; }
  const utterance = new SpeechSynthesisUtterance(activeRegion.textContent.trim());
  utterance.rate = 0.94;
  utterance.onend = () => { speaking = false; button.textContent = "Read aloud"; };
  speaking = true;
  button.textContent = "Stop audio";
  speechSynthesis.speak(utterance);
}

// ---------- custom text ----------
function loadText(title, text) {
  const paragraphs = text.split(/\n\s*\n/).map((part) => part.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (!paragraphs.length) return;
  const body = $("#reader-body");
  body.replaceChildren(...paragraphs.map((paragraph) => {
    const element = document.createElement("p");
    element.className = "reading-region";
    element.textContent = paragraph;
    return element;
  }));
  $("#reader-title").textContent = title || "Untitled reading";
  $("#text-source").textContent = "Your text";
  buildRegions();
  session.event("text_loaded", { paragraphs: paragraphs.length, words: countWords(text) });
}

// ---------- wiring ----------
document.querySelectorAll("[data-mode]").forEach((button) => button.addEventListener("click", () => requestHelp(button.dataset.mode, "panel")));
document.querySelectorAll("[data-offer-mode]").forEach((button) => button.addEventListener("click", () => requestHelp(button.dataset.offerMode, "offer")));
$("#offer-dismiss").addEventListener("click", () => {
  if (!currentOffer) return;
  engine.dismiss(currentOffer.region, performance.now());
  session.event("offer_dismiss", { region: currentOffer.region, afterMs: Math.round(performance.now() - currentOffer.t) });
  hideOffer();
  attentionCopy.textContent = "Dismissed. This paragraph won't prompt again unless you stay much longer.";
});
$("#read-aloud-button").addEventListener("click", readAloud);
$("#recalibrate-button").addEventListener("click", () => dialog.showModal());
$("#close-calibration").addEventListener("click", () => dialog.close());
$("#start-calibration").addEventListener("click", launchCalibration);
$("#toggle-camera-button").addEventListener("click", () => (tracker ? stopTracking() : dialog.showModal()));
$("#load-text").addEventListener("click", () => loadText($("#text-title").value.trim(), $("#text-input").value));
$("#reset-text").addEventListener("click", () => {
  $("#reader-body").innerHTML = sampleHTML;
  $("#reader-title").textContent = sampleTitle;
  $("#text-source").textContent = "Sample reading";
  buildRegions();
});
$("#record-toggle").addEventListener("change", (event) => {
  if (event.target.checked) session.start();
  else session.recording = false;
  $("#export-session").disabled = !session.data;
  updateSessionStats();
});
$("#export-session").addEventListener("click", async () => {
  if (!session.data) return;
  session.data.endedAt = new Date().toISOString();
  try {
    const saved = await api("/api/sessions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(session.data) });
    $("#session-stats").textContent = `Saved ${saved.file}`;
  } catch (error) {
    $("#session-stats").textContent = `Could not save: ${error.message}`;
  }
});

addEventListener("scroll", () => {
  const t = performance.now();
  engine.scroll(t);
  session.scroll(t);
}, { passive: true });
addEventListener("resize", () => {
  engine.setRegions(documentBoxes());
  session.layout();
});
setInterval(() => {
  if (tracker && performance.now() - lastSampleT > 2000) trackingLabel.textContent = "Waiting for gaze samples";
}, 1000);

buildRegions();
checkModel();
setTimeout(() => dialog.showModal(), 350);
