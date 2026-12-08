const regions = [...document.querySelectorAll(".reading-region")];
const $ = (selector) => document.querySelector(selector);
const response = $("#response");
const regionLabel = $("#region-label");
const attentionCopy = $("#attention-copy");
const signalChip = $("#signal-chip");
const dismissSuggestion = $("#dismiss-suggestion");
const modelStatus = $("#model-status");
const dialog = $("#calibration-dialog");
const gazeCursor = $("#gaze-cursor");
const trackingDot = $("#tracking-dot");
const trackingLabel = $("#tracking-label");

let activeRegion;
let samples = [];
let dwellStarted;
let suggestedFor;
let speaking = false;
let serviceStarted = false;
let calibrating = false;
let previewTimer;

function selectRegion(region, source = "manual") {
  if (!region) return;
  regions.forEach((item) => item.classList.toggle("active", item === region));
  activeRegion = region;
  regionLabel.textContent = `Region ${region.dataset.region}`;
  $("#reading-progress").textContent = `Region ${region.dataset.region} of ${regions.length}`;
  if (source === "manual") {
    attentionCopy.textContent = "Region selected. Choose the kind of help you want.";
    signalChip.textContent = "Selected";
    signalChip.classList.remove("ready");
  }
}

function regionAt(x, y) {
  return regions.find((region) => {
    const box = region.getBoundingClientRect();
    return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
  });
}

function median(values) {
  const ordered = [...values].sort((a, b) => a - b);
  return ordered[Math.floor(ordered.length / 2)];
}

function offerHelp(region) {
  if (!region || suggestedFor === region.dataset.region) return;
  suggestedFor = region.dataset.region;
  selectRegion(region, "gaze");
  regions.forEach((item) => item.classList.toggle("attention", item === region));
  attentionCopy.textContent = "You have stayed with this region for a moment. Assistance is ready when you want it.";
  signalChip.textContent = "Help available";
  signalChip.classList.add("ready");
  dismissSuggestion.hidden = false;
}

function consumeGaze(gaze) {
  const x = gaze.x * innerWidth;
  const y = gaze.y * innerHeight;
  samples.push({ x, y });
  if (samples.length > 16) samples.shift();
  const smoothX = median(samples.map((point) => point.x));
  const smoothY = median(samples.map((point) => point.y));
  gazeCursor.style.left = `${smoothX}px`;
  gazeCursor.style.top = `${smoothY}px`;
  gazeCursor.classList.add("visible");
  const calibrationCursor = $("#calibration-gaze-cursor");
  if (calibrationCursor) {
    calibrationCursor.style.left = `${smoothX}px`;
    calibrationCursor.style.top = `${smoothY}px`;
    calibrationCursor.classList.add("visible");
  }
  trackingDot.classList.add("active");
  trackingLabel.textContent = "Calibrated gaze signal detected";
  const region = regionAt(smoothX, smoothY);
  if (!region) { dwellStarted = null; return; }
  if (activeRegion !== region) { selectRegion(region, "gaze"); dwellStarted = performance.now(); }
  if (!dwellStarted) dwellStarted = performance.now();
  if (performance.now() - dwellStarted > 1800) offerHelp(region);
}

async function api(url, options) {
  const result = await fetch(url, options);
  const body = await result.json();
  if (!result.ok) throw new Error(body.error || "Request failed.");
  return body;
}

async function checkModel() {
  try {
    const model = await api("/api/status");
    modelStatus.textContent = model.online && model.available ? `${model.model} ready` : "Ollama unavailable";
    modelStatus.classList.toggle("offline", !(model.online && model.available));
  } catch { modelStatus.textContent = "Ollama unavailable"; modelStatus.classList.add("offline"); }
}

async function gazeStatus() { return api("/api/gaze/status"); }

async function checkGaze() {
  try {
    const gaze = await gazeStatus();
    if (!gaze.online) {
      trackingLabel.textContent = serviceStarted ? "Opening local tracker" : "Camera not started";
      trackingDot.classList.remove("active");
      return;
    }
    if (gaze.state === "error") {
      trackingLabel.textContent = "Camera unavailable";
      attentionCopy.textContent = gaze.message || "The local tracker could not access the webcam.";
      trackingDot.classList.remove("active");
      return;
    }
    if (gaze.state === "calibrating") { trackingLabel.textContent = "Calibrating gaze signal"; return; }
    if (gaze.state === "tracking" && gaze.status) consumeGaze(gaze);
    if (gaze.state !== "tracking" || !gaze.status) {
      trackingLabel.textContent = gaze.message || "Face not detected";
      trackingDot.classList.remove("active");
    }
  } catch { trackingLabel.textContent = "Gaze service unavailable"; }
}

function wait(milliseconds) { return new Promise((resolve) => setTimeout(resolve, milliseconds)); }

async function waitForTracker() {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const gaze = await gazeStatus();
    if (gaze.online && gaze.face_detected && gaze.state !== "error") return;
    if (gaze.state === "error") throw new Error(gaze.message || "The camera could not start.");
    $("#camera-preview").hidden = false;
    $("#calibration-instructions").textContent = gaze.message === "Face not detected"
      ? "Center your face in the webcam and make sure the room is well lit."
      : "Opening the local camera. Keep your face centered.";
    await wait(200);
  }
  throw new Error("Your face was not detected. Check that the webcam is unobstructed and that you are facing it.");
}

function calibrationTargets() {
  const xs = [0.04, 0.16, 0.28, 0.39, 0.5, 0.61, 0.72, 0.84, 0.96];
  const ys = [0.05, 0.2, 0.35, 0.5, 0.65, 0.8, 0.95];
  return ys.flatMap((y) => xs.map((x) => ({ x, y })));
}

