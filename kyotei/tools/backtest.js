#!/usr/bin/env node
// Backtest the app's 3連単 picks on past races prepared by tools/backtest_data.py.
// Uses the very same model.js as the app.
//
//   node kyotei/tools/backtest.js BT.json [--split 2026-11-01] [--json OUT.json]
//
// Races before --split are used to choose settings ("調整用"), races from --split on only to check them ("確認用").
"use strict";
const fs = require("fs");
const path = require("path");
const M = require(path.join(__dirname, "..", "model.js"));

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const data = JSON.parse(fs.readFileSync(args[0], "utf8"));
const SPLIT = opt("--split", "2026-11-01");
const POINTS = [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20];
const WEIGHTS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
const VENUE_K = [0, 0.5, 0.75, 1];
const MAXP = Math.max(...POINTS);

// ---- build the app's form values for each race (same as loading the race in the app) ----
function buildRace(r, useTenji) {
  const boats = r.boats.map((b, i) => {
    const lane = i + 1;
    const row = data.racers[b.toban];
    const f = row ? M.racerFields(row, lane, data.local[b.toban]?.[r.venue], "x") : {};
    f.wr = b.wr;
    f.motor = b.motor;
    if (useTenji && Number.isFinite(b.tenji)) f.tenji = b.tenji;
    return f;
  });
  return { boats, wind: r.wind, wave: r.wave };
}

const races = data.races.map(r => ({ ...r, form: buildRace(r, true), formNoTenji: buildRace(r, false), train: r.date < SPLIT }));
const train = races.filter(r => r.train), test = races.filter(r => !r.train);

// one evaluation pass: rank of the actual result within the picks (0 = not in top MAXP)
function evaluate(set, weight, venueK, form = "form", pick = null) {
  return set.map(r => {
    const p = M.predict(r[form], weight, { venueIn: data.venues[r.venue], venueK });
    const list = (pick ? p.tri.filter(pick) : p.tri).slice(0, MAXP).map(x => x.c.join("-"));
    return { rank: list.indexOf(r.tri) + 1, pay: r.pay, p1: p.p1, top: p.tri[0].p, tri: r.tri, venue: r.venue, waku: r.waku };
  });
}
function roi(ev, n) {
  let ret = 0, hit = 0;
  for (const e of ev) if (e.rank && e.rank <= n) { ret += e.pay; hit++; }
  const cost = ev.length * n * 100;
  return { n, races: ev.length, hit, hitRate: ev.length ? hit / ev.length : 0, cost, ret, roi: cost ? ret / cost : 0 };
}
const fmt = x => (x * 100).toFixed(1) + "%";
const out = { period: `${data.start}〜${data.end}`, split: SPLIT, nTrain: train.length, nTest: test.length };

// ---- 0) probability accuracy per weight/venueK (more stable than ROI for choosing the weight) ----
out.accuracy = [];
for (const vk of VENUE_K) for (const w of WEIGHTS) {
  const acc = set => {
    let ll = 0, br = 0;
    for (const r of set) {
      const p = M.predict(r.form, w, { venueIn: data.venues[r.venue], venueK: vk });
      ll += Math.log(p.tri.find(x => x.c.join("-") === r.tri).p);
      br += (p.p1 - (r.tri[0] === "1" ? 1 : 0)) ** 2;
    }
    return { logLik: ll / set.length, brier: br / set.length };
  };
  out.accuracy.push({ weight: w, venueK: vk, train: acc(train), test: acc(test) });
}

// ---- 1) grid: weight × venueK × points ----
const grid = [];
for (const vk of VENUE_K) for (const w of WEIGHTS) {
  const evTr = evaluate(train, w, vk), evTe = evaluate(test, w, vk);
  for (const n of POINTS) grid.push({ weight: w, venueK: vk, n, train: roi(evTr, n), test: roi(evTe, n) });
}
grid.sort((a, b) => b.train.roi - a.train.roi);
const best = grid[0];
out.grid = grid;
out.best = best;

