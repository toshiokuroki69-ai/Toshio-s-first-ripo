// node keiba/tools/test-odds.mjs
import assert from "assert";
import { createRequire } from "module";
import { oddsName, parseOdds } from "../worker/keiba-worker.js";
import { scoreValue, total } from "./lib.mjs";
import { nextRace, startOf } from "./collect_odds.mjs";
const M = createRequire(import.meta.url)("../model.js");

// names taken from JRA's own links
assert.strictEqual(oddsName("pw01dde0106202605081120261227/D3"), "pw151ouS306202605081120261227Z/76");
assert.strictEqual(oddsName("pw01dde0109202605081220261227/66"), "pw151ouS309202605081220261227Z/09");

const row = (no, t, a, b) => `<tr><td class="num">${no}</td><td class="odds_tan"><strong class="red">${t}</strong></td><td class="odds_fuku"><span class="inner"><span class="min">${a}</span><span class="cap">-</span><span class="max">${b}</span></span></td></tr>`;
const o = parseOdds(`<div class="refresh_line">\n<div class="cell time"><strong>10時05分現在</strong></div></div><th>複勝（3着払い）</th>${row(1, "4.0", "1.6", "2.1")}${row(2, "1,234.5", "100.1", "150.0")}${row(3, "取消", "", "")}`);
assert.deepStrictEqual(o, { at: "10時05分現在", final: false, paid: 3, horses: { 1: [4, 1.6, 2.1], 2: [1234.5, 100.1, 150] } });
assert(parseOdds('<div class="refresh_line"><div class="cell time"><strong>最終オッズ</strong></div>').final);

// ten equal horses: a paid place has 3 chances in 10, so 2.4 times returns 0.72; the one paying more is picked
const ten = (f = () => ({})) => Array.from({ length: 10 }, (_, i) => ({ no: i + 1, odds: 8, fmin: 2.4, fmax: 2.4, ...f(i + 1) }));
const v = M.placeValue(ten(n => (n === 4 ? { fmin: 3.2, fmax: 3.2 } : n === 5 ? { fmin: 3.6, fmax: 3.6 } : {})));
assert(Math.abs(v.find(x => x.no === 1).ev - 0.72) < 1e-9); assert(Math.abs(v.reduce((s, x) => s + x.place, 0) - 3) < 1e-9);
assert.deepStrictEqual(v.filter(x => x.pick).map(x => [x.no, x.strong]), [[5, true], [4, false]]);
assert(Math.abs(M.placeValue(ten(), 2)[0].place - 0.2) < 1e-9, "two places paid");
assert.strictEqual(M.placeValue(ten(n => (n === 3 ? { fmin: "" } : {}))), null, "all odds are needed");
assert(!M.placeValue(ten(n => (n === 1 ? { odds: 40, fmin: 30, fmax: 40 } : {})))[0].pick, "long shots are never picked");

const saved = { paid: 3, o: ten(n => (n >= 8 ? { fmin: 3.6, fmax: 3.6 } : {})).map(h => [h.no, h.odds, h.fmin, h.fmax]) };
const race = { horses: ten(n => ({ out: n === 10 })) }, val = scoreValue(saved, race, { pay: { fuku: { 8: 350, 1: 200, 2: 200 } } });
assert.deepStrictEqual(val, [[2, 1, 350], [2, 1, 350]], "a scratched pick is left out");
assert.deepStrictEqual(total("x", [{ bets: {}, value: val }, { bets: {} }]).value[0], { seen: 1, picks: 2, hits: 1, ret: 350 });
assert.strictEqual(total("x", [{ bets: {} }]).value, undefined);

const at = startOf("20270105", "09:50"); assert.strictEqual(new Date(at).toISOString(), "2027-01-05T00:50:00.000Z");
const races = [{ key: "b", post: "10:00", start: at + 6e5 }, { key: "a", post: "09:50", start: at }];
assert.strictEqual(nextRace(races, {}, at - 36e5).key, "a"); assert.strictEqual(nextRace(races, {}, at).key, "b");
assert.strictEqual(nextRace(races, { b: 1 }, at), undefined);
console.log("ok");