async function sendCalibration(action, payload = {}) {
  return api("/api/gaze/calibration", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, ...payload }),
  });
}

async function runCalibration() {
  const targets = calibrationTargets();
  const reset = await sendCalibration("reset", { preserve: true });
  const stage = $("#calibration-stage");
  stage.innerHTML = '<div id="calibration-gaze-cursor" aria-hidden="true"></div>';
  const finishButton = $("#finish-calibration");
  let captures = reset.samples || 0;
  finishButton.hidden = false;
  finishButton.disabled = captures < 9;
  $("#calibration-progress").textContent = `${captures} samples · ${targets.length} grid points`;
  $("#calibration-instructions").textContent = "Look at any green dot, then click it. The red ring is the live predicted gaze location.";

  await new Promise((resolve) => {
    let finishing = false;
    for (const target of targets) {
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
        $("#calibration-instructions").textContent = "Keep looking at this dot while the correction is captured.";
        try {
          await wait(750);
          const result = await sendCalibration("sample", target);
          dot.classList.remove("current");
          dot.disabled = false;
          captures = result.samples;
          finishButton.disabled = !result.calibrated;
          const error = result.error === undefined ? "building initial mapping" : `last correction: ${(result.error * 100).toFixed(1)}% screen error`;
          $("#calibration-progress").textContent = `${captures} samples · ${error}`;
          $("#calibration-instructions").textContent = "Keep correcting green dots across the screen, especially where the red ring is off.";
        } catch (error) {
          dot.disabled = false;
          dot.classList.remove("current");
          $("#calibration-instructions").textContent = `Could not capture this dot: ${error.message}`;
        }
      });
      stage.append(dot);
    }
    finishButton.onclick = async () => {
      if (finishButton.disabled || finishing) return;
      finishing = true;
      finishButton.disabled = true;
      $("#calibration-instructions").textContent = "Saving the local calibration...";
      try {
        await sendCalibration("finish");
        $("#calibration-progress").textContent = "Calibration complete";
        $("#calibration-instructions").textContent = "Gaze tracking is ready.";
        await wait(500);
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
  serviceStarted = true;
  const button = $("#start-calibration");
  button.disabled = true;
  button.textContent = "Opening camera...";
  $("#calibration-instructions").textContent = "Allow browser camera access, then keep your face centered.";
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: false });
    stream.getTracks().forEach((track) => track.stop());
    // macOS needs a brief release period before OpenCV can take the webcam.
    await wait(900);
    await fetch("/api/gaze/start", { method: "POST" });
    clearInterval(previewTimer);
    previewTimer = setInterval(() => { $("#camera-preview").src = `http://127.0.0.1:8765/preview.jpg?t=${Date.now()}`; }, 180);
    await waitForTracker();
    clearInterval(previewTimer);
    $("#camera-preview").hidden = true;
    button.textContent = "Calibrating...";
    await runCalibration();
  } catch (error) {
    $("#calibration-instructions").textContent = `Camera setup could not finish: ${error.message}`;
    $("#calibration-progress").textContent = "Manual selection remains available";
  } finally {
    calibrating = false;
    button.disabled = false;
    button.textContent = "Recalibrate";
  }
}

async function requestHelp(mode) {
  if (!activeRegion) { response.innerHTML = "<p>Select a reading region first.</p>"; return; }
  document.querySelectorAll(".help-button").forEach((button) => (button.disabled = true));
  response.innerHTML = "<p>Thinking locally...</p>";
  try {
    const body = await api("/api/assist", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode, passage: activeRegion.textContent.trim() }) });
    response.textContent = body.text;
  } catch (error) { response.innerHTML = `<p>${error.message}</p>`; }
  finally { document.querySelectorAll(".help-button").forEach((button) => (button.disabled = false)); }
}

function readAloud() {
  if (!activeRegion || !("speechSynthesis" in window)) return;
  if (speaking) { speechSynthesis.cancel(); speaking = false; $("#read-aloud-button").textContent = "Read aloud"; return; }
  const utterance = new SpeechSynthesisUtterance(activeRegion.textContent.trim());
  utterance.rate = 0.94;
  utterance.onend = () => { speaking = false; $("#read-aloud-button").textContent = "Read aloud"; };
  speaking = true; $("#read-aloud-button").textContent = "Stop audio"; speechSynthesis.speak(utterance);
}

regions.forEach((region) => region.addEventListener("click", () => selectRegion(region)));
document.querySelectorAll("[data-mode]").forEach((button) => button.addEventListener("click", () => requestHelp(button.dataset.mode)));
$("#read-aloud-button").addEventListener("click", readAloud);
$("#recalibrate-button").addEventListener("click", () => dialog.showModal());
$("#close-calibration").addEventListener("click", () => dialog.close());
$("#start-calibration").addEventListener("click", launchCalibration);
$("#toggle-camera-button").addEventListener("click", async () => {
  if (!serviceStarted) { dialog.showModal(); return; }
  await fetch("/api/gaze/stop", { method: "POST" });
  serviceStarted = false; samples = []; gazeCursor.classList.remove("visible");
  attentionCopy.textContent = "Gaze tracking is paused. You can still choose a region manually.";
  signalChip.textContent = "Paused"; signalChip.classList.remove("ready");
});
dismissSuggestion.addEventListener("click", () => {
  suggestedFor = null; regions.forEach((region) => region.classList.remove("attention"));
  attentionCopy.textContent = "Suggestion dismissed. Continue reading at your own pace.";
  signalChip.textContent = "Tracking"; signalChip.classList.remove("ready"); dismissSuggestion.hidden = true; dwellStarted = performance.now();
});

checkModel(); checkGaze(); setInterval(checkGaze, 150);
setTimeout(() => dialog.showModal(), 350);