console.log(`期間 ${out.period}  調整用 ${train.length}R（〜${SPLIT}前） / 確認用 ${test.length}R`);
console.log("\n== 調整用で回収率が高い設定 TOP15（確認用の結果つき）");
for (const g of grid.slice(0, 15)) {
  console.log(`重視度${String(g.weight).padStart(3)}% 場補正${g.venueK} ${String(g.n).padStart(2)}点 | 調整用 ${fmt(g.train.roi)} (的中${fmt(g.train.hitRate)}) | 確認用 ${fmt(g.test.roi)} (的中${fmt(g.test.hitRate)})`);
}

// points table for the chosen weight / venueK, plus the current app default (60, 0)
function pointsTable(w, vk, label) {
  console.log(`\n== ${label}（重視度${w}% 場補正${vk}） 点数別`);
  const rows = POINTS.map(n => grid.find(g => g.weight === w && g.venueK === vk && g.n === n));
  for (const g of rows) console.log(`${String(g.n).padStart(2)}点 | 調整用 ${fmt(g.train.roi)} 的中${fmt(g.train.hitRate)} | 確認用 ${fmt(g.test.roi)} 的中${fmt(g.test.hitRate)}`);
  return rows;
}
out.defaultTable = pointsTable(60, 0, "今のアプリの設定");
// weight/venueK chosen by the average ROI over 4-10 points (more stable than a single best cell)
const combos = [];
for (const vk of VENUE_K) for (const w of WEIGHTS) {
  const cells = grid.filter(g => g.weight === w && g.venueK === vk && g.n >= 4 && g.n <= 10);
  combos.push({ weight: w, venueK: vk, avg: M.mean(cells.map(c => c.train.roi)) });
}
combos.sort((a, b) => b.avg - a.avg);
// --weight / --venueK fix the setting (e.g. the one chosen by probability accuracy instead of ROI)
// --defaults: use the app's current setting from model.js
if (args.includes("--defaults")) { args.push("--weight", String(M.DEFAULTS.weight), "--venueK", String(M.DEFAULTS.venueK)); }
const chosen = opt("--weight") != null
  ? { weight: +opt("--weight"), venueK: +opt("--venueK", "0"), avg: null }
  : combos[0];
out.chosen = chosen;
out.chosenTable = pointsTable(chosen.weight, chosen.venueK, "選んだ設定");

// ---- 2) tenji effect ----
const evNoT = evaluate(test, chosen.weight, chosen.venueK, "formNoTenji");
const evT = evaluate(test, chosen.weight, chosen.venueK);
console.log("\n== 展示タイムの効果（確認用・選んだ設定）");
out.tenji = POINTS.map(n => ({ n, without: roi(evNoT, n), with: roi(evT, n) }));
for (const t of out.tenji) console.log(`${String(t.n).padStart(2)}点 | なし ${fmt(t.without.roi)} | あり ${fmt(t.with.roi)}`);

// ---- 3) 荒れ度: bands by predicted lane-1 win probability ----
const BANDS = [
  { key: "teppan", label: "鉄板（1号艇65%以上）", lo: 0.65, hi: 1 },
  { key: "honmei", label: "本命（50〜65%）", lo: 0.5, hi: 0.65 },
  { key: "haran", label: "波乱含み（38〜50%）", lo: 0.38, hi: 0.5 },
  { key: "are", label: "荒れ（38%未満）", lo: 0, hi: 0.38 },
];
const notOneHead = x => x.c[0] !== 1;
const evTrain = evaluate(train, chosen.weight, chosen.venueK), evTest = evT;
const evTrainAna = evaluate(train, chosen.weight, chosen.venueK, "form", notOneHead);
const evTestAna = evaluate(test, chosen.weight, chosen.venueK, "form", notOneHead);
out.bands = [];
console.log("\n== 荒れ度別（選んだ設定）");
for (const b of BANDS) {
  const inB = (e) => e.p1 >= b.lo && e.p1 < b.hi;
  const tr = evTrain.filter(inB), te = evTest.filter(inB);
  const trA = evTrainAna.filter(inB), teA = evTestAna.filter(inB);
  const actual1 = [...tr, ...te].filter(e => e.tri[0] === "1").length / Math.max(1, tr.length + te.length);
  const predP1 = M.mean([...tr, ...te].map(e => e.p1));
  const row = { ...b, nTrain: tr.length, nTest: te.length, actual1, predP1, normal: [], ana: [] };
  console.log(`-- ${b.label}: 調整用${tr.length}R 確認用${te.length}R | 1号艇1着 実際${fmt(actual1)} 予想${fmt(predP1)}`);
  for (const n of POINTS) {
    const a = roi(tr, n), c = roi(te, n), a2 = roi(trA, n), c2 = roi(teA, n);
    row.normal.push({ n, train: a, test: c });
    row.ana.push({ n, train: a2, test: c2 });
    console.log(`   ${String(n).padStart(2)}点 | 通常 調整${fmt(a.roi)} 確認${fmt(c.roi)} | 1号艇頭なし 調整${fmt(a2.roi)} 確認${fmt(c2.roi)}`);
  }
  out.bands.push(row);
}

