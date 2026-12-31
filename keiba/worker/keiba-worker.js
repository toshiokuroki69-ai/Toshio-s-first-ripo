// パドックナビ — 出走馬・当日情報の取り込み用 Cloudflare Worker（自分専用）
// アプリのボタンが押されたときだけ、JRA公式サイトと、netkeibaの調教評価のページを読みます。
// 私的利用のためのものです。データは保存も再配布もしません。サーバーのアドレスは人に教えないでください。
// version 3（複勝オッズを追加）
//   ?type=races&date=YYYYMMDD → その日のレース一覧
//   ?type=race&id=..          → 出走馬・騎手（勝率）・斤量・馬体重・単勝・複勝・近4走・調教評価と、発表された馬場
// 自分以外の公開サイトから使われないよう、決まったアプリからの呼び出しにしか答えません。

const APP_ORIGINS = ["https://toshiokuroki69-ai.github.io"];
const JRA = "https://www.jra.go.jp/JRADB/";
const TOP = "pw01dli00/F3", LEADING = "pt01kld00999999993101/48";
const RACE_ID = /^pw01dde\d{22}\/[0-9A-F]{2}$/;

export default {
  async fetch(request) {
    const origin = request.headers.get("Origin") || "";
    const cors = { "Access-Control-Allow-Origin": APP_ORIGINS.includes(origin) ? origin : APP_ORIGINS[0], "Vary": "Origin" };
    const reply = (body, status = 200) => new Response(JSON.stringify(body), {
      status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors },
    });
    const q = new URL(request.url).searchParams, type = q.get("type");
    if (!type) return reply({ ok: true, message: "競馬の取り込みサーバーは動いています" });
    if (!APP_ORIGINS.includes(origin)) return reply({ ok: false, error: "このアプリからは使えません" }, 403);
    try {
      if (type === "races" && /^\d{8}$/.test(q.get("date") || "")) return reply({ ok: true, races: await races(q.get("date")) });
      if (type === "race" && RACE_ID.test(q.get("id") || "")) return reply({ ok: true, race: await race(q.get("id")) });
      return reply({ ok: false, error: "指定の形がちがいます" }, 400);
    } catch (e) {
      return reply({ ok: false, error: e instanceof Known ? e.message : "JRAのページを読めませんでした。時間をおいて試してください。" }, 502);
    }
  },
};

class Known extends Error {}

// Menu pages answer only to POST, which Cloudflare does not cache, so pages are kept in memory for `ttl` seconds.
const memory = new Map();
async function page(file, cname, ttl) {
  const kept = memory.get(cname);
  if (kept && Date.now() < kept.until) return kept.html;
  const res = await fetch(JRA + file, { method: "POST", headers: { "User-Agent": "Mozilla/5.0", "Content-Type": "application/x-www-form-urlencoded" }, body: "cname=" + encodeURIComponent(cname) });
  if (!res.ok) throw new Known(`JRAのサイトが応答しません（${res.status}）`);
  const html = new TextDecoder("shift_jis").decode(await res.arrayBuffer());
  if (memory.size >= 20) memory.delete(memory.keys().next().value);
  memory.set(cname, { html, until: Date.now() + ttl * 1000 });
  return html;
}

async function races(date) {
  const top = await page("accessD.html", TOP, 600);
  const days = [...new Set([...top.matchAll(/pw01drl\d+\/[0-9A-F]{2}/g)].map(m => m[0]))].filter(c => c.split("/")[0].endsWith(date));
  return (await Promise.all(days.map(async c => parseList(await page("accessD.html", c, 300))))).flat();
}

async function race(id) {
  const [html, rates, grades, odds] = await Promise.all([page("accessD.html", id, 30), winRates().catch(() => ({})), training(id).catch(() => ({})),
    page("accessO.html", oddsName(id), 30).then(parseOdds).catch(() => ({ horses: {} }))]);
  const r = parseRace(html);
  if (!r.horses.length) throw new Known("出馬表がまだ出ていないか、ページの形が変わりました");
  r.fuku = { at: odds.at || "", paid: odds.paid || "" }; // tells the app that this version reads the 複勝 odds
  for (const h of r.horses) {
    const o = odds.horses[h.no];
    if (o) Object.assign(h, { odds: o[0], fmin: o[1], fmax: o[2] }); // both kinds of odds from the same moment
    h.jwin = rates[h.jid] ?? ""; h.training = grades[h.no] ?? ""; delete h.jid;
  }
  return r;
}

