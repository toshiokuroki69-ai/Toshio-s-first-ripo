// Runs on GitHub Actions after racing: predicts every finished race JRA still lists, scores it with the real
// payouts, rebuilds data/report.json and refits the weights when enough races have come in (see lib.mjs).
//   node keiba/tools/collect.mjs [--wait 2]
// Pages are read one at a time. Nothing is read from netkeiba, and no names are stored.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { parseList, parseRace, parseRates } from "../worker/keiba-worker.js";
import { parseResults } from "./results.mjs";
import { addRace } from "./trends.mjs";
import { parseResult, scoreRace, scoreValue, makeReport, tune } from "./lib.mjs";

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), "../data"), DAYS = path.join(DATA, "results");
const arg = process.argv.indexOf("--wait"), WAIT = (arg > 0 ? +process.argv[arg + 1] : 2) * 1000;
const read = (f, d) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : d);
const uniq = (html, re) => [...new Set([...html.matchAll(re)].map(m => m[0]))];

async function page(file, cname) {
  for (let i = 0; ; i++) {
    await new Promise(r => setTimeout(r, WAIT * (i + 1)));
    try {
      const res = await fetch("https://www.jra.go.jp/JRADB/" + file, { method: "POST", signal: AbortSignal.timeout(20000),
        headers: { "User-Agent": "Mozilla/5.0", "Content-Type": "application/x-www-form-urlencoded" }, body: "cname=" + encodeURIComponent(cname) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return new TextDecoder("shift_jis").decode(await res.arrayBuffer());
    } catch (e) { if (i === 2) throw e; }
  }
}

fs.mkdirSync(DAYS, { recursive: true });
const TRENDS = path.join(DATA, "trends.json"), trends = read(TRENDS, null);
let settings = read(path.join(DATA, "settings.json"), {}), rates = null, added = 0, failed = 0;
const top = await page("accessD.html", "pw01dli00/F3");
const meetings = uniq(top, /pw01drl\d+\/[0-9A-F]{2}/g);
if (!meetings.length) console.log("no meetings listed");
for (const meeting of meetings) {
  const date = meeting.split("/")[0].slice(-8), file = path.join(DAYS, date + ".json"), day = read(file, { date, races: [] }), before = read(path.join(DATA, "odds", date + ".json"), { races: {} }).races;
  const list = await page("accessD.html", meeting);
  const results = Object.fromEntries(uniq(list, /pw01sde\d{22}\/[0-9A-F]{2}/g).map(c => [c.slice(9, 21), c]));
  for (const r of parseList(list)) {
    const key = r.id.slice(9, 21); // venue, year, meeting, day, race
    if (!results[key] || day.races.some(x => x.id === key)) continue;
    try {
      if (!rates) {
        const first = await page("accessK.html", "pt01kld00999999993101/48"); // JRA updates this on race day, so in the evening it already holds that day: a slight hindsight (about 0.2 points)
        rates = parseRates(first);
        for (const c of uniq(first, /pt01kld009999999931(0[2-5])\/[0-9A-F]{2}/g)) Object.assign(rates, parseRates(await page("accessK.html", c)));
      }
      const race = parseRace(await page("accessD.html", r.id));
      for (const h of race.horses) h.jwin = rates[h.jid] ?? "";
      const html = await page("accessS.html", results[key]), past = parseResults(html)[0];
      race.cls = past?.cls;
      const result = parseResult(html), s = scoreRace(race, result, settings), value = before[key] && scoreValue(before[key], race, result);
      if (!s) { console.log("skipped", key); continue; }
      day.races.push({ id: key, surface: race.surface, dist: race.dist, version: settings.version || 0, ...s, ...(value ? { value } : {}) });
      added++;
      if (trends && past && date > trends.built) {
        for (const h of past.horses) h.past = race.horses.find(x => x.no === h.no)?.past || "";
        addRace(trends, past, r.name.split(" ")[0]);
        fs.writeFileSync(TRENDS, JSON.stringify(trends));
      }
      fs.writeFileSync(file, `{"date":"${date}","races":[\n${day.races.map(x => JSON.stringify(x)).join(",\n")}\n]}\n`); // after each race, so a stopped run loses nothing
    } catch (e) { failed++; console.log("failed", key, e.message); }
  }
}

const days = fs.readdirSync(DAYS).filter(f => /^\d{8}\.json$/.test(f)).sort().map(f => read(path.join(DAYS, f)));
const races = days.flatMap(d => d.races);
console.log(`added ${added}, failed ${failed}, total ${races.length}`);
if (races.length !== (read(path.join(DATA, "report.json"), null)?.total.races ?? 0)) {
  settings = tune(races, settings);
  fs.writeFileSync(path.join(DATA, "settings.json"), JSON.stringify(settings, null, 1) + "\n");
  const now = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace("T", " ");
  fs.writeFileSync(path.join(DATA, "report.json"), JSON.stringify(makeReport(days, now, settings.version || 0)) + "\n");
  console.log(settings.note);
}
if (failed && !added) process.exit(1);
