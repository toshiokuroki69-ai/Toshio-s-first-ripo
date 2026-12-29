// node keiba/tools/test-history.mjs
import assert from "assert";
import { parseResults, withHistory } from "./results.mjs";
import { makeTrends, addRace } from "./trends.mjs";
const horse = (p, n, pop, id = n) => `<tr><td class="place">${p}</td><td class="waku"><img alt="枠${n}黄" /></td><td class="num">${n}</td><td class="horse"><a href="/x?CNAME=pw01dud10202310000${id}/18">ひみつ</a></td><td class="age">牝3</td><td class="weight">55.0</td><td class="jockey">永野 猛蔵</td><td class="corner"><div class="corner_list"><ul><li title="3">${n}</li></ul></div></td><td class="h_weight">480<span>(+2)</span></td><td class="pop">${pop}</td></tr>`;
const page = (date, places, grade = "") => `<div class="race_header"><div class="cell baba"><ul><li><span class="cap">芝</span><span class="txt">良</span></li></ul></div><div class="cell date">${date}（日曜） 5回中山8日</div><img src="/JRADB/img/race_number_main/race_num_11.png"><h2><span class="race_name">有馬記念${grade ? `<span class="grade_icon"><img alt="G&#8544;" /></span>` : ""}</span></h2><div class="cell category">3歳以上</div><div class="cell class">オープン</div><div class="cell course">コース：2,500<span>メートル</span>（芝・右）</div>${places.map((p, i) => horse(p, i + 1, places.length - i)).join("")}`;
const a = parseResults(page("2025年12月28日", [1, 2, 3, "中止"], "G1"))[0];
assert.deepStrictEqual([a.id, a.date, a.venue, a.no, a.name, a.cls, a.surface, a.dist, a.going, a.jump], ["062025050811", "20251228", "中山", 11, "有馬記念", "G1", "芝", 2500, "良", false]);
assert.deepStrictEqual({ ...a.horses[0] }, { no: 1, gate: 1, hid: "2023100001", jid: "永野 猛蔵", sex: "牝", age: 3, kin: 55, hwd: "+2", pop: 4, corner: 1, pos: 1 });
assert.strictEqual(a.horses[3].pos, 0);
const b = parseResults(page("2026年12月27日", [3, 1, 2, 4], "G1"))[0], all = withHistory([b, a]);
assert.strictEqual(a.horses[0].past, "", "nothing is known before the first race"); assert.strictEqual(a.horses[0].jwin, "");
assert.strictEqual(b.horses[0].past, "1/4芝2500良G1@1"); assert.strictEqual(b.horses[3].past, "");
const t = makeTrends(all, "20260101");
assert.deepStrictEqual(t.races["有馬記念"][0], [2026, "G1", "中山芝2500", 4, [3, 2, 3], [2, 3, 3], [4, 1, 3]]);
assert.strictEqual(t.races["有馬記念"].length, 2); assert.strictEqual(t.groups.all.n, 1, "tables start later than the named races"); assert.strictEqual(t.built, "20261227");
addRace(t, { ...b, date: "20271226" }, "有馬記念");
assert.strictEqual(t.groups["中山芝2500"].n, 2); assert.strictEqual(t.races["有馬記念"][0][0], 2027); assert(!JSON.stringify(t).includes("ひみつ") && !JSON.stringify(t).includes("永野"));
console.log("ok");
