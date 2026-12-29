// races (see results.mjs) → data/trends.json: counts only, no horse or jockey names.
import { createRequire } from "module";
const M = createRequire(import.meta.url)("../model.js");
export const STYLES = ["逃げ", "先行", "差し", "追込"];
const row = () => [0, 0, 0]; // runners, winners, in the first three
const table = n => Array.from({ length: n }, row);
function count(cell, h) { cell[0]++; if (h.pos === 1) cell[1]++; if (h.pos >= 1 && h.pos <= 3) cell[2]++; }

// style: how the horse ran before this race, so it can be compared with a horse about to run
// shortName: race id → the spelling used in JRA's race lists. A race keeps one entry when its sponsor or spelling changes.
export function makeTrends(races, since, shortName = {}) {
  const latest = {};
  for (const r of races) if (/^G/.test(r.cls) && !r.jump) {
    const short = shortName[r.id] || r.name;
    latest[short] = latest[r.name] = latest[short] ?? latest[r.name] ?? { name: "", date: "" };
    if (r.date > latest[short].date) Object.assign(latest[short], { name: short, date: r.date });
  }
  const by = {}, named = {};
  const group = key => (by[key] ??= { n: 0, pop: table(18), gate: table(8), style: table(4) });
  for (const r of races) {
    if (r.jump || !r.horses.some(h => h.pos === 1)) continue;
    if (r.date >= since) for (const key of ["all", `${r.venue}${r.surface}${r.dist}`, `${r.cls}${r.surface}`]) {
      const g = group(key); g.n++;
      for (const h of r.horses) {
        count(g.pop[h.pop - 1], h); count(g.gate[h.gate - 1], h);
        const s = STYLES.indexOf(M.runningStyle(h)?.style); if (s >= 0) count(g.style[s], h);
      }
    }
    if (/^G/.test(r.cls)) {
      const top = [1, 2, 3].map(p => r.horses.find(h => h.pos === p)).filter(Boolean);
      (named[latest[r.name].name] ??= []).push([+r.date.slice(0, 4), r.cls, `${r.venue}${r.surface}${r.dist}`, r.horses.length, ...top.map(h => [h.pop, h.gate, h.age])]);
    }
  }
  for (const [k, g] of Object.entries(by)) if (g.n < 20) delete by[k]; // too few to say anything
  for (const l of Object.values(named)) l.sort((a, b) => b[0] - a[0]).splice(10);
  const dates = races.map(r => r.date).sort();
  return { from: since, to: dates.at(-1), groups: by, races: named };
}