// training grades (A-D) by horse number; one page per race, kept for an hour, and the race loads without it if it fails
async function training(id) {
  const key = "training " + id, kept = memory.get(key);
  if (kept && Date.now() < kept.until) return kept.grades;
  const race = id.slice(11, 15) + id.slice(9, 11) + id.slice(15, 21); // year, venue, meeting, day, race
  const res = await fetch(`https://race.netkeiba.com/race/oikiri.html?race_id=${race}`, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(6000) });
  if (!res.ok) return {};
  const grades = parseTraining(await res.text());
  if (Object.keys(grades).length) memory.set(key, { grades, until: Date.now() + 3600e3 });
  return grades;
}

// this year's win rates of the leading 100 jockeys (changes once a day at most)
async function winRates() {
  const first = await page("accessK.html", LEADING, 21600);
  const next = [...new Set([...first.matchAll(/pt01kld009999999931(0[2-5])\/[0-9A-F]{2}/g)].map(m => m[0]))];
  const rest = await Promise.all(next.map(c => page("accessK.html", c, 21600).catch(() => "")));
  return Object.assign({}, ...[first, ...rest].map(parseRates));
}

// ---------------- page → data ----------------
const text = s => (s || "").replace(/<[^>]+>/g, "").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const pick = (s, re) => text(s.match(re)?.[1]);
const time = s => { const m = s.match(/(\d{1,2})時(\d{2})分/); return m ? m[1].padStart(2, "0") + ":" + m[2] : ""; };

export function parseList(html) {
  const venue = (html.match(/\d+回(札幌|函館|福島|新潟|東京|中山|中京|京都|阪神|小倉)\d+日/g) || []);
  const code = { "01": "札幌", "02": "函館", "03": "福島", "04": "新潟", "05": "東京", "06": "中山", "07": "中京", "08": "京都", "09": "阪神", "10": "小倉" };
  return html.split('<th scope="row" class="race_num">').slice(1).map(row => {
    const id = row.match(/pw01dde\d{22}\/[0-9A-F]{2}/)?.[0];
    if (!id) return null;
    // pw01dde 01 [venue 2][year 4][meeting 2][day 2][race 2][date 8]
    return { id, venue: code[id.slice(9, 11)] || venue[0] || "", no: +id.slice(19, 21), post: time(pick(row, /<td class="time">([\s\S]*?)<\/td>/)),
      name: pick(row, /<td class="race_name">([\s\S]*?)<\/td>/) };
  }).filter(Boolean);
}

// The odds page of a race. JRA ends every page name with a check number (hex, mod 256); it differs from the race page's
// by a fixed amount, so the odds page needs no extra list page. S3 is the page for race day, 10 the one for later days.
export function oddsName(id) {
  const later = id.startsWith("pw01dde10"), check = (parseInt(id.slice(-2), 16) + (later ? 0xfe : 0xa3)) % 256;
  return `pw151ou${later ? "10" : "S3"}${id.slice(9, 29)}Z/${check.toString(16).toUpperCase().padStart(2, "0")}`;
}
// 単勝・複勝 odds: { at: when, final, paid: places paid, horses: { no: [単勝, 複勝 low, 複勝 high] } }. Horses without odds are left out.
export function parseOdds(html) {
  const horses = {}, value = (row, re) => parseFloat(pick(row, re).replace(/,/g, ""));
  for (const row of html.split('<td class="num">').slice(1)) {
    const o = [value(row, /<td class="odds_tan">([\s\S]*?)<\/td>/), value(row, /<span class="min">([\s\S]*?)<\/span>/), value(row, /<span class="max">([\s\S]*?)<\/span>/)];
    if (parseInt(row, 10) > 0 && o.every(x => x > 0)) horses[parseInt(row, 10)] = o;
  }
  const at = pick(html, /<div class="refresh_line">\s*<div class="cell time">([\s\S]*?)<\/div>/);
  return { at, final: /最終|確定/.test(at), paid: +(html.match(/複勝（(\d)着払い）/)?.[1] || 0), horses };
}

export function parseRates(html) {
  const out = {};
  for (const row of html.split("<tr>").slice(1)) {
    const id = row.match(/pw04kmk(\d+)/)?.[1], rate = row.match(/<td>([01]\.\d{3})<\/td>/)?.[1];
    if (id && rate) out[id] = +(rate * 100).toFixed(1);
  }
  return out;
}

