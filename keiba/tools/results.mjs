// Past results: JRA result pages → races, and races → what was known before each one.
import { parseResult } from "./lib.mjs";
const text = s => (s || "").replace(/<[^>]+>/g, "").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const pick = (s, re) => text(s.match(re)?.[1]);
const VENUE = ["札幌", "函館", "福島", "新潟", "東京", "中山", "中京", "京都", "阪神", "小倉"];
const CLASSES = [[/新馬|未勝利/, "未勝"], [/1勝|500万/, "1勝"], [/2勝|1000万/, "2勝"], [/3勝|1600万/, "3勝"], [/オープン/, "OP"]];

// one page holds one race or a whole day (「全レース結果」)
export function parseResults(html) {
  return html.split(/<div class="race_header(?: [^"]*)?">/).slice(1).map(b => {
    const d = b.match(/<div class="cell date">\s*(\d{4})年(\d{1,2})月(\d{1,2})日[\s\S]*?(\d+)回(\S+?)(\d+)日/), no = +(b.match(/race_num_main\/race_num_(\d+)|race_number_main\/race_num_(\d+)/)?.slice(1).find(Boolean) || 0);
    const course = pick(b, /<div class="cell course">([\s\S]*?)<\/div>/), dist = +(course.match(/([\d,]+)\s*メートル/)?.[1] || "").replace(",", "");
    if (!d || !no || !dist) return null;
    const title = b.match(/<span class="race_name">([\s\S]*?)<\/h2>/)?.[1] || "", grade = "ⅠⅡⅢ".indexOf(text(title.match(/alt="([^"]*)"/)?.[1]).match(/[ⅠⅡⅢ]/)?.[0] ?? "x") + 1;
    const cls = pick(b, /<div class="cell class">([\s\S]*?)<\/div>/), jump = /障/.test(cls + pick(b, /<div class="cell category">([\s\S]*?)<\/div>/) + course);
    const res = parseResult(b);
    // retired riders have no link, so their name stands in for the id
    const horses = b.split(/<td class="place">/).slice(1).map(r => {
      const g = re => r.match(re)?.[1], sexAge = pick(r, /<td class="age">([\s\S]*?)<\/td>/), pos = parseInt(r, 10);
      return { no: +g(/<td class="num">\s*(\d+)/), gate: +g(/枠(\d)/), hid: g(/pw01dud\d{2}(\d+)\//), jid: g(/pw04kmk(\d+)/) || pick(r, /<td class="jockey">([\s\S]*?)<\/td>/).replace(/[▲△☆◇★]/g, ""), sex: sexAge[0], age: +sexAge.replace(/\D/g, ""),
        kin: parseFloat(pick(r, /<td class="weight">([\s\S]*?)<\/td>/)), hwd: g(/<td class="h_weight">\d*<span>\(([+-]?\d+)\)/), pop: +g(/<td class="pop">\s*(\d+)/) || null,
        corner: +g(/<div class="corner_list">[\s\S]*?<li[^>]*>\s*(\d+)/) || null, pos: pos > 0 ? pos : 0 };
    }).filter(h => h.no && h.pop); // no popularity: scratched
    const two = x => String(x).padStart(2, "0"), id = two(VENUE.indexOf(d[5]) + 1) + d[1] + two(d[4]) + two(d[6]) + two(no);
    return { id, date: d[1] + d[2].padStart(2, "0") + d[3].padStart(2, "0"), venue: d[5], no, name: pick(b, /<span class="race_name">([\s\S]*?)(?:<span class="grade_icon|<\/span>)/), jump,
      cls: grade && !jump ? "G" + grade : CLASSES.find(c => c[0].test(cls))?.[1] || "", surface: /ダート/.test(course) && !/芝/.test(course) ? "ダ" : "芝", dist, going: res.going, horses, pay: res.pay };
  }).filter(r => r && VENUE.includes(r.venue) && r.horses.length >= 3);
}

// Adds to every horse its last four runs and its jockey's win rate this year, both as they stood that morning.
export function withHistory(races) {
  const runs = new Map(), riders = new Map();
  races.sort((a, b) => a.date.localeCompare(b.date) || a.venue.localeCompare(b.venue) || a.no - b.no);
  for (let i = 0; i < races.length;) {
    let j = i; while (j < races.length && races[j].date === races[i].date) j++;
    const day = races.slice(i, j), year = day[0].date.slice(0, 4);
    for (const r of day) for (const h of r.horses) {
      h.past = (runs.get(h.hid) || []).join(" ");
      const k = riders.get(year + h.jid); h.jwin = k ? +(k[1] / k[0] * 100).toFixed(1) : "";
    }
    for (const r of day) for (const h of r.horses) {
      const n = r.horses.length, k = riders.get(year + h.jid) || [0, 0];
      k[0]++; if (h.pos === 1) k[1]++; riders.set(year + h.jid, k);
      if (h.pos > 0) runs.set(h.hid, [`${h.pos}/${Math.max(n, h.pos)}${r.jump ? "" : `${r.surface}${r.dist}${r.going || ""}${r.cls}${h.corner ? "@" + h.corner : ""}`}`, ...(runs.get(h.hid) || [])].slice(0, 4));
    }
    i = j;
  }
  return races;
}