// ---- 4) strategy: per band choose (normal|ana, points) or skip, by train ROI ----
const SKIP_BELOW = 0.9; // skip a band when even its best option returned less than this on 調整用
const strategy = out.bands.map(b => {
  const opts = [...b.normal.map(x => ({ kind: "normal", ...x })), ...b.ana.map(x => ({ kind: "ana", ...x }))]
    .filter(x => x.train.hit >= 15); // ignore options that hit only a handful of times
  opts.sort((x, y) => y.train.roi - x.train.roi);
  const top = opts[0];
  const skip = !top || top.train.roi < SKIP_BELOW;
  return { key: b.key, label: b.label, skip, kind: top?.kind, n: top?.n, trainRoi: top?.train.roi, testRoi: top?.test.roi };
});
function applyStrategy(evN, evA) {
  let cost = 0, ret = 0, raced = 0, hit = 0;
  evN.forEach((e, i) => {
    const b = BANDS.findIndex(x => e.p1 >= x.lo && e.p1 < x.hi);
    const s = strategy[b];
    if (s.skip) return;
    const ev = s.kind === "ana" ? evA[i] : e;
    raced++;
    cost += s.n * 100;
    if (ev.rank && ev.rank <= s.n) { ret += ev.pay; hit++; }
  });
  return { raced, hit, cost, ret, roi: cost ? ret / cost : 0 };
}
out.strategy = strategy;
out.strategyTrain = applyStrategy(evTrain, evTrainAna);
out.strategyTest = applyStrategy(evTest, evTestAna);
console.log("\n== 荒れ度別の買い方（調整用で決定）");
for (const s of strategy) console.log(`${s.label}: ${s.skip ? "見送り" : `${s.kind === "ana" ? "1号艇頭なし" : "通常"} ${s.n}点`}${s.trainRoi != null ? `（調整用 ${fmt(s.trainRoi)} / 確認用 ${fmt(s.testRoi)}）` : ""}`);
console.log(`合計 調整用 ${fmt(out.strategyTrain.roi)}（${out.strategyTrain.raced}R購入） / 確認用 ${fmt(out.strategyTest.roi)}（${out.strategyTest.raced}R購入, 的中${out.strategyTest.hit}）`);

// ---- 5) by venue (確認用, chosen setting, best fixed points) ----
const bestN = out.chosenTable.slice().sort((a, b) => b.train.roi - a.train.roi)[0].n;
out.bestN = bestN;
const byVenue = {};
for (const e of evTest) (byVenue[e.venue] ||= []).push(e);
out.venues = Object.entries(byVenue).map(([v, ev]) => ({ venue: v, in: data.venues[v], ...roi(ev, bestN) })).sort((a, b) => a.venue.localeCompare(b.venue));
console.log(`\n== 場別（確認用・${bestN}点）`);
for (const v of out.venues) console.log(`${v.venue} イン${v.in}% ${v.races}R 回収率${fmt(v.roi)}`);

