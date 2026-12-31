// Runs on GitHub Actions through a race day: saves the 単勝 and 複勝 odds of each race a few minutes before it starts,
// so 複勝の狙い目 can be judged with odds a person could really have bet on (final odds are known only afterwards).
//   node keiba/tools/collect_odds.mjs [--hours 5.5]
// One page per race, by horse number only, no names. Races already saved, or already started, are skipped.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { parseList, parseOdds, oddsName } from "../worker/keiba-worker.js";

const LEAD = 6 * 60e3, LATE = 1.5 * 60e3; // read about 6 minutes before the start; under 1.5 minutes nobody could bet on it
export const startOf = (date, post) => Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}T${post}:00+09:00`);
export const nextRace = (races, saved, now) => races.filter(r => r.post && !saved[r.key] && !r.failed && r.start - now > LATE).sort((a, b) => a.start - b.start)[0];

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function page(file, cname) {
  const res = await fetch("https://www.jra.go.jp/JRADB/" + file, { method: "POST", signal: AbortSignal.timeout(20000),
    headers: { "User-Agent": "Mozilla/5.0", "Content-Type": "application/x-www-form-urlencoded" }, body: "cname=" + encodeURIComponent(cname) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return new TextDecoder("shift_jis").decode(await res.arrayBuffer());
}
async function retry(job) { for (let i = 0; ; i++) try { return await job(); } catch (e) { if (i === 2) throw e; await sleep(5000); } }

async function main() {
  const arg = process.argv.indexOf("--hours"), until = Date.now() + (arg > 0 ? +process.argv[arg + 1] : 5.5) * 3600e3;
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10).replace(/-/g, "");
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../data/odds"), file = path.join(dir, today + ".json");
  const day = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { date: today, races: {} };
  const top = await retry(() => page("accessD.html", "pw01dli00/F3"));
  const races = [];
  for (const m of new Set([...top.matchAll(/pw01drl\d+\/[0-9A-F]{2}/g)].map(m => m[0]).filter(c => c.split("/")[0].endsWith(today)))) {
    await sleep(2000);
    races.push(...parseList(await retry(() => page("accessD.html", m))).map(r => ({ ...r, key: r.id.slice(9, 21), start: startOf(today, r.post) })));
  }
  console.log(today, races.length, "races,", Object.keys(day.races).length, "saved before");
  for (let r; (r = nextRace(races, day.races, Date.now())) && r.start - LEAD < until;) {
    await sleep(Math.max(2000, r.start - LEAD - Date.now()));
    try {
      const o = parseOdds(await page("accessO.html", oddsName(r.id))), at = Date.now();
      const horses = Object.entries(o.horses).map(([no, v]) => [+no, ...v]);
      if (o.final || horses.length < 5) { r.failed = true; console.log("no odds before the race", r.key, o.at); continue; }
      day.races[r.key] = { before: Math.round((r.start - at) / 60e3), at: o.at, paid: o.paid, o: horses };
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, `{"date":"${today}","races":{\n${Object.entries(day.races).map(([k, v]) => `"${k}":${JSON.stringify(v)}`).join(",\n")}\n}}\n`);
    } catch (e) { console.log("retry", r.key, e.message); await sleep(15000); } // until the race is too close
  }
  console.log("saved", Object.keys(day.races).length);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
