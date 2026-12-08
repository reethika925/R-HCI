#!/usr/bin/env python3
"""Lightweight local webcam gaze service for the Reading Companion."""

import json
import os
import signal
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import cv2
import mediapipe as mp
import numpy as np

state_lock = threading.Lock()
state = {"state": "starting", "status": False, "face_detected": False, "message": "Opening webcam"}
feature_lock = threading.Lock()
feature_history = []
latest_preview = None
calibration_samples = []
model = None
running = True
PREVIEW_TOKEN = os.environ.get("PREVIEW_TOKEN", "")


def update_state(**values):
    with state_lock:
        state.update(values)


def snapshot_state():
    with state_lock:
        return dict(state)


def read_json(request):
    size = int(request.headers.get("Content-Length", "0"))
    if size > 10_000:
        raise ValueError("Request body is too large")
    return json.loads(request.rfile.read(size) or b"{}")


def eye_features(landmarks):
    """Return scale-resistant iris and eye-position features."""
    def center(indices):
        points = np.array([(landmarks[index].x, landmarks[index].y) for index in indices])
        return points.mean(axis=0)

    left_iris = center(range(468, 473))
    right_iris = center(range(473, 478))
    left_eye = center((33, 133))
    right_eye = center((362, 263))
    eye_span = max(float(np.linalg.norm(right_eye - left_eye)), 0.01)
    face_center = (left_eye + right_eye) / 2
    return np.array([
        *(left_iris - left_eye) / eye_span,
        *(right_iris - right_eye) / eye_span,
        *face_center,
        eye_span,
    ], dtype=np.float64)


def design_matrix(features):
    features = np.asarray(features, dtype=np.float64)
    return np.column_stack((features, features[:, :4] ** 2, np.ones(len(features))))


def median_feature():
    with feature_lock:
        if not feature_history:
            return None
        recent = np.asarray(feature_history[-12:], dtype=np.float64)
    return np.median(recent, axis=0)


def fit_model():
    global model
    if len(calibration_samples) < 9:
        return False
    features = np.asarray([sample[0] for sample in calibration_samples])
    targets = np.asarray([sample[1] for sample in calibration_samples])
    matrix = design_matrix(features)
    model = np.linalg.solve(matrix.T @ matrix + np.eye(matrix.shape[1]) * 0.0005, matrix.T @ targets)
    return True


def reset_calibration(preserve=True):
    global calibration_samples, model
    if not preserve:
        calibration_samples = []
        model = None
    update_state(state="calibrating", status=False, message="Look at each dot until it moves")


def record_sample(payload):
    feature = median_feature()
    if feature is None:
        raise ValueError("Face not detected. Center your face in the webcam and try again.")
    x, y = float(payload["x"]), float(payload["y"])
    if not 0 <= x <= 1 or not 0 <= y <= 1:
        raise ValueError("Calibration coordinates must be normalized")
    target = np.array([x, y], dtype=np.float64)
    prediction = None
    if model is not None:
        prediction = design_matrix(feature.reshape(1, -1))[0] @ model
    calibration_samples.append((feature, target))
    calibrated = fit_model()
    result = {"samples": len(calibration_samples), "calibrated": calibrated}
    if prediction is not None:
        result["error"] = float(np.linalg.norm(prediction - target))
    return result


def finish_calibration():
    if len(calibration_samples) < 9:
        raise ValueError("At least 9 calibration targets are required")
    fit_model()
    update_state(state="tracking", status=False, message="Calibration complete. Looking for your face.")


