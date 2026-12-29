// node keiba/tools/test.js
"use strict";
const assert = require("assert"), M = require("../model.js");
const mk = (n, f = () => ({})) => ({ surface: "芝", dist: 1600, going: "良", horses: Array.from({ length: n }, (_, i) => ({ no: i + 1, name: "馬" + (i + 1), past: "5/10", ...f(i + 1) })) });
const near = (a, b, m) => assert(Math.abs(a - b) < 1e-9, `${m}: ${a} vs ${b}`);
const winOf = (race, no, u) => M.predict(race, u).rows.find(r => r.no === no).win;

for (const n of [5, 7, 8, 18]) {
  const r = M.predict(mk(n));
  near(r.rows.reduce((s, x) => s + x.win, 0), 1, "win sums to 1");
  near(r.rows.reduce((s, x) => s + x.place, 0), n >= 8 ? 3 : 2, "place sums to paid places");
  r.rows.forEach(x => near(x.win, 1 / n, "equal horses are equal"));
}
const up = (f, race = {}) => assert(winOf({ ...mk(10, n => (n === 3 ? f : {})), ...race }, 3) > 0.1 + 1e-6, "should help: " + JSON.stringify(f));
const down = (f, race = {}) => assert(winOf({ ...mk(10, n => (n === 3 ? f : {})), ...race }, 3) < 0.1 - 1e-6, "should hurt: " + JSON.stringify(f));
up({ past: "1/10 1/12" }); down({ past: "10/10 9/10" });
up({ training: "A" }); down({ training: "D" });
up({ paddock: { walk: 1 } }); down({ paddock: { sweat: -1 } });
down({ hwd: -20 }); down({ hwd: "+20" });
{ // riders and weights need the other horses' values to compare with
  const j = mk(10, n => ({ jwin: n === 3 ? 20 : 5, kin: 56 })), k = mk(10, n => ({ kin: n === 3 ? 53 : 57 }));
  assert(winOf(j, 3) > 0.1 && winOf(k, 3) > 0.1);
}
up({ past: "5/10芝1600良G1" }, {}); down({ past: "5/10芝1600良未勝" }, {});
{ // pace: one front-runner is helped when nobody else wants the lead, hurt when many do
  const past = c => ({ past: `5/10芝1600良@${c} 5/10芝1600良@${c}` });
  const slow = mk(10, n => past(n === 3 ? 1 : 7)), high = mk(10, n => past(n <= 5 ? 1 : 9));
  assert.strictEqual(M.predict(slow).pace.label, "スローペース"); assert(winOf(slow, 3) > 0.1);
  assert.strictEqual(M.predict(high).pace.label, "ハイペース"); assert(winOf(high, 3) < 0.1 && winOf(high, 9) > 0.1);
  assert.strictEqual(M.predict(high).rows.find(r => r.no === 3).style, "逃げ");
  assert.strictEqual(M.predict(mk(10)).pace, null);
}
{ // a mud-lover gains on a wet track only
  const f = n => (n === 3 ? { past: "1/10芝1600重 9/10芝1600良" } : { past: "5/10芝1600良 5/10芝1600良" });
  assert(winOf({ ...mk(10, f), going: "重" }, 3) > winOf(mk(10, f), 3));
}
near(winOf(mk(10, n => (n === 3 ? { training: "A" } : {})), 3, { training: 0 }), 0.1, "slider at 0 removes the part");
assert.strictEqual(M.predict(mk(10, n => ({ out: n > 2 }))), null);
assert.strictEqual(M.predict(mk(10, n => ({ out: n === 4 }))).n, 9);

assert.deepStrictEqual(M.parsePast("２/16芝1600稍 取消 9/5 3/12ダ1200不良").map(r => [r.pos, r.n, r.surface, r.dist, r.going]), [[2, 16, "芝", 1600, "稍重"], [3, 12, "ダ", 1200, "不良"]]);
assert.strictEqual(M.estimateGoing([], "芝").going, "良");
assert.strictEqual(M.estimateGoing([{ hours: 1, mm: 40 }], "芝").going, "不良");
assert.strictEqual(M.estimateGoing([{ hours: 72, mm: 40 }], "芝").going, "良");
assert.strictEqual(M.estimateGoing([{ hours: -2, mm: 40 }], "芝").going, "良");
const V = "dQw4w9WgXcQ";
for (const u of [`https://youtu.be/${V}?t=3`, `https://www.youtube.com/watch?v=${V}`, `https://m.youtube.com/live/${V}`]) assert.strictEqual(M.youtubeId(u), V);
for (const u of [`https://evil.example/watch?v=${V}`, "javascript:alert(1)", "https://youtu.be/x"]) assert.strictEqual(M.youtubeId(u), null);
const t = M.parseTable("馬番,馬名\n1,アア,騎手,56,12.5,a,+4,3.2,1/16芝1600良 2/12\n19,ダメ\n1,重複");
assert.strictEqual(t.length, 1); assert.strictEqual(t[0].training, "A"); assert.strictEqual(M.parsePast(t[0].past).length, 2);
const gates = n => Array.from({ length: n }, (_, i) => M.gate(i + 1, n)).join("");
assert.strictEqual(gates(8), "12345678"); assert.strictEqual(gates(10), "1234567788"); assert.strictEqual(gates(16), "1122334455667788");
assert.strictEqual(gates(17), "11223344556677888"); assert.strictEqual(gates(18), "112233445566777888");
const w = M.readWeather({ hourly: { time: ["2026-12-27T14:00", "2026-12-27T15:00"], weather_code: [61, 61], temperature_2m: [5, 6], wind_speed_10m: [1, 2], precipitation: [2, 1] } }, "2026-12-27", "15:40");
assert.deepStrictEqual([w.sky, w.temp, w.rain[0].hours], ["雨", 6, 1]);
// odds
const hist = { popWin: Array.from({ length: 18 }, (_, i) => 0.4 / (i + 1)), clsAdj: { "未勝芝": [0.5, 0, 0, 0, 0] } }, set = { history: hist, weights: { market: 1, cls: 1 }, noOdds: { market: 0, cls: 0 } };
const run = (race, s = set) => M.predict(race, {}, s), odds = mk(6, n => ({ odds: n * 2 }));
assert(run(odds).usedOdds && run(odds).rows[0].no === 1);
assert.strictEqual(run({ ...odds, horses: odds.horses.map(h => (h.no === 6 ? { ...h, odds: "" } : h)) }).usedOdds, false, "a missing price turns popularity off");
near(run(mk(6)).rows[0].win, 1 / 6, "no odds: equal horses stay equal");
assert(run({ ...odds, cls: "未勝" }).rows[0].win > run({ ...odds, cls: "1勝" }).rows[0].win);
for (const [t, c] of [["有馬記念 3歳以上オープン", "G1"], ["2歳未勝利", "未勝"], ["メイクデビュー中山 2歳新馬", "未勝"], ["2026ファイナルS 3歳以上3勝クラス", "3勝"], ["葉牡丹賞 2歳1勝クラス", "1勝"], ["何か 3歳オープン", "OP"], [undefined, ""]])
  assert.strictEqual(M.classOf(t, { "有馬記念": [[2026, "G1"]] }), c);
console.log("ok");
