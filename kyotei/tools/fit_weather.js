#!/usr/bin/env node
// Fit the weather strengths (windK, waveK in model.js) on past races prepared by backtest_data.py.
// Uses how well the model predicts the actual results (log-likelihood of the actual 3連単, and the
// Brier score of lane 1 winning), choosing on races before --split and checking on the rest.
//   node kyotei/tools/fit_weather.js BT.json [--split 2026-11-01]
"use strict";
const fs = require("fs");
const path = require("path");
const M = require(path.join(__dirname, "..", "model.js"));
const args = process.argv.slice(2);
const data = JSON.parse(fs.readFileSync(args[0], "utf8"));
const si = args.indexOf("--split"), SPLIT = si >= 0 ? args[si + 1] : "2026-11-01";
const races = data.races.map(r => ({
  ...r,
  form: {
    wind: r.wind, wave: r.wave,
    boats: r.boats.map((b, i) => {
      const row = data.racers[b.toban];
      const f = row ? M.racerFields(row, i + 1, data.local[b.toban]?.[r.venue], "x") : {};
      f.wr = b.wr; f.motor = b.motor;
      if (Number.isFinite(b.tenji)) f.tenji = b.tenji;
      return f;
    }),
  },
}));
const sets = { train: races.filter(r => r.date < SPLIT), test: races.filter(r => r.date >= SPLIT) };
function acc(set, windK, waveK) {
  let ll = 0, br = 0;
  for (const r of set) {
    const p = M.predict(r.form, M.DEFAULTS.weight, { venueIn: data.venues[r.venue], venueK: M.DEFAULTS.venueK, windK, waveK });
    ll += Math.log(p.tri.find(x => x.c.join("-") === r.tri).p);
    br += (p.p1 - (r.tri[0] === "1" ? 1 : 0)) ** 2;
  }
  return { ll: ll / set.length, brier: br / set.length };
}
const rows = [];
for (const windK of [0, 0.5, 1, 1.5, 2, 2.5, 3]) for (const waveK of [0, 0.25, 0.5, 1]) {
  rows.push({ windK, waveK, train: acc(sets.train, windK, waveK), test: acc(sets.test, windK, waveK) });
}
rows.sort((a, b) => b.train.ll - a.train.ll);
console.log(`調整用 ${sets.train.length}R / 確認用 ${sets.test.length}R`);
for (const r of rows.slice(0, 8)) console.log(`windK ${r.windK} waveK ${r.waveK} | 調整 LL${r.train.ll.toFixed(4)} Brier${r.train.brier.toFixed(4)} | 確認 LL${r.test.ll.toFixed(4)} Brier${r.test.brier.toFixed(4)}`);
const base = rows.find(r => r.windK === 0 && r.waveK === 0);
console.log(`(なし)     | 調整 LL${base.train.ll.toFixed(4)} Brier${base.train.brier.toFixed(4)} | 確認 LL${base.test.ll.toFixed(4)} Brier${base.test.brier.toFixed(4)}`);