class StatusHandler(BaseHTTPRequestHandler):
    def send_json(self, code, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/status":
            self.send_json(200, snapshot_state())
            return
        if self.path.startswith("/preview.jpg"):
            # Only the Reading Companion page knows the token; the preview stops once tracking starts.
            if not PREVIEW_TOKEN or f"token={PREVIEW_TOKEN}" not in self.path:
                self.send_error(403)
                return
            with feature_lock:
                image = latest_preview
            if image is None:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(image)))
            self.end_headers()
            self.wfile.write(image)
            return
        self.send_error(404)

    def do_POST(self):
        try:
            payload = read_json(self)
            if self.path == "/calibration/reset":
                reset_calibration(bool(payload.get("preserve", True)))
                self.send_json(200, {"ok": True, "samples": len(calibration_samples), "calibrated": model is not None})
            elif self.path == "/calibration/sample":
                self.send_json(200, {"ok": True, **record_sample(payload)})
            elif self.path == "/calibration/finish":
                finish_calibration()
                self.send_json(200, {"ok": True, "samples": len(calibration_samples)})
            else:
                self.send_error(404)
        except (KeyError, TypeError, ValueError) as error:
            self.send_json(400, {"ok": False, "error": str(error)})

    def log_message(self, _format, *_args):
        return


def start_status_server():
    server = ThreadingHTTPServer(("127.0.0.1", 8765), StatusHandler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


class MacCameraStream:
    """Read the MacBook camera through AVFoundation, avoiding OpenCV black frames."""

    width = 640
    height = 480

    def __init__(self):
        command = [
            "ffmpeg", "-loglevel", "error", "-f", "avfoundation", "-framerate", "30",
            "-video_size", "640x480", "-pixel_format", "uyvy422", "-i", "0:none",
            "-f", "rawvideo", "-pix_fmt", "bgr24", "pipe:1",
        ]
        self.process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=self.width * self.height * 6)

    def read(self):
        size = self.width * self.height * 3
        chunks = []
        remaining = size
        while remaining:
            chunk = self.process.stdout.read(remaining)
            if not chunk:
                return False, None
            chunks.append(chunk)
            remaining -= len(chunk)
        raw = b"".join(chunks)
        if len(raw) != size:
            return False, None
        return True, np.frombuffer(raw, dtype=np.uint8).reshape((self.height, self.width, 3))

    def close(self):
        if self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=2)
            except subprocess.TimeoutExpired:
                self.process.kill()


def capture_loop():
    global feature_history, latest_preview
    try:
        camera = MacCameraStream()
    except OSError:
        update_state(state="error", status=False, message="The webcam could not be opened. Close other camera apps and allow Terminal to use the camera.")
        return
    face_mesh = mp.solutions.face_mesh.FaceMesh(
        static_image_mode=False, max_num_faces=1, refine_landmarks=True,
        min_detection_confidence=0.35, min_tracking_confidence=0.35,
    )
    update_state(state="ready", status=False, message="Camera ready")
    try:
        while running:
            ok, frame = camera.read()
            if not ok:
                update_state(state="ready", status=False, message="Waiting for a webcam frame")
                time.sleep(0.03)
                continue
            if model is None:
                preview = cv2.resize(frame, (320, 180))
                encoded, image = cv2.imencode(".jpg", preview, [cv2.IMWRITE_JPEG_QUALITY, 75])
                if encoded:
                    with feature_lock:
                        latest_preview = image.tobytes()
            elif latest_preview is not None:
                with feature_lock:
                    latest_preview = None
            result = face_mesh.process(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))
            if not result.multi_face_landmarks:
                update_state(status=False, face_detected=False, message="Face not detected")
                continue
            feature = eye_features(result.multi_face_landmarks[0].landmark)
            with feature_lock:
                feature_history.append(feature)
                if len(feature_history) > 30:
                    feature_history.pop(0)
            if model is not None:
                point = design_matrix(feature.reshape(1, -1))[0] @ model
                update_state(state="tracking", status=True, face_detected=True, x=float(np.clip(point[0], 0, 1)), y=float(np.clip(point[1], 0, 1)), message="Calibrated gaze signal detected")
            else:
                update_state(face_detected=True, message="Face detected. Ready to calibrate.")
    finally:
        face_mesh.close()
        camera.close()


def shutdown(_signal, _frame):
    global running
    running = False


signal.signal(signal.SIGTERM, shutdown)
signal.signal(signal.SIGINT, shutdown)
status_server = start_status_server()
threading.Thread(target=capture_loop, daemon=True).start()

try:
    while running:
        time.sleep(0.1)
finally:
    update_state(state="stopped", status=False)
    status_server.shutdown()
