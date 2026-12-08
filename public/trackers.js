// Gaze tracker backends. Both expose the same interface so the reader does
// not care where gaze comes from:
//   start(onSample)          begin streaming {t, x, y} in viewport pixels (x/y null = no face)
//   waitUntilReady(onStatus) resolve once a face is visible
//   calibrate(x, y)          record a calibration target at viewport pixels; returns {samples, calibrated, error}
//   finishCalibration()
//   stop()
//
// WebGazer (default) is what the project abstract describes and what the
// WebQAmGaze dataset was recorded with. The MediaPipe backend talks to the
// optional local Python service (gaze_service.py) and only works on macOS.

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(url, options) {
  const result = await fetch(url, options);
  const body = await result.json();
  if (!result.ok) throw new Error(body.error || "Request failed.");
  return body;
}

export class WebGazerTracker {
  name = "webgazer";
  label = "WebGazer (in browser)";
  samples = 0;

  async start(onSample) {
    const webgazer = window.webgazer;
    if (!webgazer) throw new Error("WebGazer did not load. Check that /vendor/webgazer.js exists.");
    this.webgazer = webgazer;
    // Nothing is written to localStorage/IndexedDB: calibration lives in memory only.
    webgazer.saveDataAcrossSessions(false);
    webgazer.params.showVideoPreview = true;
    webgazer.setRegression("ridge");
    webgazer.setGazeListener((data) => {
      const t = performance.now();
      if (data) onSample({ t, x: data.x, y: data.y });
      else onSample({ t, x: null, y: null });
    });
    await webgazer.begin();
    // Train only on explicit calibration clicks; mouse movement is a poor gaze proxy while reading.
    webgazer.removeMouseEventListeners();
    webgazer.showPredictionPoints(false);
    webgazer.applyKalmanFilter(true);
    this.moveVideoInto(document.querySelector("#calibration-dialog"));
  }

  // A modal <dialog> sits in the top layer, so WebGazer's preview must live inside it to be visible.
  moveVideoInto(container) {
    const video = document.querySelector("#webgazerVideoContainer");
    if (video && container && video.parentElement !== container) container.append(video);
  }

  async waitUntilReady(onStatus) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const video = document.querySelector("#webgazerVideoFeed");
      if (video && video.readyState >= 2) {
        onStatus("Camera ready. Keep your face inside the box.");
        return;
      }
      onStatus("Starting the camera and loading the face model...");
      await wait(200);
    }
    throw new Error("The camera did not start. Check browser camera permission.");
  }

  async calibrate(x, y) {
    let error;
    const prediction = await this.webgazer.getCurrentPrediction();
    if (prediction && this.samples >= 9) error = Math.hypot(prediction.x - x, prediction.y - y) / Math.hypot(innerWidth, innerHeight);
    // Several samples per dot while the user keeps looking at it.
    for (let index = 0; index < 5; index += 1) {
      this.webgazer.recordScreenPosition(x, y, "click");
      await wait(110);
    }
    this.samples += 1;
    return { samples: this.samples, calibrated: this.samples >= 9, error };
  }

  async finishCalibration() {
    if (this.samples < 9) throw new Error("Capture at least 9 calibration points.");
    this.webgazer.showVideoPreview(false).showFaceOverlay(false).showFaceFeedbackBox(false);
  }

  async stop() {
    if (!this.webgazer) return;
    this.webgazer.end();
    this.webgazer = null;
    this.samples = 0;
    document.querySelector("#webgazerVideoContainer")?.remove();
  }
}

export class MediaPipeTracker {
  name = "mediapipe";
  label = "MediaPipe (local Python service, macOS)";

  async start(onSample) {
    // Probe the camera so the browser shows its permission prompt, then hand it to the service.
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: false });
    stream.getTracks().forEach((track) => track.stop());
    await wait(900); // macOS needs a brief release period before ffmpeg can take the webcam.
    await fetch("/api/gaze/start", { method: "POST" });
    this.onSample = onSample;
    this.timer = setInterval(() => this.poll(), 100);
  }

  async poll() {
    try {
      const gaze = await api("/api/gaze/status");
      this.status = gaze;
      if (gaze.state !== "tracking") return;
      const t = performance.now();
      if (gaze.status) this.onSample({ t, x: gaze.x * innerWidth, y: gaze.y * innerHeight });
      else this.onSample({ t, x: null, y: null });
    } catch {
      this.status = { online: false };
    }
  }

  async waitUntilReady(onStatus, preview) {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const gaze = this.status || {};
      if (gaze.state === "error") throw new Error(gaze.message || "The camera could not start.");
      if (gaze.online && gaze.face_detected) {
        if (preview) preview.hidden = true;
        return;
      }
      if (preview && gaze.preview_token) {
        preview.hidden = false;
        preview.src = `http://127.0.0.1:8765/preview.jpg?token=${gaze.preview_token}&t=${Date.now()}`;
      }
      onStatus(gaze.message === "Face not detected" ? "Center your face in the webcam and make sure the room is well lit." : "Opening the local camera. Keep your face centered.");
      await wait(250);
    }
    throw new Error("Your face was not detected. Check that the webcam is unobstructed and that you are facing it.");
  }

  async calibrate(x, y) {
    if (!this.reset) {
      await this.send("reset", { preserve: false });
      this.reset = true;
    }
    await wait(750);
    return this.send("sample", { x: x / innerWidth, y: y / innerHeight });
  }

  async finishCalibration() {
    await this.send("finish");
  }

  send(action, payload = {}) {
    return api("/api/gaze/calibration", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...payload }),
    });
  }

  async stop() {
    clearInterval(this.timer);
    this.reset = false;
    await fetch("/api/gaze/stop", { method: "POST" });
  }
}

// The mouse pointer stands in for gaze. For demos without a camera and for
// end-to-end testing of the offer flow; no calibration needed.
export class MouseTracker {
  name = "mouse";
  label = "Mouse as gaze (demo)";
  needsCalibration = false;

  async start(onSample) {
    this.point = null;
    this.move = (event) => { this.point = { x: event.clientX, y: event.clientY }; };
    addEventListener("mousemove", this.move);
    this.timer = setInterval(() => {
      const t = performance.now();
      onSample(this.point ? { t, ...this.point } : { t, x: null, y: null });
    }, 33);
  }

  async waitUntilReady() {}
  async calibrate() { return { samples: 0, calibrated: true }; }
  async finishCalibration() {}

  async stop() {
    clearInterval(this.timer);
    removeEventListener("mousemove", this.move);
  }
}

export const TRACKERS = { webgazer: WebGazerTracker, mediapipe: MediaPipeTracker, mouse: MouseTracker };
