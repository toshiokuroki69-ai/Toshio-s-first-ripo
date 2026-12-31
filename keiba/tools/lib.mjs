// Shared by collect.mjs, tune.mjs and the tests: reading results, scoring bets, totals, refitting the weights.
import { createRequire } from "module";
const M = createRequire(import.meta.url)("../model.js");

// Only these are refitted. Training grades and paddock ratings are not in the stored races.
export const KEYS = ["ability", "fit", "going", "jockey", "burden", "body", "pace", "market", "cls"];
export const BETS = ["tan", "fuku", "umaren", "wide", "sanpuku", "santan"];
export const POINTS = 6;

// result page → finishing places by horse number, payouts per 100 yen, announced going
export function parseResult(html) {
  const place = {}, pay = Object.fromEntries(BETS.map(b => [b, {}]));
  for (const row of html.split(/<td class="place">/).slice(1)) {
    const p = parseInt(row, 10), no = +(row.match(/<td class="num">\s*(\d+)/)?.[1] || 0);
    if (no) place[no] = p > 0 ? p : 0; // 0: did not finish
  }
  const name = { 単勝: "tan", 複勝: "fuku", 馬連: "umaren", うまれん: "umaren", ワイド: "wide", "3連複": "sanpuku", "3連単": "santan" };
  for (const m of html.matchAll(/aria-label="(単勝|複勝|馬連|うまれん|ワイド|3連複|3連単)、([^"]*?)、([\d,]+)円/g)) {
    pay[name[m[1]]][m[2].match(/\d+/g).join("-")] = +m[3].replace(/,/g, "");
  }
  const head = html.match(/<div class="cell baba">([\s\S]*?)<\/ul>/)?.[1] || "";
  return { place, pay, going: head.match(/class="cap">(?:芝|ダート)<\/span><span class="txt">([^<]+)</)?.[1].trim() || null };
}

// One finished race → the numbers that are kept. No names: only what the model computed, the odds and the places.
export function scoreRace(race, result, settings = {}) {
  const r = M.predict({ ...race, going: result.going || race.going || "良" }, {}, settings);
  if (!r || !Object.values(result.place).includes(1) || !Object.keys(result.pay.tan).length) return null;
  const buys = { tan: [String(r.rows[0].no)], fuku: [String(r.rows[0].no)] };
  for (const b of BETS.slice(2)) buys[b] = r.bets[b].slice(0, POINTS).map(x => x.c);
  const favourite = r.rows.filter(x => x.odds).sort((a, b) => a.odds - b.odds)[0];
  if (favourite) buys.fav = [String(favourite.no)];
  const bets = {};
  for (const [b, list] of Object.entries(buys)) {
    const pay = result.pay[b === "fav" ? "tan" : b];
    if (Object.keys(pay).length) bets[b] = [list.length * 100, list.reduce((s, c) => s + (pay[c] || 0), 0)]; // a bet type may not be sold
  }
  const round = v => (v == null ? null : +v.toFixed(3));
  return { n: r.n, bets, h: r.rows.map(x => [x.no, ...KEYS.map(k => round(x.raw[k])), x.odds, result.place[x.no] ?? 0]) };
}

// 複勝の狙い目, chosen from the odds saved minutes before the race (collect_odds.mjs) and paid at the real payouts:
// [all picks, the strong ones], each [picks, hits, returned yen]. A horse scratched after that is refunded, so it is left out.
export function scoreValue(saved, race, result) {
  const all = M.placeValue(saved.o.map(([no, odds, fmin, fmax]) => ({ no, odds, fmin, fmax })), saved.paid);
  if (!all || !Object.keys(result.pay.fuku).length) return null;
  const out = new Set(race.horses.filter(h => h.out).map(h => h.no)), picks = all.filter(x => x.pick && !out.has(x.no));
  return [picks, picks.filter(x => x.strong)].map(L => { const pay = L.map(x => result.pay.fuku[x.no] || 0); return [L.length, pay.filter(x => x).length, pay.reduce((a, b) => a + b, 0)]; });
}

export function total(label, races) {
  const bets = {};
  for (const b of [...BETS, "fav"]) {
    const sold = races.filter(r => r.bets[b]);
    bets[b] = { races: sold.length || 1, hit: sold.filter(r => r.bets[b][1] > 0).length, stake: sold.reduce((s, r) => s + r.bets[b][0], 0) || 1, ret: sold.reduce((s, r) => s + r.bets[b][1], 0) };
  }
  const seen = races.filter(r => r.value);
  const value = [0, 1].map(i => { const sum = k => seen.reduce((s, r) => s + r.value[i][k], 0); return { seen: seen.length, picks: sum(0), hits: sum(1), ret: sum(2) }; });
  return { label, races: races.length, bets, ...(seen.length ? { value } : {}) };
}