export function parseTraining(html) {
  const out = {};
  for (const row of html.split(/<tr[^>]*HorseList[^>]*>/).slice(1)) {
    const no = row.match(/class="Umaban"[^>]*>\s*(\d{1,2})\s*</)?.[1], g = row.match(/class="Rank_[^"]*"[^>]*>\s*([A-D])\s*</)?.[1];
    if (no && g) out[no] = g;
  }
  return out;
}

export function parseRace(html) {
  const course = pick(html, /<div class="cell course">([\s\S]*?)<\/div>/);
  const surface = /ダート/.test(course) && !/芝/.test(course) ? "ダ" : "芝";
  const head = html.match(/<div class="cell baba">([\s\S]*?)<\/ul>/)?.[1] || "";
  const goings = Object.fromEntries([...head.matchAll(/class="cap">([^<]+)<\/span><span class="txt">([^<]+)</g)].map(m => [m[1].trim(), m[2].trim()]));
  const horses = [];
  for (const row of html.split('<td class="waku">').slice(1)) {
    const no = +pick(row, /<td class="num">([\s\S]*?)<\/td>/);
    if (!no) continue; // numbers are not drawn yet
    const [now, ...past] = row.split(/<td class="past /);
    const jockey = now.match(/<p class="jockey">([\s\S]*?)<\/p>/)?.[1] || "";
    const odds = parseFloat(pick(now, /<div class="odds_line">\s*<span class="num">([\s\S]*?)<\/span>/));
    const change = now.match(/class="transition">\(([+\-±]?\d+)\)/)?.[1];
    horses.push({
      no, name: pick(now, /<div class="name">([\s\S]*?)<\/div>/), jockey: text(jockey.replace(/<span[\s\S]*?<\/span>/g, "")), jid: jockey.match(/pw04kmk(\d+)/)?.[1],
      kin: parseFloat(pick(now, /<p class="weight">([\s\S]*?)<\/p>/)) || "", hwd: change ?? "", odds: odds > 0 ? odds : "",
      out: /出走取消|競走除外|取消|除外/.test(text(now)),
      past: past.map(run).filter(Boolean).join(" "),
    });
  }
  return { surface, dist: parseInt((course.match(/([\d,]+)\s*メートル/)?.[1] || "").replace(",", ""), 10) || "", post: time(pick(html, /<div class="cell time">([\s\S]*?)<\/div>/)),
    going: ["良", "稍重", "重", "不良"].find(g => g === goings[surface === "ダ" ? "ダート" : "芝"]) || null, sky: goings["天候"] || null, horses };
}

// one past run → "着順/頭数 芝ダ 距離 馬場 格 @最初のコーナーの順位", e.g. 5/18芝2400良G1@3
function run(td) {
  const pos = parseInt(pick(td, /<div class="place">([\s\S]*?)<\/div>/), 10), n = parseInt(pick(td, /<span class="max">([\s\S]*?)<\/span>/), 10);
  if (!(pos > 0 && n > 1)) return null;
  const d = pick(td, /<span class="dist">([\s\S]*?)<\/span>/).replace(",", "");
  const s = /障/.test(d) ? "" : /ダ/.test(d) ? "ダ" : /芝/.test(d) ? "芝" : "";
  const corner = s && td.match(/<div class="corner_list">[\s\S]*?<li[^>]*>\s*(\d{1,2})\s*</)?.[1];
  const g = pick(td, /<span class="condition">([\s\S]*?)<\/span>/);
  return `${pos}/${n}${s}${s ? d.match(/\d{3,4}/)?.[0] || "" : ""}${["良", "稍重", "重", "不良"].includes(g) ? g : ""}${s ? grade(td) : ""}${corner ? "@" + corner : ""}`;
}
function grade(td) {
  const cell = td.match(/<div class="r_class">([\s\S]*?)<\/div>/)?.[1] || "";
  const g = text(cell.match(/alt="([^"]*)"/)?.[1] || cell), name = pick(td, /<div class="race_line">\s*<div class="name">([\s\S]*?)<\/div>/);
  const roman = g.match(/(?:G|Jpn)([ⅠⅡⅢ])/);
  if (roman) return "G" + ("ⅠⅡⅢ".indexOf(roman[1]) + 1);
  if (/OP|リステッド/.test(g)) return "OP";
  const wins = (g + name).match(/([123])勝/);
  return wins ? wins[1] + "勝" : /未勝利|新馬|メイクデビュー/.test(name) ? "未勝" : "";
}
