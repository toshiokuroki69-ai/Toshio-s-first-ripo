// パドックナビ — prediction model, shared by the app (browser) and the tests (Node).
// The weights below are hand-set fallbacks. The app uses data/settings.json, fitted on past races by
// tools/build_history.mjs and rechecked by tools/lib.mjs, which holds two sets: with and without the odds.
(function (root) {
  "use strict";

  const WEIGHTS = { ability: 1.5, fit: 0.9, going: 0.9, training: 0.35, jockey: 0.4, burden: 0.06, body: 0.25, paddock: 0.45, pace: 0.5, market: 0, cls: 0 };
  const LABELS = { ability: "近走", fit: "コース適性", going: "馬場適性", training: "調教", jockey: "騎手", burden: "斤量", body: "馬体重", paddock: "パドック", pace: "展開", market: "人気", cls: "クラスの傾向" };
  const SECOND = 0.81, THIRD = 0.65; // see finishing()
  const GOINGS = ["良", "稍重", "重", "不良"];
  const JOCKEY_AVG = 7;          // average win rate, %
  const TAN_RETURN = 0.8;        // 単勝 pays back 80% of the pool
  const MIX = 0.2;               // how far the 単勝 chance moves from the odds toward this model
  // 複勝の狙い目: horses whose 複勝 odds are high for their 単勝 odds. Fitted on the final odds of 6,677 races (2025-2026).
  const VALUE = { slope: 0.955, longshot: 0.432, from: 3.5, min: 0.9, strong: 1, maxOdds: 20, warnOdds: 100 };
  const PADDOCK = [["walk", "歩様"], ["mood", "気配"], ["shape", "馬体"], ["sweat", "発汗"]];

  // latitude / longitude of the ten JRA courses
  const VENUES = {
    "札幌": [43.077, 141.325], "函館": [41.783, 140.777], "福島": [37.765, 140.481], "新潟": [37.948, 139.186],
    "東京": [35.665, 139.485], "中山": [35.726, 139.960], "中京": [35.066, 136.990], "京都": [34.906, 135.724],
    "阪神": [34.780, 135.363], "小倉": [33.843, 130.875],
  };

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const mean = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
  const num = v => (v === "" || v == null || !Number.isFinite(+v) ? null : +v);
  const half = s => String(s ?? "").replace(/[０-９．＋－／]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0));

  // How strong the field was: a place in a better class counts for more. An unknown class adds nothing.
  const CLASS = { "未勝": -0.75, "1勝": -0.5, "2勝": -0.25, "3勝": 0, OP: 0.25, G3: 0.5, G2: 0.75, G1: 1 };

  // "2/16芝1600良G3 5/18ダ1800重2勝" (newest first) → runs. Everything after the places is optional.
  function parsePast(text) {
    return half(text).split(/[\s,、　]+/).map(t => {
      const m = t.match(/^(\d{1,2})\/(\d{1,2})(芝|ダ)?(\d{3,4})?(良|稍重|稍|重|不良|不)?(未勝|[123]勝|OP|G[123])?(?:@(\d{1,2}))?$/);
      if (!m) return null;
      const pos = +m[1], n = +m[2];
      if (pos < 1 || n < 2 || pos > n) return null;
      const g = { "稍": "稍重", "不": "不良" }[m[5]] || m[5] || null;
      return { pos, n, surface: m[3] || null, dist: m[4] ? +m[4] : null, going: g, cls: m[6] || null, corner: m[7] && +m[7] <= n ? +m[7] : null, perf: 1 - 2 * (pos - 1) / (n - 1) + (CLASS[m[6]] ?? 0) };
    }).filter(Boolean).slice(0, 10);
  }

  // recency-weighted average of finishing performance (-1 last … +1 first)
  function form(runs) {
    let s = 0, w = 0;
    runs.forEach((r, i) => { const k = Math.pow(0.8, i); s += r.perf * k; w += k; });
    return w ? s / w : 0;
  }
  // how much better a subset of runs is than all of them, shrunk when the subset is small
  const edge = (sub, all) => (sub.length ? (mean(sub.map(r => r.perf)) - mean(all.map(r => r.perf))) * sub.length / (sub.length + 3) : 0);

  // 脚質 from the position at the first corner of past races: early = 1 always leads, 0 always last
  function runningStyle(h) {
    const runs = parsePast(h.past).filter(r => r.corner);
    if (!runs.length) return null;
    const early = mean(runs.map(r => 1 - (r.corner - 1) / (r.n - 1))), led = runs.filter(r => r.corner === 1).length / runs.length;
    return { early, style: led >= 0.5 ? "逃げ" : early >= 0.72 ? "先行" : early >= 0.35 ? "差し" : "追込" };
  }
  // Expected pace from how many horses want the lead. `front` is how much being near the lead helps (minus: hurts).
  function paceOf(styles) {
    const known = styles.filter(Boolean);
    if (known.length < 3 || known.length < styles.length / 2) return null;
    const lead = known.filter(s => s.style === "逃げ").length, share = known.filter(s => s.early >= 0.72).length / known.length;
    if (lead >= 3 || share >= 0.45) return { label: "ハイペース", front: -0.5, note: "前に行きたい馬が多く、差し・追込が有利になりやすい", lead };
    if (lead <= 1 && share <= 0.25) return { label: "スローペース", front: 1, note: "前に行く馬が少なく、逃げ・先行が有利になりやすい", lead };
    return { label: "平均ペース", front: 0.35, note: "極端な有利・不利は出にくい", lead };
  }

  // The class of a race from its name in JRA's lists. Graded races are known by name from the trend data.
  function classOf(title, graded = {}) {
    const name = (title || "").split(" ")[0];
    if (graded[name]) return graded[name][0][1];
    const m = /([123])勝クラス/.exec(title || "");
    return /新馬|未勝利/.test(title || "") ? "未勝" : m ? m[1] + "勝" : /オープン/.test(title || "") ? "OP" : "";
  }
  const popBand = p => (p === 1 ? 0 : p <= 3 ? 1 : p <= 5 ? 2 : p <= 9 ? 3 : 4);
  // Popularity (from the odds) → its usual chance of winning, and how that differs in this class of race.
  // history: { popWin: [chance by popularity], clsAdj: { "未勝芝": [five bands] } }. Needs every horse's odds.
  function marketFeatures(H, race, history) {
    const odds = H.map(h => num(h.odds));
    if (!history?.popWin || odds.some(o => !(o > 0))) return null;
    const adj = history.clsAdj?.[(race.cls || "") + race.surface];
    return odds.map(o => {
      const pop = 1 + odds.filter(x => x < o).length;
      return { market: Math.log(history.popWin[Math.min(pop, 18) - 1]), cls: adj ? adj[popBand(pop)] : 0 };
    });
  }

  const TRAINING = { A: 1, B: 0.4, C: -0.3, D: -1 };
  function paddockScore(p) {
    const v = PADDOCK.map(([k]) => p?.[k] || 0);
    return v.some(x => x) ? v.reduce((a, b) => a + b, 0) / PADDOCK.length : 0;
  }

  function rawFeatures(h, race, style, pace) {
    const runs = parsePast(h.past), wet = race.going && race.going !== "良";
    const dist = num(race.dist), hwd = num(h.hwd), jwin = num(h.jwin);
    return {
      ability: runs.length ? form(runs) * runs.length / (runs.length + 1) : null,
      fit: edge(runs.filter(r => r.surface && r.surface === race.surface && (!dist || !r.dist || Math.abs(r.dist - dist) <= 200)), runs),
      going: wet ? edge(runs.filter(r => r.going && r.going !== "良"), runs) : 0,
      training: TRAINING[h.training] ?? 0,
      jockey: jwin == null ? null : Math.log((jwin + 1) / (JOCKEY_AVG + 1)),
      burden: num(h.kin) == null ? null : -num(h.kin),
      body: hwd == null ? 0 : -clamp((Math.abs(hwd) - 8) / 10, 0, 1.5),
      paddock: paddockScore(h.paddock),
      pace: pace && style ? style.early * pace.front : null,
    };
  }

  // Win probabilities → probabilities of the first three. The exponents flatten 2nd and 3rd place, because
  // using the win probabilities unchanged overstates how often favourites fill the lower places.
  function finishing(win) {
    const n = win.length, a = win.map(p => Math.pow(p, SECOND)), b = win.map(p => Math.pow(p, THIRD));
    const A = a.reduce((s, x) => s + x, 0), B = b.reduce((s, x) => s + x, 0);
    const tri = [];
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const pij = win[i] * a[j] / (A - a[i]);
      for (let k = 0; k < n; k++) if (k !== i && k !== j) tri.push([i, j, k, pij * b[k] / (B - b[i] - b[j])]);
    }
    return tri;
  }

  // horses: [{ no, odds, fmin, fmax }] still running → every horse with its chance of a paid place and what 100 yen (as 1)
  // on 複勝 returns on average, best first. Uses only the odds, not this app's prediction. null unless all odds are known.
  function placeValue(horses, paidPlaces) {
    const H = horses.map(h => ({ no: h.no, odds: num(h.odds), lo: num(h.fmin), hi: num(h.fmax) }));
    if (H.length < 5 || H.some(h => !(h.odds > 0 && h.lo > 0 && h.hi > 0))) return null;
    const paid = paidPlaces || (H.length >= 8 ? 3 : 2), Q = H.reduce((s, h) => s + 1 / h.odds, 0);
    const u = H.map(h => { const l = Math.log(1 / h.odds / Q); return Math.exp(VALUE.slope * l + VALUE.longshot * Math.min(0, l + VALUE.from)); });
    const S = u.reduce((s, x) => s + x, 0), place = H.map(() => 0);
    for (const [i, j, k, p] of finishing(u.map(x => x / S))) { place[i] += p; place[j] += p; if (paid === 3) place[k] += p; }
    return H.map((h, i) => {
      const ev = place[i] * (h.lo * 0.75 + h.hi * 0.25); // the payout is usually near the low end
      return { ...h, place: place[i], ev, pick: h.odds < VALUE.maxOdds && ev >= VALUE.min, strong: h.odds < VALUE.maxOdds && ev >= VALUE.strong };
    }).sort((a, b) => b.ev - a.ev);
  }

  // user: multipliers for the parts the user can emphasise, 1 = standard
  // settings: data/settings.json (weights: with odds, noOdds: without)
  function predict(race, user = {}, settings = {}) {
    const H = race.horses.filter(h => !h.out && (h.name || h.past || num(h.odds)));
    if (H.length < 3) return null;
    const styles = H.map(runningStyle), pace = paceOf(styles);
    const market = marketFeatures(H, race, settings.history);
    const W = { ...WEIGHTS, ...(market ? settings.weights : settings.noOdds) };
    const raw = H.map((h, i) => ({ ...rawFeatures(h, race, styles[i], pace), market: market ? market[i].market : null, cls: market ? market[i].cls : null }));
    const parts = H.map(() => ({}));
    for (const k of Object.keys(W)) {
      const known = raw.map(r => r[k]).filter(v => v != null), m = mean(known);
      raw.forEach((r, i) => { parts[i][k] = r[k] == null ? 0 : (r[k] - m) * W[k] * (user[k] ?? 1); });
    }
    const score = parts.map(p => Object.values(p).reduce((s, v) => s + v, 0));
    const e = score.map(Math.exp), S = e.reduce((s, v) => s + v, 0), win = e.map(v => v / S);
    const tri = finishing(win), nos = H.map(h => h.no);

    const paid = H.length >= 8 ? 3 : 2; // 複勝 pays three places from 8 runners, two for 5-7
    const place = H.map(() => 0), bags = { umaren: {}, wide: {}, sanpuku: {}, santan: {} };
    const add = (bag, idx, p, ordered) => {
      const c = idx.map(i => nos[i]);
      const key = (ordered ? c : c.sort((x, y) => x - y)).join("-");
      bags[bag][key] = (bags[bag][key] || 0) + p;
    };
    for (const [i, j, k, p] of tri) {
      place[i] += p; place[j] += p; if (paid === 3) place[k] += p;
      add("umaren", [i, j], p); add("sanpuku", [i, j, k], p); add("santan", [i, j, k], p, true);
      add("wide", [i, j], p); add("wide", [i, k], p); add("wide", [j, k], p);
    }
    const bets = Object.fromEntries(Object.entries(bags).map(([k, o]) =>
      [k, Object.entries(o).map(([c, p]) => ({ c, p })).sort((x, y) => y.p - x.p).slice(0, 30)]));

    const rows = H.map((h, i) => {
      const odds = num(h.odds);
      const chance = odds > 0 ? Math.pow(TAN_RETURN / odds, 1 - MIX) * Math.pow(win[i], MIX) : null;
      return { no: h.no, name: h.name, horse: h, raw: raw[i], style: styles[i]?.style || "", win: win[i], place: place[i], parts: parts[i], odds, ev: chance == null ? null : chance * odds };
    }).sort((x, y) => y.win - x.win);
    rows.forEach((r, i) => { r.mark = ["◎", "○", "▲", "△", "△"][i] || ""; });

    const filled = {
      "近走": raw.filter(r => r.ability != null).length, "騎手": raw.filter(r => r.jockey != null).length,
      "調教": H.filter(h => TRAINING[h.training] != null).length, "馬体重": H.filter(h => num(h.hwd) != null).length,
      "パドック": H.filter(h => PADDOCK.some(([k]) => h.paddock?.[k])).length,
    };
    return { rows, bets, paid, pace, usedOdds: !!market, n: H.length, filled };
  }

  // Going guessed from hourly rain (mm). hours: hours before the race, old rain counts less as the track dries.
  // The thresholds are rough guesses; the official announcement always wins.
  function estimateGoing(rain, surface) {
    const dry = surface === "ダ" ? 14 : 18;
    const wet = rain.reduce((s, r) => s + (r.hours >= 0 ? r.mm * Math.exp(-r.hours / dry) : 0), 0);
    return { wet, going: wet < 3 ? "良" : wet < 10 ? "稍重" : wet < 25 ? "重" : "不良" };
  }

  // Open-Meteo hourly answer → weather at post time and the rain before it
  function readWeather(j, date, post) {
    const hour = /^\d{1,2}/.exec(post || "")?.[0] ?? "15";
    const at = `${date}T${hour.padStart(2, "0")}:00`, H = j.hourly, i = H.time.indexOf(at);
    if (i < 0) return null;
    const c = H.weather_code[i];
    const sky = c <= 1 ? "晴" : c <= 48 ? "曇" : (c >= 71 && c <= 77) || c === 85 || c === 86 ? "雪" : "雨";
    return {
      sky, temp: H.temperature_2m[i], wind: H.wind_speed_10m[i],
      rain: H.precipitation.slice(0, i + 1).map((mm, k) => ({ hours: i - k, mm: mm || 0 })),
    };
  }

  // a YouTube address → what to put in the player (only real YouTube addresses are accepted)
  function youtubeId(u) {
    let x; try { x = new URL(String(u).trim()); } catch { return null; }
    const host = x.hostname.replace(/^(www|m)\./, "");
    const id = host === "youtu.be" ? x.pathname.slice(1)
      : host === "youtube.com" ? x.searchParams.get("v") || x.pathname.match(/^\/(?:live|embed|shorts)\/([^/]+)/)?.[1] : null;
    return /^[\w-]{11}$/.test(id || "") ? id : null;
  }

  // pasted table: 馬番, 馬名, 騎手, 斤量, 騎手勝率, 調教, 馬体重増減, 単勝, 近走
  function parseTable(text) {
    return String(text).split(/\r?\n/).map(l => l.split(/\t|,|、/).map(s => s.trim())).filter(c => /^\d{1,2}$/.test(half(c[0])) && c[1])
      .map(c => ({ no: +half(c[0]), name: c[1], jockey: c[2] || "", kin: half(c[3]), jwin: half(c[4]),
        training: half(c[5]).toUpperCase().replace(/[Ａ-Ｄ]/g, x => String.fromCharCode(x.charCodeAt(0) - 0xfee0)),
        hwd: half(c[6]), odds: half(c[7]), past: c.slice(8).join(" "), paddock: {} }))
      .filter((h, i, a) => h.no >= 1 && h.no <= 18 && a.findIndex(x => x.no === h.no) === i);
  }

  // 枠番 from the horse number and the number of runners
  function gate(no, n) {
    if (n <= 8) return no;
    if (n <= 16) { const single = 16 - n; return no <= single ? no : single + Math.ceil((no - single) / 2); }
    const triples = n - 16, firstTriple = 8 - triples; // 17: gate 8 has three; 18: gates 7 and 8
    return no <= firstTriple * 2 ? Math.ceil(no / 2) : firstTriple + Math.ceil((no - firstTriple * 2) / 3);
  }

  const api = { VALUE, placeValue, classOf, popBand, rawFeatures, runningStyle, paceOf, WEIGHTS, SECOND, THIRD, LABELS, GOINGS, VENUES, PADDOCK, num, parsePast, predict, estimateGoing, readWeather, youtubeId, parseTable, gate };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.KeibaModel = api;
})(typeof window !== "undefined" ? window : globalThis);
