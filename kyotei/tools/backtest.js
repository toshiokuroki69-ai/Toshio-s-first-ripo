#!/usr/bin/env node
// Score the app's 3連単 picks on past races (tools/backtest_data.py) with the very same model.js as the app.
//   node kyotei/tools/backtest.js BT.json [--json OUT.json] [--app-json kyotei/data/backtest.json]
"use strict";
const fs = require("fs");
const path = require("path");
const { M, loadRaces } = require("./races.js");
const args = process.argv.slice(2);
const opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const sp = path.join(__dirname, "..", "data", "settings.json");
const st = { ...M.DEFAULTS, ...(fs.existsSync(sp) ? JSON.parse(fs.readFileSync(sp, "utf8")) : {}) };
const POINTS = [1, 2, 3, 4, 6, 8, 10, 15, 20];

const races = loadRaces(args[0]).map(r => {
  const p = M.predict(r.form, 0, { venueIn: r.venueIn });
  const key = x => x.c.join("-");
  return { ...r, p, rank: p.tri.findIndex(x => key(x) === r.tri) + 1, anaRank: p.ana.findIndex(x => key(x) === r.tri) + 1 };
});
// buying the top n of every race
function topN(set, n, rank = "rank") {
  const hits = set.filter(r => r[rank] && r[rank] <= n);
  const cost = set.length * n * 100, ret = hits.reduce((s, r) => s + r.pay, 0);
  return { n, races: set.length, hit: hits.length, cost, ret, roi: cost ? +(ret / cost).toFixed(4) : 0 };
}
// 単勝 / 複勝 on the app's first choice of every race
function single(set, kind) {
  const probs = kind === "tan" ? "win" : "place";
  let hit = 0, ret = 0;
  for (const r of set) {
    const p = r.p[probs], pay = r[kind][p.indexOf(Math.max(...p)) + 1];
    if (pay) { hit++; ret += pay; }
  }
  return { races: set.length, hit, ret, roi: set.length ? +(ret / set.length / 100).toFixed(4) : 0 };
}
const withOdds = races.filter(r => r.odds);
// 「買い」 only: shown picks whose expected return at the final odds clears the threshold
const value = { races: withOdds.length, n: st.points, th: st.evTh, raced: 0, bets: 0, hit: 0, ret: 0 };
for (const r of withOdds) {
  const buy = r.p.tri.slice(0, st.points).filter(x => (M.blend(x.p, r.odds[x.c.join("-")], st.mix)?.ev ?? 0) >= st.evTh);
  if (!buy.length) continue;
  value.raced++; value.bets += buy.length;
  if (buy.some(x => x.c.join("-") === r.tri)) { value.hit++; value.ret += r.pay; }
}
value.roi = value.bets ? +(value.ret / value.bets / 100).toFixed(4) : null;
// accuracy: mean log-likelihood of the actual 3連単, for the model and for the odds (from the payout)
const logLik = races.length ? {
  model: +M.mean(races.map(r => Math.log(r.p.tri[r.rank - 1].p))).toFixed(4),
  odds: +M.mean(races.map(r => Math.log(100 / r.pay / 1.337))).toFixed(4),
} : null;
const out = { races: races.length, plain: POINTS.map(n => topN(races, n)), tan: single(races, "tan"), fuku: single(races, "fuku"), value, logLik };
console.log(`${races.length}R  正確さ(対数尤度) アプリ ${logLik?.model} / オッズ ${logLik?.odds}`);
for (const x of out.plain) console.log(`上位${String(x.n).padStart(2)}点 的中 ${(x.hit / x.races * 100).toFixed(1)}%  回収 ${(x.roi * 100).toFixed(1)}%`);
for (const [k, v] of [["単勝", out.tan], ["複勝", out.fuku]]) console.log(`${k} 1番手 的中 ${(v.hit / v.races * 100).toFixed(1)}%  回収 ${(v.roi * 100).toFixed(1)}%`);
console.log(`「買い」だけ: ${value.races}R中 ${value.bets}点 的中${value.hit}`);
if (opt("--json")) fs.writeFileSync(opt("--json"), JSON.stringify(out));

if (opt("--app-json")) { // the 荒れ度 card
  const cell = (set, n, rank) => { const x = topN(set, n, rank); return { roi: +x.roi.toFixed(3), hit: +(x.hit / x.races).toFixed(3) }; };
  const dates = races.map(r => r.date).sort();
  fs.writeFileSync(opt("--app-json"), JSON.stringify({
    period: `${dates[0]}〜${dates[dates.length - 1]}`, races: races.length,
    tan: { hit: +(out.tan.hit / races.length).toFixed(3), roi: +out.tan.roi.toFixed(3) },
    fuku: { hit: +(out.fuku.hit / races.length).toFixed(3), roi: +out.fuku.roi.toFixed(3) },
    bands: M.BANDS.map(b => {
      const set = races.filter(r => M.band(r.p.p1).key === b.key);
      const table = rank => Object.fromEntries(POINTS.map(n => [n, cell(set, n, rank)]));
      return { key: b.key, label: b.label, races: set.length, actual1: +(set.filter(r => r.tri[0] === "1").length / set.length).toFixed(3),
        normal: table("rank"), ana: table("anaRank") };
    }),
  }));
}
