// node keiba/tools/test-report.mjs
import assert from "assert";
import { createRequire } from "module";
import { KEYS, parseResult, scoreRace, makeReport, tune, loss, toSample } from "./lib.mjs";
const M = createRequire(import.meta.url)("../model.js");

const row = (p, n) => `<td class="place">${p}</td><td class="waku"></td> <td class="num">${n}</td>`;
const html = `<div class="cell baba"><ul><li><span class="cap">天候</span><span class="txt">晴</span></li><li><span class="cap">ダート</span><span class="txt">重</span></li></ul>
${row(1, 3)}${row(2, 1)}${row(3, 12)}${row("中止", 4)}<div aria-label="単勝、3番、1,160円、5番人気"></div><div aria-label="複勝、3番、310円、5番人気"></div><div aria-label="うまれん、1番3番、2000円、9番人気"></div>`;
const res = parseResult(html);
assert.deepStrictEqual(res.place, { 1: 2, 3: 1, 4: 0, 12: 3 }); assert.strictEqual(res.pay.tan["3"], 1160); assert.strictEqual(res.pay.umaren["1-3"], 2000); assert.strictEqual(res.going, "重");

const race = { surface: "ダ", dist: 1200, horses: Array.from({ length: 12 }, (_, i) => ({ no: i + 1, name: "ひみつ", past: i === 2 ? "1/12 1/12" : "8/12 9/12", odds: i + 2 })) };
const s = scoreRace(race, res);
assert.deepStrictEqual(s.bets.tan, [100, 1160]); assert.deepStrictEqual(s.bets.fav, [100, 0]); assert.strictEqual(s.bets.wide, undefined);
assert(!JSON.stringify(s).includes("ひみつ"), "no names are kept");
const rep = makeReport([{ date: "20261227", races: [s] }, { date: "20261228", races: [s, s] }], "x");
assert.strictEqual(rep.total.races, 3); assert.strictEqual(rep.weeks.length, 2); assert.strictEqual(rep.months.length, 1); assert.strictEqual(rep.total.bets.tan.ret, 3480);

// refitting: races drawn from known weights
let seed = 1; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const draw = (n, mult) => Array.from({ length: n }, () => {
  const h = Array.from({ length: 12 }, (_, i) => [i + 1, ...KEYS.map(k => (rnd() - 0.5) * 2 * (k === "burden" ? 3 : 1)), 5, 0]);
  const u = h.map(x => KEYS.reduce((a, k, i) => a + x[i + 1] * M.WEIGHTS[k] * mult[i], 0)), left = new Set(u.keys());
  [1, M.SECOND, M.THIRD].forEach((scale, p) => { // each place drawn the way the model says it is
    const [i] = [...left].map(i => [i, scale * u[i] - Math.log(-Math.log(rnd()))]).sort((a, b) => b[1] - a[1])[0];
    h[i][h[i].length - 1] = p + 1; left.delete(i);
  });
  return { h };
});
{ const w = KEYS.map(k => M.WEIGHTS[k]), a = toSample(draw(1, [1, 1, 1, 1, 1, 1, 1])[0]), g = w.map(() => 0); loss(a, w, g);
  w.forEach((_, k) => { const p = [...w], q = [...w]; p[k] += 1e-5; q[k] -= 1e-5; assert(Math.abs((loss(a, p) - loss(a, q)) / 2e-5 - g[k]) < 1e-5, "gradient"); }); }
assert.strictEqual(tune(draw(299, KEYS.map(() => 1)), {}).weights, undefined);
const t = tune(draw(500, [0.3, 1, 1, 3, 1, 1, 1]), {});
assert.strictEqual(t.version, 1); assert(t.weights.ability < M.WEIGHTS.ability * 0.7 && t.weights.jockey > M.WEIGHTS.jockey * 1.7, JSON.stringify(t.weights)); assert.strictEqual(t.nextCheck, 600);
let wrong = 0; for (let i = 0; i < 20; i++) if (tune(draw(300, KEYS.map(() => 1)), {}).version) wrong++;
assert(wrong <= 3, `changed good weights ${wrong} times in 20`);
console.log("ok, needless changes:", wrong, "/ 20");
