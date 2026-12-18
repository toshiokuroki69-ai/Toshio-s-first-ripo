#!/usr/bin/env node
// Monthly auto-tuning of the app's buying settings from the collected final odds.
//
//   node kyotei/tools/tune.js BT.json SETTINGS.json
//
// BT.json comes from backtest_data.py over every day that has collected odds (racer stats from before
// the first day, so nothing leaks). The races are split in time: the first 2/3 choose the setting
// (点数 × 期待値の基準 × 重視度 × 場補正) with the best return; the last 1/3 only check it.
// The new setting is adopted only when it also beats the current one on that later 1/3,
// so a setting that merely fits the past by luck is not taken.
"use strict";
const fs = require("fs");
const path = require("path");
const M = require(path.join(__dirname, "..", "model.js"));

const [btPath, outPath] = process.argv.slice(2);
const data = JSON.parse(fs.readFileSync(btPath, "utf8"));
const current = fs.existsSync(outPath) ? JSON.parse(fs.readFileSync(outPath, "utf8")) : null;
const cur = {
  weight: current?.weight ?? M.DEFAULTS.weight, venueK: current?.venueK ?? M.DEFAULTS.venueK,
  points: current?.points ?? M.DEFAULTS.points, evTh: current?.evTh ?? 1.2,
};

const MIN_RACES = 20000;     // do not tune on less data than this (about 4〜5 months; below this the
                             // return rate of a setting still swings by more than ±10 points)
const MIN_TRAIN_HITS = 150;  // a setting must have hit at least this often to be considered
const MIN_VALID_HITS = 60;
const MARGIN = 0.02;         // must beat the current setting by 2 points on the check period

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

const races = data.races.filter(r => Array.isArray(r.odds) && r.odds.length === 120).map(r => ({
  ...r,
  om: Object.fromEntries(ODDS_ORDER.map((c, i) => [c, r.odds[i]])),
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

const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const base = {
  ...cur, version: current?.version ?? 0, updated: current?.updated ?? null, checked: today,
  period: races.length ? `${races[0].date}〜${races[races.length - 1].date}` : "", races: races.length,
};
if (races.length < MIN_RACES) {
  base.note = `データが${races.length}レースで、まだ少ないため設定は変えていません（${MIN_RACES.toLocaleString()}レース、4〜5か月分たまってから調整します）。`;
  fs.writeFileSync(outPath, JSON.stringify(base, null, 1));
  console.log(base.note);
  process.exit(0);
}

const cut = Math.floor(races.length * 2 / 3);
const train = races.slice(0, cut), valid = races.slice(cut);
const POINTS = [3, 4, 6, 8, 10];
const THS = [1.0, 1.1, 1.2, 1.3, 1.5, 2.0];
const WEIGHTS = [10, 20, 30];
const VKS = [0.5, 0.75, 1];

// for every race and model setting, keep the top-10 picks with their probability
function picks(set, w, vk) {
  return set.map(r => ({
    r, top: M.predict(r.form, w, { venueIn: data.venues[r.venue], venueK: vk }).tri.slice(0, 10)
      .map(x => ({ c: x.c.join("-"), p: x.p })),
  }));
}
function score(pk, n, th) {
  let cost = 0, ret = 0, hit = 0, raced = 0;
  for (const { r, top } of pk) {
    const buy = top.slice(0, n).filter(x => x.p * (r.om[x.c] || 0) >= th);
    if (!buy.length) continue;
    raced++; cost += buy.length * 100;
    if (buy.some(x => x.c === r.tri)) { hit++; ret += r.pay; }
  }
  return { raced, hit, cost, ret, roi: cost ? ret / cost : 0 };
}

const results = [];
for (const w of WEIGHTS) for (const vk of VKS) {
  const pt = picks(train, w, vk), pv = picks(valid, w, vk);
  for (const n of POINTS) for (const th of THS) {
    results.push({ weight: w, venueK: vk, points: n, evTh: th, train: score(pt, n, th), valid: score(pv, n, th) });
  }
}
const same = (a, b) => a.weight === b.weight && a.venueK === b.venueK && a.points === b.points && a.evTh === b.evTh;
let curRes = results.find(x => same(x, cur));
if (!curRes) {
  const pt = picks(train, cur.weight, cur.venueK), pv = picks(valid, cur.weight, cur.venueK);
  curRes = { ...cur, train: score(pt, cur.points, cur.evTh), valid: score(pv, cur.points, cur.evTh) };
}
const best = results.filter(x => x.train.hit >= MIN_TRAIN_HITS).sort((a, b) => b.train.roi - a.train.roi)[0];

const pctx = x => `${(x * 100).toFixed(1)}%`;
const evidence = {
  trainPeriod: `${train[0].date}〜${train[train.length - 1].date}`, validPeriod: `${valid[0].date}〜${valid[valid.length - 1].date}`,
  current: { ...cur, trainRoi: curRes.train.roi, validRoi: curRes.valid.roi, validHit: curRes.valid.hit },
  candidate: best && { weight: best.weight, venueK: best.venueK, points: best.points, evTh: best.evTh,
    trainRoi: best.train.roi, validRoi: best.valid.roi, validHit: best.valid.hit },
};
const adopt = best && !same(best, cur) && best.valid.hit >= MIN_VALID_HITS && best.valid.roi >= curRes.valid.roi + MARGIN;
const out = { ...base, evidence };
if (adopt) {
  Object.assign(out, { weight: best.weight, venueK: best.venueK, points: best.points, evTh: best.evTh,
    version: base.version + 1, updated: today });
  out.note = `設定を変えました：上位${best.points}点・期待値${best.evTh.toFixed(1)}以上・重視度${best.weight}%（確認期間の回収率 ${pctx(curRes.valid.roi)} → ${pctx(best.valid.roi)}）。`;
} else if (best && same(best, cur)) {
  out.note = `今の設定が一番良かったので、そのままにしました（確認期間の回収率 ${pctx(curRes.valid.roi)}）。`;
} else {
  out.note = `もっと良さそうな設定（上位${best?.points}点・期待値${best?.evTh?.toFixed(1)}以上）は、確認期間で今の設定を上回らなかったため採用しませんでした（今の設定 ${pctx(curRes.valid.roi)}）。`;
}
fs.writeFileSync(outPath, JSON.stringify(out, null, 1));
console.log(out.note);