// days: [{ date: "20261227", races }] oldest first
// version: the weights in use. Races predicted with them are also totalled on their own.
export function makeReport(days, updated, version = 0) {
  const group = keyOf => { const g = new Map(); for (const d of days) { const k = keyOf(d.date); g.set(k, [...(g.get(k) || []), ...d.races]); } return [...g].reverse(); };
  const iso = d => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`;
  const monday = d => { const t = new Date(iso(d) + "T00:00Z"); t.setUTCDate(t.getUTCDate() - (t.getUTCDay() + 6) % 7); return t.toISOString().slice(0, 10); };
  const md = s => `${+s.slice(5, 7)}/${+s.slice(8, 10)}`;
  const all = days.flatMap(d => d.races), now = all.filter(r => (r.version || 0) === version);
  return {
    updated, total: total("これまで全部", all), ...(now.length && now.length < all.length ? { now: total("今の計算方法になってから", now) } : {}),
    weeks: group(monday).slice(0, 12).map(([k, r]) => total(`${md(k)}の週`, r)),
    months: group(d => d.slice(0, 6)).slice(0, 12).map(([k, r]) => total(`${k.slice(0, 4)}年${+k.slice(4)}月`, r)),
  };
}

// ---------------- refitting ----------------
// stored race → centred features and the horses that came 1st, 2nd and 3rd
export function toSample(race) {
  const X = race.h.map(() => []);
  KEYS.forEach((_, k) => {
    const v = race.h.map(h => h[k + 1]), known = v.filter(x => x != null), m = known.reduce((s, x) => s + x, 0) / (known.length || 1);
    v.forEach((x, i) => X[i].push(x == null ? 0 : x - m));
  });
  const at = p => race.h.findIndex(h => h[h.length - 1] === p);
  return { X, order: [at(1), at(2), at(3)] };
}
// Minus log-likelihood of the first three, and its gradient. The same 2nd / 3rd place flattening as the model.
export function loss(s, w, grad) {
  const u = s.X.map(x => x.reduce((a, v, k) => a + v * w[k], 0)), left = new Set(u.keys());
  let L = 0;
  for (const [j, scale] of [1, M.SECOND, M.THIRD].entries()) {
    const win = s.order[j];
    if (win < 0) break; // dead heat or missing place
    const idx = [...left], top = Math.max(...idx.map(i => scale * u[i])), e = idx.map(i => Math.exp(scale * u[i] - top)), S = e.reduce((a, b) => a + b, 0);
    L -= scale * u[win] - top - Math.log(S);
    if (grad) for (let k = 0; k < w.length; k++) grad[k] -= scale * (s.X[win][k] - idx.reduce((a, i, q) => a + e[q] / S * s.X[i][k], 0));
    left.delete(win);
  }
  return L;
}
const current = s => KEYS.map(k => s?.weights?.[k] ?? M.WEIGHTS[k]);
// Pulled toward the weights in use (themselves fitted on thousands of races), so a few races cannot swing it far.
// Each weight stays between 0 and 4 times its present value.
export function fit(samples, HAND, pull = 40) {
  const z = HAND.map(() => 1), m = z.map(() => 0), v = z.map(() => 0); // z: multiple of the present weight
  for (let t = 1; t <= 400; t++) {
    const w = z.map((x, k) => x * HAND[k]), g = w.map(() => 0);
    for (const s of samples) loss(s, w, g);
    for (let k = 0; k < z.length; k++) {
      const d = (g[k] * HAND[k] + pull * (z[k] - 1)) / samples.length;
      m[k] = 0.9 * m[k] + 0.1 * d; v[k] = 0.99 * v[k] + 0.01 * d * d;
      z[k] = Math.min(4, Math.max(0, z[k] - 0.03 * (m[k] / (1 - 0.9 ** t)) / (Math.sqrt(v[k] / (1 - 0.99 ** t)) + 1e-8)));
    }
  }
  return z.map((x, k) => x * HAND[k]);
}
export const FIRST = 300, EVERY = 100;
// races oldest first. Fits on the older 70%, compares with the weights in use on the newest 30%.
export function tune(races, settings) {
  if (races.length < (settings.nextCheck ?? FIRST)) return { ...settings, nextCheck: settings.nextCheck ?? FIRST, note: settings.note || "" };
  const samples = races.map(toSample), cut = Math.floor(samples.length * 0.7);
  const now = current(settings), tried = fit(samples.slice(0, cut), now);
  const gain = samples.slice(cut).map(s => loss(s, now) - loss(s, tried)), avg = gain.reduce((a, b) => a + b, 0) / gain.length;
  const se = Math.sqrt(gain.reduce((a, b) => a + (b - avg) ** 2, 0) / (gain.length - 1) / gain.length);
  const better = avg > 1.64 * se, base = { ...settings, nextCheck: races.length + EVERY };
  if (!better) return { ...base, note: `${races.length}レースで見直しましたが、はっきり良くならなかったため、重みは変えていません。` };
  const w = fit(samples, now);
  return { ...base, version: (settings.version || 0) + 1, weights: { ...settings.weights, ...Object.fromEntries(KEYS.map((k, i) => [k, +w[i].toFixed(4)])) },
    note: `${races.length}レースで重みを見直し、計算に使っていない${gain.length}レースで良くなったため、新しい重みに切り替えました。` };
}
