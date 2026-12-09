// Measures assistance response latency against the running app server
// (which calls the local Ollama model), for each mode over the sample text.
//
// Run: npm start   (in another terminal)
//      npm run eval:latency  [--url http://localhost:3000] [--repeats 3]

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { args, fixed, median, quantile, table, writeJSON, writeText } from "./lib.mjs";

const options = args({ url: "http://127.0.0.1:3000", repeats: 3, out: "eval/results" });
const html = readFileSync("public/index.html", "utf8");
const passages = [...html.matchAll(/<p class="reading-region">([\s\S]*?)<\/p>/g)].map((match) => match[1].replace(/&#39;/g, "'").trim());

const status = await fetch(`${options.url}/api/status`).then((r) => r.json()).catch(() => null);
if (!status?.online || !status.available) {
  console.error(`The app server at ${options.url} has no configured model. Check the server and provider configuration.`);
  process.exit(1);
}

const results = [];
// One unmeasured request so model load time does not count against the first mode.
await fetch(`${options.url}/api/assist`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: "explain", passage: passages[0] }) });
for (const mode of ["simplify", "explain", "define"]) {
  for (let repeat = 0; repeat < options.repeats; repeat += 1) {
    for (const passage of passages) {
      const started = performance.now();
      const response = await fetch(`${options.url}/api/assist`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode, passage }) });
      const body = await response.json();
      results.push({ mode, ok: response.ok, totalMs: performance.now() - started, modelMs: body.modelMs, chars: body.text?.length || 0 });
      process.stdout.write(".");
    }
  }
}
console.log();
const rows = ["simplify", "explain", "define"].map((mode) => {
  const runs = results.filter((r) => r.mode === mode && r.ok);
  const total = runs.map((r) => r.totalMs);
  return [mode, runs.length, `${fixed(median(total) / 1000, 2)} s`, `${fixed(quantile(total, 0.9) / 1000, 2)} s`, `${fixed(Math.max(...total) / 1000, 2)} s`, Math.round(median(runs.map((r) => r.chars)))];
});
const md = `## Assistance latency

Model: ${status.model} via ${status.provider || "unknown provider"}. ${passages.length} sample paragraphs × ${options.repeats} repeats per mode, after one warm-up request. Round trip measured from the client.

${table(["Mode", "Requests", "Median", "p90", "Max", "Median reply length (chars)"], rows)}
`;
writeJSON(join(options.out, "latency.json"), { generatedAt: new Date().toISOString(), model: status.model, results });
writeText(join(options.out, "latency.md"), md);
console.log(md);
