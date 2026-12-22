#!/usr/bin/env node
// Fit the prediction weights (coef.js) on past races: for 1着, 2着 and 3着 separately, find the feature
// weights that make the actual results most likely (conditional logit, Newton's method, light ridge penalty).
//   node kyotei/tools/fit_model.js BT.json [--before 2026-11-01] [--out kyotei/coef.js]
"use strict";
const fs = require("fs");
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const outPath = opt("--out");
if (outPath && !fs.existsSync(outPath)) fs.writeFileSync(outPath, "module.exports = [];\n");
const { M, loadRaces } = require("./races.js");
const RIDGE = 2;

const before = opt("--before", "9999");
const races = loadRaces(args[0]).filter(r => r.date < before);
const data = races.map(r => ({ X: M.features(r.form, r.venueIn), t: r.tri.split("-").map(n => n - 1) }));
const K = M.FEATURES.length;

function solve(A, b) { // Gaussian elimination
  const n = b.length, m = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(m[r][i]) > Math.abs(m[p][i])) p = r;
    [m[i], m[p]] = [m[p], m[i]];
    for (let r = i + 1; r < n; r++) { const f = m[r][i] / m[i][i]; for (let c = i; c <= n; c++) m[r][c] -= f * m[i][c]; }
  }
  const x = Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) { x[i] = m[i][n]; for (let c = i + 1; c < n; c++) x[i] -= m[i][c] * x[c]; x[i] /= m[i][i]; }
  return x;
}
function fitStage(stage) {
  let w = Array(K).fill(0);
  for (let it = 0; it < 25; it++) {
    const g = w.map(v => -RIDGE * v), H = w.map((_, i) => w.map((_, j) => (i === j ? RIDGE : 0)));
    for (const { X, t } of data) {
      const alive = [0, 1, 2, 3, 4, 5].filter(b => !t.slice(0, stage).includes(b));
      const e = alive.map(b => Math.exp(X[b].reduce((s, v, i) => s + v * w[i], 0))), S = e.reduce((s, v) => s + v, 0);
      const mu = Array(K).fill(0);
      alive.forEach((b, a) => { for (let i = 0; i < K; i++) mu[i] += e[a] / S * X[b][i]; });
      for (let i = 0; i < K; i++) g[i] += X[t[stage]][i] - mu[i];
      alive.forEach((b, a) => {
        const p = e[a] / S;
        for (let i = 0; i < K; i++) { const di = p * (X[b][i] - mu[i]); if (di) for (let j = 0; j < K; j++) H[i][j] += di * (X[b][j] - mu[j]); }
      });
    }
    const d = solve(H, g);
    w = w.map((v, i) => v + d[i]);
    if (Math.max(...d.map(Math.abs)) < 1e-6) break;
  }
  return w.map(v => +v.toFixed(4));
}
const coef = [0, 1, 2].map(fitStage);
console.log(`${races.length} races ${races[0].date}〜${races[races.length - 1].date}`);
M.FEATURES.forEach((f, i) => console.log(f.padEnd(12), coef.map(c => c[i].toFixed(3).padStart(8)).join("")));
if (outPath) {
  fs.writeFileSync(outPath, `// Made by tools/fit_model.js from ${races.length} races (${races[0].date}〜${races[races.length - 1].date}). Do not edit by hand.
// One row per finishing place (1着, 2着, 3着); columns: ${M.FEATURES.join(", ")}
(function (root) {
  const COEF = [
${coef.map(c => "    [" + c.join(", ") + "],").join("\n")}
  ];
  if (typeof module !== "undefined" && module.exports) module.exports = COEF;
  else root.KyoteiCoef = COEF;
})(typeof window !== "undefined" ? window : globalThis);
`);
}
