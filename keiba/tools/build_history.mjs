// Fits the weights on past races and writes data/settings.json and data/trends.json.
//   node keiba/tools/build_history.mjs <folder of saved JRA result pages (.gz)> [--trends]
// --trends rebuilds only the trend tables; the fit takes about two minutes.
// The pages themselves are not kept in the repository.
import fs from "fs";
import path from "path";
import zlib from "zlib";
import { fileURLToPath } from "url";
import { createRequire } from "module";
import { parseResults, withHistory } from "./results.mjs";
import { makeTrends } from "./trends.mjs";
import { KEYS, loss } from "./lib.mjs";
const M = createRequire(import.meta.url)("../model.js");
const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), "../data"), dir = process.argv[2];
const FROM = "20250101", TEST = "20260601", OWN = KEYS.filter(k => k !== "market" && k !== "cls");

const seen = new Set(), short = {}, races = [];
for (const f of fs.readdirSync(dir).filter(f => f.endsWith(".gz"))) {
  const html = zlib.gunzipSync(fs.readFileSync(path.join(dir, f))).toString();
  if (f.startsWith("pw01skl")) for (const m of html.matchAll(/CNAME=pw01sde\d{2}(\d{12})\d{8}\/..">([^<]*)<\/a><span class="grade_icon"/g)) short[m[1]] = m[2].trim();
  if (/^pw01s(es|de)/.test(f)) for (const r of parseResults(html)) if (!seen.has(r.id)) { seen.add(r.id); races.push(r); }
}
withHistory(races);
const since = races.find((r, i) => races[i + 200]?.date.slice(0, 6) === r.date.slice(0, 6) && !/^G/.test(r.cls)).date; // first month with every race
fs.writeFileSync(path.join(DATA, "trends.json"), JSON.stringify(makeTrends(races, since, short)));
if (process.argv.includes("--trends")) process.exit(0);

// popularity tables from races before `until`
const flat = races.filter(r => !r.jump && r.date >= since && r.horses.some(h => h.pos === 1));
function history(until) {
  const n = Array(18).fill(0), w = Array(18).fill(0), use = flat.filter(r => r.date < until), cell = {};
  for (const r of use) for (const h of r.horses) { n[h.pop - 1]++; if (h.pos === 1) w[h.pop - 1]++; }
  const popWin = n.map((c, i) => +((w[i] + 0.5) / (c + 25)).toFixed(5));
  for (const r of use) {
    const S = r.horses.reduce((s, h) => s + popWin[h.pop - 1], 0), t = (cell[r.cls + r.surface] ??= Array.from({ length: 5 }, () => [20, 20]));
    for (const h of r.horses) { const b = t[M.popBand(h.pop)]; b[1] += popWin[h.pop - 1] / S; if (h.pos === 1) b[0]++; }
  }
  return { popWin, clsAdj: Object.fromEntries(Object.entries(cell).map(([k, t]) => [k, t.map(([a, e]) => +Math.log(a / e).toFixed(3))])) };
}
function samples(list, hist) {
  return list.map(r => {
    const race = { ...r, horses: r.horses.map(h => ({ ...h, odds: h.pop })) }; // the rank is all the model takes from the odds
    const p = M.predict(race, {}, { history: hist }), h = p.rows.map(x => x.horse);
    const X = h.map(() => []);
    for (const k of KEYS) { const v = p.rows.map(x => x.raw[k]), known = v.filter(x => x != null), m = known.reduce((a, b) => a + b, 0) / (known.length || 1); v.forEach((x, i) => X[i].push(x == null ? 0 : x - m)); }
    return { X, h, pay: r.pay, order: [1, 2, 3].map(q => h.findIndex(x => x.pos === q)) };
  });
}
function fit(S, on) {
  const w = KEYS.map(() => 0), m = [...w], v = [...w];
  for (let t = 1; t <= 120; t++) {
    const g = w.map(() => 0); for (const s of S) loss(s, w, g);
    KEYS.forEach((key, k) => { if (!on.includes(key)) return; const d = g[k] / S.length + 1e-3 * w[k]; m[k] = 0.9 * m[k] + 0.1 * d; v[k] = 0.99 * v[k] + 0.01 * d * d; w[k] -= 0.06 * (m[k] / (1 - 0.9 ** t)) / (Math.sqrt(v[k] / (1 - 0.99 ** t)) + 1e-8); });
  }
  return w;
}
function check(name, S, w) {
  let tan = 0, tr = 0, fuku = 0, fr = 0, L = 0;
  for (const s of S) { L += loss(s, w); const u = s.X.map(x => x.reduce((a, v, k) => a + v * w[k], 0)), h = s.h[u.indexOf(Math.max(...u))]; if (h.pos === 1) tan++; tr += s.pay.tan[h.no] || 0; if (s.pay.fuku[h.no]) fuku++; fr += s.pay.fuku[h.no] || 0; }
  const n = S.length, r = { races: n, tanHit: +(tan / n).toFixed(3), tanRet: +(tr / n / 100).toFixed(3), fukuHit: +(fuku / n).toFixed(3), fukuRet: +(fr / n / 100).toFixed(3) };
  console.log(name, "loss", (L / n).toFixed(4), JSON.stringify(r)); return r;
}
const pick = w => Object.fromEntries(KEYS.map((k, i) => [k, +w[i].toFixed(4)]));
const old = history(TEST), train = samples(flat.filter(r => r.date >= FROM && r.date < TEST), old), test = samples(flat.filter(r => r.date >= TEST), old);
console.log("train", train.length, "test", test.length, "all", flat.length, "since", since);
check("hand-set", test, KEYS.map(k => M.WEIGHTS[k]));
check("popularity", test, KEYS.map(k => (k === "market" ? 1 : 0)));
const noOdds = check("no odds", test, fit(train, OWN)), full = check("full", test, fit(train, KEYS));
// the published weights use every race; training and paddock cannot be tested, so with odds they count for little
const now = history("99999999"), S = samples(flat.filter(r => r.date >= FROM), now);
fs.writeFileSync(path.join(DATA, "settings.json"), JSON.stringify({
  version: 1, nextCheck: 300, history: now, weights: { ...pick(fit(S, KEYS)), training: 0.08, paddock: 0.16 }, noOdds: { ...pick(fit(S, OWN)), market: 0, cls: 0 }, test: { from: TEST, full, noOdds },
  note: `過去${S.length.toLocaleString()}レースで重みを調整しました。`,
}, null, 1) + "\n");
