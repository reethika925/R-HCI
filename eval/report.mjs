// Combines the per-analysis markdown written by the eval scripts into one report.
import { existsSync, readFileSync } from "node:fs";
import { writeText } from "./lib.mjs";

const parts = ["webqamgaze", "simulation", "latency"].map((name) => `eval/results/${name}.md`).filter(existsSync);
const report = `# Evaluation results

Generated ${new Date().toISOString().slice(0, 10)} by \`npm run eval\` (and \`npm run eval:latency\` for the latency section).
Every number below comes from \`public/attention.js\`, the same engine the browser runs.

${parts.map((path) => readFileSync(path, "utf8")).join("\n")}`;
writeText("eval/results/REPORT.md", report);
console.log(`Wrote eval/results/REPORT.md from ${parts.length} sections`);
