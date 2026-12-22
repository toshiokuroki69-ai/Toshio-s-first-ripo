#!/usr/bin/env node
// Monthly check of the 「買い」 judgement: does the model know anything the odds do not?
//   node kyotei/tools/tune.js BT.json SETTINGS.json
// `mix` (model.js blend) is how far the chance moves from the odds toward the model. It is chosen on the
// first 2/3 of the races with final odds and adopted only if, on the last 1/3, it predicts the results
// clearly better than the odds alone (95% confidence). Accuracy settles far sooner than return rates do.
"use strict";
const fs = require("fs");
const { M, loadRaces } = require("./races.js");
const [btPath, outPath] = process.argv.slice(2);
const MIN_RACES = 20000;
const cur = { ...M.DEFAULTS, version: 0, ...(fs.existsSync(outPath) ? JSON.parse(fs.readFileSync(outPath, "utf8")) : {}) };
const races = loadRaces(btPath).filter(r => r.odds && r.odds[r.tri] > 0);
const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const out = { ...cur, checked: today, races: races.length };
const n = races.length.toLocaleString();

if (races.length < MIN_RACES) {
  out.note = `オッズにアプリの予想を足すと良くなるかは、確定オッズが${MIN_RACES.toLocaleString()}レースたまってから確かめます（今は${n}レース）。それまでは、オッズをほぼそのまま信じて計算します。`;
} else {
  for (const r of races) r.p = M.predict(r.form, 0, { venueIn: r.venueIn }).tri;
  const lls = (set, mix) => set.map(r => {
    let sum = 0, hit = 0;
    for (const x of r.p) {
      const c = x.c.join("-"), v = M.blend(x.p, r.odds[c], mix)?.chance ?? 0;
      sum += v;
      if (c === r.tri) hit = v;
    }
    return Math.log(hit / sum);
  });
  const cut = Math.floor(races.length * 2 / 3), train = races.slice(0, cut), valid = races.slice(cut);
  const best = [0, 0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5].map(mix => ({ mix, ll: M.mean(lls(train, mix)) })).sort((a, b) => b.ll - a.ll)[0];
  const base = lls(valid, 0), d = lls(valid, best.mix).map((v, i) => v - base[i]), m = M.mean(d);
  const se = Math.sqrt(M.mean(d.map(v => (v - m) ** 2)) / d.length);
  const good = best.mix > 0 && m > 1.645 * se;
  out.mix = good ? best.mix : 0;
  out.evidence = { mix: best.mix, gain: +m.toFixed(5), se: +se.toFixed(5) };
  out.note = good
    ? `${n}レースで確かめた結果、アプリの予想を${Math.round(best.mix * 100)}%混ぜると、オッズだけより正確になりました。期待値の計算に反映しました。`
    : `${n}レースで確かめた結果、アプリの予想を混ぜても、オッズだけより正確にはなりませんでした。期待値はオッズだけで計算します。`;
}
fs.writeFileSync(outPath, JSON.stringify(out, null, 1));
console.log(out.note);
