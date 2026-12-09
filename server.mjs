import { createReadStream, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { spawn } from "node:child_process";

const PORT = Number(process.env.PORT || 3000);
const OLLAMA_URL = process.env.OLLAMA_URL || "http://127.0.0.1:11434";
const PROVIDER = process.env.LLM_PROVIDER || "ollama";
const MODEL = PROVIDER === "groq" ? (process.env.GROQ_MODEL || "openai/gpt-oss-20b") : PROVIDER === "openai" ? (process.env.OPENAI_MODEL || "gpt-4o-mini") : (process.env.OLLAMA_MODEL || "qwen2.5:7b");
const publicDir = join(process.cwd(), "public");
const gazeServiceUrl = "http://127.0.0.1:8765/status";
const gazePython = join(process.cwd(), ".venv-gaze", "bin", "python");
const gazeScript = join(process.cwd(), "gaze_service.py");
let gazeProcess = null;
// Random per-run token so other web pages open in the browser cannot embed the webcam preview.
const previewToken = randomBytes(16).toString("hex");
const sessionsDir = join(process.cwd(), "data", "sessions");

const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".bin": "application/octet-stream",
};

function sendJson(response, status, data) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(data));
}

function collectBody(request, limit = 100_000) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > limit) {
        reject(new Error("Request body is too large."));
        request.destroy();
      }
    });
    request.on("end", () => resolve(body));
    request.on("error", reject);
  });
}

function promptFor(mode, passage) {
  const shared = `Use only the passage below. Do not add facts. Keep your answer concise and easy to scan.\n\nPassage:\n${passage}`;
  const instructions = {
    simplify: "Rewrite the passage in plain, clear language. Preserve the meaning. Use no more than 3 sentences.",
    explain: "Explain the main idea and why it matters in 2-3 sentences for an undergraduate reader.",
    define: "Identify up to three potentially unfamiliar terms, then give a brief context-specific definition for each.",
  };
  return `${instructions[mode] || instructions.explain}\n\n${shared}`;
}

async function generateHelp(mode, passage) {
  const started = performance.now();
  if (PROVIDER === "groq") {
    if (!process.env.GROQ_API_KEY) throw new Error("GROQ_API_KEY is not set on the server.");
    const result = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
      body: JSON.stringify({ model: MODEL, messages: [{ role: "user", content: promptFor(mode, passage) }], max_completion_tokens: 512 }),
      signal: AbortSignal.timeout(60000),
    });
    if (!result.ok) throw new Error(`Groq API returned ${result.status}. Check your key, model access, and free-tier limits.`);
    const data = await result.json();
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error("Groq returned no text response.");
    return { text, modelMs: Math.round(performance.now() - started) };
  }
  if (PROVIDER === "openai") {
    if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is not set on the server.");
    const apiResponse = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
      body: JSON.stringify({ model: MODEL, input: promptFor(mode, passage), max_output_tokens: 220, store: false }),
      signal: AbortSignal.timeout(60000),
    });
    if (!apiResponse.ok) throw new Error(`OpenAI API returned ${apiResponse.status}. Check your key, model access, and billing.`);
    const result = await apiResponse.json();
    const text = (result.output || []).flatMap(item => item.content || []).filter(item => item.type === "output_text").map(item => item.text).join("\n").trim();
    if (!text) throw new Error("OpenAI returned no text response.");
    return { text, modelMs: Math.round(performance.now() - started) };
  }
  if (PROVIDER !== "ollama") throw new Error("Unsupported LLM_PROVIDER. Use ollama, groq, or openai.");
  const apiResponse = await fetch(`${OLLAMA_URL}/api/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: MODEL,
      prompt: promptFor(mode, passage),
      stream: false,
      options: { temperature: 0.2, num_predict: 220 },
    }),
  });

  if (!apiResponse.ok) {
    throw new Error(`Ollama returned ${apiResponse.status}. Ensure Ollama is running and ${MODEL} is available.`);
  }

  const result = await apiResponse.json();
  return {
    text: result.response?.trim() || "No response was returned by the local model.",
    modelMs: Math.round(performance.now() - started),
  };
}

async function gazeStatus() {
  try {
    const result = await fetch(gazeServiceUrl, { signal: AbortSignal.timeout(800) });
    return { online: result.ok, ...(await result.json()), preview_token: previewToken };
  } catch {
    return { online: false, state: gazeProcess ? "starting" : "stopped" };
  }
}

async function gazeRequest(path, payload = {}) {
  const result = await fetch(`http://127.0.0.1:8765${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(3000),
  });
  const data = await result.json();
  if (!result.ok) throw new Error(data.error || "The local tracker could not process calibration.");
  return data;
}

