// races (see results.mjs) → data/trends.json: counts only, no horse or jockey names.
import { createRequire } from "module";
const M = createRequire(import.meta.url)("../model.js");
export const STYLES = ["逃げ", "先行", "差し", "追込"];
const row = () => [0, 0, 0]; // runners, winners, in the first three
const table = n => Array.from({ length: n }, row);
function count(cell, h) { cell[0]++; if (h.pos === 1) cell[1]++; if (h.pos >= 1 && h.pos <= 3) cell[2]++; }

export const emptyTrends = () => ({ from: "", to: "", groups: {}, races: {} });
// Adds one race. horses need pop, gate, age, pos and `past` as it stood before the race. `name` groups graded races.
export function addRace(t, r, name, group = true) {
  if (r.jump || !r.horses.some(h => h.pos === 1)) return;
  if (group) {
    if (!t.from || r.date < t.from) t.from = r.date;
    for (const key of ["all", `${r.venue}${r.surface}${r.dist}`, `${r.cls}${r.surface}`]) {
      const g = (t.groups[key] ??= { n: 0, pop: table(18), gate: table(8), style: table(4) });
      g.n++;
      for (const h of r.horses) {
        count(g.pop[h.pop - 1], h); count(g.gate[h.gate - 1], h);
        const s = STYLES.indexOf(M.runningStyle(h)?.style); if (s >= 0) count(g.style[s], h);
      }
    }
  }
  if (r.date > t.to) t.to = r.date;
  if (/^G/.test(r.cls)) {
    const top = [1, 2, 3].map(p => r.horses.find(h => h.pos === p)), list = (t.races[name] ??= []);
    list.push([+r.date.slice(0, 4), r.cls, `${r.venue}${r.surface}${r.dist}`, r.horses.length, ...top.map(h => (h ? [h.pop, h.gate, h.age] : null))]);
    list.sort((a, b) => b[0] - a[0]).splice(10);
  }
}
// The same race under names that share no spelling: sponsors came and went.
const SAME = [["大阪杯", "産経大阪杯"], ["産経賞セントウルS", "セントウルステークス"], ["フジTVスプリングS", "スプリングステークス"], ["夕刊フジオーシャンS", "オーシャンステークス"],
  ["東海テレビ杯金鯱賞", "金鯱賞"], ["東海テレビ杯東海S", "東海ステークス"], ["東京中日S杯武蔵野S", "武蔵野ステークス"], ["報知杯弥生賞", "報知弥生ディープ記念"], ["トヨタ賞中京記念", "中京記念"],
  ["アーリントンカップ", "チャーチルダウンズC"], ["毎日放送賞スワンS", "MBS賞スワンS"], ["アイルランド府中牝馬", "アイルランドT"]];
// shortName: race id → the spelling in JRA's race lists. A race is listed under its newest spelling.
export function makeTrends(races, since, shortName = {}) {
  const seen = {}, entry = {}, t = emptyTrends();
  for (const r of races) if (/^G/.test(r.cls) && !r.jump) {
    let short = shortName[r.id] || r.name;
    if (short === "府中牝馬ステークス" && r.date.slice(4, 6) === "10") short = "アイルランド府中牝馬"; // the name moved to a June race in 2025
    const same = SAME.find(g => g.includes(short)), keys = same ? [same[0]] : [r.name, short];
    const e = keys.map(k => seen[k]).find(Boolean) ?? { name: "", date: "" };
    for (const k of keys) seen[k] = e;
    entry[r.id] = e;
    if (r.date > e.date) Object.assign(e, { name: short, date: r.date });
  }
  for (const r of races) addRace(t, r, entry[r.id]?.name, r.date >= since);
  t.built = t.to; // races after this day are added one by one by collect.mjs
  return t;
}