// ---- 7) 「買い」だけ買った場合（集めた最終オッズがあるレースのみ） ----
// The official odds page lists the 120 odds row by row: column = 1着 (1..6), row r = r-th (2着, 3着) pair.
const ODDS_ORDER = (() => {
  const pairs = {};
  for (let f = 1; f <= 6; f++) {
    pairs[f] = [];
    for (let s = 1; s <= 6; s++) for (let t = 1; t <= 6; t++) if (s !== f && t !== f && t !== s) pairs[f].push(`${f}-${s}-${t}`);
  }
  const order = [];
  for (let r = 0; r < 20; r++) for (let f = 1; f <= 6; f++) order.push(pairs[f][r]);
  return order;
})();
const withOdds = races.filter(r => Array.isArray(r.odds) && r.odds.length === 120);
if (withOdds.length) {
  console.log(`\n== 「買い」だけ買った場合（最終オッズあり ${withOdds.length}R・選んだ設定）`);
  out.value = [];
  for (const n of [3, 4, 6, 8, 10, 20, 120]) for (const th of [1.0, 1.2, 1.5, 2.0]) {
    let cost = 0, ret = 0, hit = 0, raced = 0, bets = 0;
    for (const r of withOdds) {
      const om = Object.fromEntries(ODDS_ORDER.map((c, i) => [c, r.odds[i]]));
      const p = M.predict(r.form, chosen.weight, { venueIn: data.venues[r.venue], venueK: chosen.venueK });
      const buy = p.tri.slice(0, n).filter(x => x.p * (om[x.c.join("-")] || 0) >= th).map(x => x.c.join("-"));
      if (!buy.length) continue;
      raced++; bets += buy.length; cost += buy.length * 100;
      if (buy.includes(r.tri)) { hit++; ret += r.pay; }
    }
    const row = { n, th, races: withOdds.length, raced, bets, hit, cost, ret, roi: cost ? ret / cost : 0 };
    out.value.push(row);
    console.log(`上位${String(n).padStart(3)}点から 期待値${th.toFixed(1)}以上 | 購入${raced}R ${bets}点 的中${hit} | 回収率 ${fmt(row.roi)}`);
  }
  // reference: the same races, buying the top N without looking at odds
  const evW = evaluate(withOdds, chosen.weight, chosen.venueK);
  out.plainWithOdds = [6, 10, 20].map(n => roi(evW, n));
  console.log("（払戻は実際の確定配当。確定オッズで判定しているので、締切前のオッズで判定する実際の使い方より少し有利な条件です）");
}

// ---- 6) summary for the app (all 3 months, chosen setting): per 荒れ度 band and points ----
const appOut = opt("--app-json");
if (appOut) {
  const evAll = [...evTrain, ...evTest], evAllAna = [...evTrainAna, ...evTestAna];
  const summary = {
    period: out.period, races: evAll.length, weight: chosen.weight, venueK: chosen.venueK,
    overall: Object.fromEntries(POINTS.map(n => [n, +roi(evAll, n).roi.toFixed(3)])),
    bands: BANDS.map(b => {
      const idx = evAll.map((e, i) => (e.p1 >= b.lo && e.p1 < b.hi ? i : -1)).filter(i => i >= 0);
      const ev = idx.map(i => evAll[i]), evA = idx.map(i => evAllAna[i]);
      return {
        key: b.key, label: b.label, lo: b.lo, races: ev.length,
        actual1: +(ev.filter(e => e.tri[0] === "1").length / ev.length).toFixed(3),
        normal: Object.fromEntries(POINTS.map(n => [n, { roi: +roi(ev, n).roi.toFixed(3), hit: +roi(ev, n).hitRate.toFixed(3) }])),
        ana: Object.fromEntries(POINTS.map(n => [n, { roi: +roi(evA, n).roi.toFixed(3), hit: +roi(evA, n).hitRate.toFixed(3) }])),
      };
    }),
  };
  fs.writeFileSync(appOut, JSON.stringify(summary));
}

const jsonOut = opt("--json");
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(out));