function startGazeService() {
  if (gazeProcess && gazeProcess.exitCode === null) return;
  gazeProcess = spawn(gazePython, [gazeScript], { cwd: process.cwd(), env: { ...process.env, PREVIEW_TOKEN: previewToken }, stdio: ["ignore", "pipe", "pipe"] });
  gazeProcess.stdout.on("data", (chunk) => console.log(`[gaze] ${chunk}`));
  gazeProcess.stderr.on("data", (chunk) => console.error(`[gaze] ${chunk}`));
  gazeProcess.on("exit", (code) => {
    console.log(`Gaze service exited with code ${code}`);
    gazeProcess = null;
  });
}

function stopGazeService() {
  if (gazeProcess && gazeProcess.exitCode === null) gazeProcess.kill("SIGTERM");
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host}`);

  if (request.method === "GET" && url.pathname === "/api/status") {
    if (PROVIDER === "groq") {
      sendJson(response, 200, { provider: PROVIDER, online: Boolean(process.env.GROQ_API_KEY), available: Boolean(process.env.GROQ_API_KEY), model: MODEL });
      return;
    }
    if (PROVIDER === "openai") {
      sendJson(response, 200, { provider: PROVIDER, online: Boolean(process.env.OPENAI_API_KEY), available: Boolean(process.env.OPENAI_API_KEY), model: MODEL });
      return;
    }
    try {
      const ollamaResponse = await fetch(`${OLLAMA_URL}/api/tags`);
      const data = await ollamaResponse.json();
      const models = data.models?.map((item) => item.name) || [];
      sendJson(response, 200, { provider: PROVIDER, online: ollamaResponse.ok, model: MODEL, available: models.includes(MODEL) });
    } catch {
      sendJson(response, 200, { provider: PROVIDER, online: false, model: MODEL, available: false });
    }
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/gaze/status") {
    sendJson(response, 200, await gazeStatus());
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/gaze/start") {
    startGazeService();
    sendJson(response, 202, { state: "starting" });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/gaze/stop") {
    stopGazeService();
    sendJson(response, 200, { state: "stopping" });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/gaze/calibration") {
    try {
      const payload = JSON.parse(await collectBody(request));
      const paths = { reset: "/calibration/reset", sample: "/calibration/sample", finish: "/calibration/finish" };
      if (!paths[payload.action]) throw new Error("Invalid calibration action.");
      sendJson(response, 200, await gazeRequest(paths[payload.action], payload));
    } catch (error) {
      sendJson(response, 502, { error: error.message || "Unable to reach the local tracker." });
    }
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/assist") {
    try {
      const payload = JSON.parse(await collectBody(request));
      const passage = String(payload.passage || "").trim();
      const mode = String(payload.mode || "explain");
      if (!passage || !["simplify", "explain", "define"].includes(mode)) {
        sendJson(response, 400, { error: "Provide a passage and a valid assistance mode." });
        return;
      }
      const { text, modelMs } = await generateHelp(mode, passage);
      sendJson(response, 200, { text, modelMs, model: MODEL });
    } catch (error) {
      sendJson(response, 502, { error: error.message || "Unable to reach Ollama." });
    }
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/sessions") {
    try {
      const payload = JSON.parse(await collectBody(request, 50_000_000));
      if (!Array.isArray(payload.samples) || !Array.isArray(payload.events)) throw new Error("Not a session recording.");
      mkdirSync(sessionsDir, { recursive: true });
      const file = `session-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
      writeFileSync(join(sessionsDir, file), JSON.stringify(payload));
      sendJson(response, 200, { file: `data/sessions/${file}` });
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  const requestedPath = url.pathname === "/" ? "/index.html" : url.pathname;
  const filePath = normalize(join(publicDir, requestedPath));
  if (!filePath.startsWith(publicDir) || !existsSync(filePath)) {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
    return;
  }

  response.writeHead(200, {
    "Content-Type": mimeTypes[extname(filePath)] || "application/octet-stream",
    "Cache-Control": "no-store",
  });
  createReadStream(filePath).pipe(response);
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Reading Companion running at http://localhost:${PORT}`);
  console.log(`Model provider: ${PROVIDER}, model: ${MODEL}`);
});

process.on("SIGINT", () => {
  stopGazeService();
  process.exit(0);
});
