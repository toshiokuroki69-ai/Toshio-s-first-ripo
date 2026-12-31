// パドックナビ: horse-race predictor. Uses the layout and the "own server" idea of ../kyotei.
(() => {
  "use strict";
  const M = window.KeibaModel;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } };
  const pct = (p, d = 0) => (p * 100).toFixed(d) + "%";
  const K = { race: "keiba-race-v1", pref: "keiba-pref-v1", hist: "keiba-history-v1", server: "keiba-server-v1" };
  const CHANNEL = "UCj6AKkCWS6FJqf0o5wP45eQ"; // JRA公式チャンネル (@jraofficial)
  const BETS = { umaren: "馬連", wide: "ワイド", sanpuku: "三連複", santan: "三連単" };
  const SLIDERS = { market: "人気（オッズ）", paddock: "パドック", training: "調教", jockey: "騎手", going: "馬場適性", pace: "展開" };
  const today = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10); // Japan date
  const blank = no => ({ no, name: "", paddock: {} });
  const fresh = () => ({ date: today(), venue: "東京", raceNo: 11, surface: "芝", dist: "", post: "", goingSet: "", horses: Array.from({ length: 8 }, (_, i) => blank(i + 1)) });

  let race = load(K.race, null) || fresh();
  const pref = { bet: "umaren", points: 6, user: {}, ...load(K.pref, {}) };
  let server = load(K.server, ""), weather = null, weatherNote = "", last = null, raceList = [], tuned = {}, report = null, trends = null, picked = {};

  const goingFrom = () => (race.goingSet ? (race.official ? "（JRA発表）" : "（選択）") : weather ? "（推定）" : "（仮）");
  const going = () => race.goingSet || weather?.est || "良";
  const box = no => {
    const n = Math.max(race.horses.length, ...race.horses.map(h => h.no));
    return `<span class="num sm n${M.gate(no, n)}">${no}</span>`;
  };
  const combo = c => `<span class="combo">${c.split("-").map(n => box(+n)).join('<span class="dash">-</span>')}</span>`;

  // ---------------- race tab ----------------
  const FIELDS = [["name", "馬名", "text"], ["jockey", "騎手", "text"], ["jwin", "騎手の勝率%", "number"], ["kin", "斤量kg", "number"],
    ["hwd", "馬体重の増減", "text"], ["odds", "単勝オッズ", "number"]];
  function renderRace() {
    $("#date").value = race.date;
    $$("[data-r]").forEach(el => { el.value = race[el.dataset.r] ?? ""; });
    renderSelects();
    const open = new Set($$(".horse[open]").map(d => d.dataset.no));
    $("#horses").innerHTML = race.horses.map((h, i) => `
      <details class="card horse${h.out ? " out" : ""}" data-no="${h.no}"${open.has(String(h.no)) ? " open" : ""}>
        <summary>${box(h.no)}<span class="nm">${esc(h.name) || "（馬名なし）"} <small>${esc(h.jockey)}</small></span><small>${h.odds ? esc(h.odds) + "倍" : ""}</small></summary>
        <div class="fields">
          ${FIELDS.map(([k, l, t]) => `<label>${l}<input type="${t}" ${t === "number" ? 'inputmode="decimal" step="any"' : ""} data-i="${i}" data-k="${k}" value="${esc(h[k])}"></label>`).join("")}
          <label>調教<select data-i="${i}" data-k="training">${["", "A", "B", "C", "D"].map(v => `<option value="${v}"${v === (h.training || "") ? " selected" : ""}>${v || "不明"}</option>`).join("")}</select></label>
          <label class="check"><input type="checkbox" data-i="${i}" data-k="out"${h.out ? " checked" : ""}> 取消・除外</label>
          <label class="full">近走（新しい順。着順/頭数 芝・ダ 距離 馬場 格 @最初のコーナーの順位）<input type="text" data-i="${i}" data-k="past" value="${esc(h.past)}" placeholder="1/16芝1600良G3 3/12芝1800稍3勝"></label>
        </div>
      </details>`).join("");
    // JRA's race id holds the numbers netkeiba uses: year, venue, meeting, day, race
    const m = /^pw01dde\d{2}(\d{2})(\d{4})(\d{6})/.exec(race.id || "");
    $("#oikiriLink").hidden = !m;
    if (m) $("#oikiriLink").href = `https://race.netkeiba.com/race/oikiri.html?race_id=${m[2]}${m[1]}${m[3]}`;
    $("#btnAdd").hidden = race.horses.length >= 18;
  }
  function renderSelects() {
    const venues = raceList.length ? [...new Set(raceList.map(r => r.venue))] : Object.keys(M.VENUES);
    if (!venues.includes(race.venue)) race.venue = venues[0];
    $("#selVenue").innerHTML = venues.map(v => `<option${v === race.venue ? " selected" : ""}>${esc(v)}</option>`).join("");
    const rs = raceList.filter(r => r.venue === race.venue);
    const opts = rs.length ? rs : Array.from({ length: 12 }, (_, i) => ({ no: i + 1 }));
    $("#selRace").innerHTML = opts.map(r => `<option value="${r.no}"${r.no === race.raceNo ? " selected" : ""}>${r.no}R ${esc(r.post)}</option>`).join("");
  }
  function changed() { save(K.race, race); renderResult(); }

  // ---------------- weather (Open-Meteo, no key needed) ----------------
  let weatherJob = 0;
  async function loadWeather() {
    const job = ++weatherJob, at = M.VENUES[race.venue];
    weather = null; weatherNote = "天気を読み込み中…"; renderWeather();
    try {
      const from = new Date(Date.parse(race.date) - 3 * 864e5).toISOString().slice(0, 10);
      const q = new URLSearchParams({ latitude: at[0], longitude: at[1], timezone: "Asia/Tokyo", wind_speed_unit: "ms",
        hourly: "temperature_2m,precipitation,weather_code,wind_speed_10m", start_date: from, end_date: race.date });
      const res = await fetch("https://api.open-meteo.com/v1/forecast?" + q);
      if (!res.ok) throw new Error(res.status);
      const w = M.readWeather(await res.json(), race.date, race.post);
      if (job !== weatherJob) return;
      if (!w) throw new Error("no data");
      weather = { ...w, est: M.estimateGoing(w.rain, race.surface).going };
      weatherNote = "";
    } catch {
      if (job !== weatherJob) return;
      weatherNote = "天気を読み込めませんでした。馬場状態を選んでください（未選択なら良で計算）。";
    }
    renderWeather(); renderResult();
  }
  function renderWeather() {
    const w = weather;
    $("#weather").textContent = w
      ? `発走ごろの天気：${w.sky}・${Math.round(w.temp)}℃・風${w.wind.toFixed(0)}m　馬場：${going()}${goingFrom()}` : weatherNote;
  }

  // ---------------- the user's own server ----------------
  async function call(params) {
    const j = await (await fetch(`${server}?${new URLSearchParams(params)}`)).json();
    if (!j.ok) throw new Error(j.error || "取り込めませんでした。");
    return j;
  }
  const errText = e => (e instanceof TypeError || e instanceof SyntaxError ? "つながりませんでした。電波かサーバーのアドレスを確認してください。" : e.message);
  async function loadList() {
    raceList = [];
    const date = race.date;
    if (server) {
      try {
        const j = await call({ type: "races", date: date.replace(/-/g, "") });
        if (date !== race.date) return;
        raceList = j.races;
        $("#loadMsg").textContent = raceList.length ? "" : "この日の開催はありません。";
      } catch (e) { $("#loadMsg").textContent = errText(e); }
    }
    renderSelects(); loadWeather();
  }
  async function loadRace() {
    const msg = $("#loadMsg");
    if (!server) { msg.textContent = "自動取り込みには、最初に「使い方」タブでサーバーの設定が必要です。"; return; }
    const r = raceList.find(x => x.venue === race.venue && x.no === race.raceNo);
    if (!r) { msg.textContent = "この日のレース一覧にありません。日付を選び直してください。"; return; }
    msg.textContent = "取り込み中…";
    try {
      const j = await call({ type: "race", id: r.id });
      if (r.venue !== race.venue || r.no !== race.raceNo) return;
      picked = {};
      const same = race.id === r.id, old = race.horses;
      race = { date: race.date, venue: r.venue, raceNo: r.no, id: r.id, title: r.name || "", goingSet: j.race.going || (same ? race.goingSet : ""), official: !!j.race.going,
        fuku: j.race.fuku || null,
        surface: j.race.surface, dist: j.race.dist, post: j.race.post || r.post,
        // reloading the same race keeps what the user rated
        horses: j.race.horses.map(h => { const o = same && old.find(x => x.no === h.no); return { ...h, paddock: o?.paddock || {}, training: o?.trainingSet || !h.training ? o?.training || "" : h.training, trainingSet: !!o?.trainingSet }; }) };
      msg.textContent = `${race.horses.length}頭を取り込みました。`;
      renderRace(); renderPaddock(); changed(); loadWeather();
    } catch (e) { msg.textContent = errText(e); }
  }

  // ---------------- paddock tab ----------------
  function showVideo(src) {
    $("#player").innerHTML = `<iframe src="${src}" title="パドック映像" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
    $("#videoMsg").textContent = "映らないときは「YouTubeで開く」から見てください。中継は20〜30秒ほど遅れて届きます。";
  }
  const STATE = { 0: "－", 1: "◎", "-1": "✕" };
  function renderPaddock() {
    $("#paddockList").innerHTML = race.horses.map((h, i) => (h.out ? "" : `<div class="pad-row"><div class="pad-name">${box(h.no)}${esc(h.name) || h.no + "番"}</div>
      <div class="pad-btns">${M.PADDOCK.map(([k, l]) => { const v = h.paddock?.[k] || 0; return `<button type="button" class="v${v}" data-p="${i}" data-key="${k}">${l} ${STATE[v]}</button>`; }).join("")}</div></div>`)).join("");
  }

  // ---------------- prediction tab ----------------
  function why(parts) {
    return Object.entries(parts).filter(([, v]) => Math.abs(v) >= 0.08).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 4)
      .map(([k, v]) => `${M.LABELS[k]}${v > 0 ? "＋" : "－"}`).join("　") || "目立つ材料なし";
  }
  function renderResult() {
    renderWeather();
    const r = M.predict({ ...race, going: going(), cls: M.classOf(race.title, trends?.races) }, pref.user, tuned);
    last = r;
    if (!r) { $("#result").innerHTML = '<div class="card"><p class="empty">「レース」タブで3頭以上の馬を入れると、予想が出ます。</p></div>'; return; }
    const missing = Object.entries(r.filled).filter(([, n]) => n < r.n).map(([k, n]) => `${k}${n}/${r.n}頭`);
    const rows = r.rows.map(x => `<tr><td><span class="mark">${x.mark}</span> ${box(x.no)} ${esc(x.name)}</td><td>${pct(x.win, 1)}</td><td>${pct(x.place)}</td><td>${x.odds ?? "—"}</td><td>${x.ev == null ? "—" : x.ev.toFixed(2)}</td></tr>
      <tr><td class="why" colspan="5">${x.style ? `<b>${x.style}</b>　` : ""}${why(x.parts)}</td></tr>`).join("");
    const picks = r.bets[pref.bet].slice(0, pref.points), sum = picks.reduce((s, x) => s + x.p, 0);
    const chips = (o, on, attr) => o.map(([k, l]) => `<button type="button" class="chip${String(k) === String(on) ? " is-on" : ""}" data-${attr}="${k}">${l}</button>`).join("");
    $("#result").innerHTML = `
      <div class="card"><h2>${esc(race.venue)}${race.raceNo}R　${esc(race.surface)}${esc(race.dist)}　馬場 ${going()}${goingFrom()}</h2>
        ${r.pace ? `<p style="margin:0 0 8px"><b>展開予想：${r.pace.label}</b><br><span class="hint">${r.pace.note}（逃げ候補${r.pace.lead}頭）</span></p>` : '<p class="hint">展開は、過去走の通過順位がないため出せません。取り込んでも出ないときは、サーバーのプログラムが古いので「使い方」タブから貼り直してください。</p>'}
        <table class="picks rank"><thead><tr><th>馬</th><th>勝率</th><th>${r.paid}着内</th><th>単勝</th><th>期待値</th></tr></thead><tbody>${rows}</tbody></table>
        <p class="hint">${r.usedOdds ? "人気（オッズ）を含めて計算しています。" : "<b>全馬のオッズがそろっていないため、人気を入れずに計算しています。当たりにくいので、オッズが出てから取り込み直してください。</b>"}過去の検証では、人気より高く評価した馬を買っても回収率は上がりませんでした。期待値が1を超えていても、買いの目安にはしないでください。</p>
        ${missing.length ? `<p class="hint">未入力があります（平均として計算）：${missing.join("、")}</p>` : ""}</div>
      ${valueCard()}
      <div class="card"><h2>買い目</h2>
        <div class="points">${chips(Object.entries(BETS), pref.bet, "bet")}</div>
        <div class="points">${chips([1, 3, 6, 10, 15].map(n => [n, n + "点"]), pref.points, "points")}</div>
        <table class="picks"><thead><tr><th>${BETS[pref.bet]}</th><th>確率</th></tr></thead><tbody>${picks.map(x => `<tr><td>${combo(x.c)}</td><td>${pct(x.p, 1)}</td></tr>`).join("")}</tbody></table>
        ${pref.bet === "wide" ? "" : `<p class="hint">どれかが当たる確率は合わせて ${pct(sum)}（この計算での見込み）</p>`}</div>
      <button id="btnSave" class="primary" type="button" style="margin-bottom:12px">この予想を履歴に保存</button>`;
  }
  // 複勝の狙い目 (on trial): chosen from JRA's odds only, see placeValue in model.js
  function valueCard() {
    const V = M.VALUE, H = race.horses.filter(h => !h.out), all = M.placeValue(H, race.fuku?.paid);
    const long = H.filter(h => M.num(h.odds) >= V.warnOdds).map(h => box(h.no)).join(" ");
    const warn = long ? `<p class="hint">単勝${V.warnOdds}倍以上：${long}<br>過去の回収率は単勝も複勝も40〜50%台でした。買わないほうが無難です。</p>` : "";
    const card = body => `<div class="card value"><h2>複勝の狙い目 <small>試験中</small></h2>${body}${warn}</div>`;
    if (!all) return card(`<p class="hint">${!race.id ? "「レース」タブでレースを取り込むと出ます（見本や手入力では出ません）。"
      : !race.fuku ? "サーバーのプログラムが古いため、複勝オッズを取り込めません。「使い方」タブからコピーして貼り直し、もう一度取り込んでください。"
      : "複勝オッズがまだそろっていません。発売が始まってから、もう一度取り込んでください。"}</p>`);
    const picks = all.filter(x => x.pick), name = no => H.find(h => h.no === no)?.name;
    return card((picks.length ? `<table class="picks rank"><thead><tr><th>馬</th><th>複勝</th><th>${race.fuku?.paid || (H.length >= 8 ? 3 : 2)}着内</th><th>見込み</th></tr></thead><tbody>${picks.map(x =>
        `<tr><td>${box(x.no)} ${esc(name(x.no))}${x.strong ? ' <b class="hit">特に割安</b>' : ""}</td><td>${x.lo.toFixed(1)}〜${x.hi.toFixed(1)}</td><td>${pct(x.place)}</td><td>${Math.round(x.ev * 100)}円</td></tr>`).join("")}</tbody></table>`
      : '<p style="margin:0 0 8px"><b>見送り</b>：割安な馬はいません。</p>')
      + `<p class="hint">${race.fuku?.at ? `オッズ：${esc(race.fuku.at)}。` : ""}オッズは動くので、<b>発走の5分ほど前に取り込み直して</b>確かめてください。</p>
      <p class="hint">単勝オッズのわりに複勝オッズが高い馬です（単勝${V.maxOdds}倍未満）。「見込み」は100円買ったとき平均で戻る額で、${Math.round(V.min * 100)}円以上を出しています。上の予想の印とは別の計算です。過去の検証では回収率約97%（全部買うと81%）で、<b>100%を超えるとは確認できていません</b>。</p>`);
  }
  function renderSliders() {
    $("#sliders").innerHTML = Object.entries(SLIDERS).map(([k, l]) => `<label class="slider"><span>${l}<b>${pref.user[k] ?? 1}倍</b></span>
      <input type="range" min="0" max="3" step="0.5" data-s="${k}" value="${pref.user[k] ?? 1}"></label>`).join("");
  }

  // ---------------- history ----------------
  const isHit = (h, res) => {
    const s = a => [...a].sort((x, y) => x - y).join("-");
    const won = { umaren: [s(res.slice(0, 2))], sanpuku: [s(res)], santan: [res.join("-")], wide: [s([res[0], res[1]]), s([res[0], res[2]]), s([res[1], res[2]])] }[h.bet];
    return h.buys.some(b => won.includes(b));
  };
  // ---------------- trends (data/trends.json, made by tools/trends.mjs) ----------------
  const POPS = [["1番人気", 0, 1], ["2番人気", 1, 2], ["3番人気", 2, 3], ["4〜5番人気", 3, 5], ["6〜9番人気", 5, 9], ["10番人気〜", 9, 18]];
  const STYLES = ["逃げ", "先行", "差し", "追込"];
  const CLASS_NAMES = { "未勝": "新馬・未勝利", "1勝": "1勝クラス", "2勝": "2勝クラス", "3勝": "3勝クラス", OP: "オープン" };
  // what the race in the first tab belongs to
  function trendKeys() {
    const name = (race.title || "").split(" ")[0], cls = M.classOf(race.title, trends?.races);
    return { named: trends?.races[name] ? name : "", course: `${race.venue}${race.surface}${race.dist}`, cls: cls + race.surface };
  }
  function renderTrend() {
    if (!trends) { $("#trend").innerHTML = '<p class="empty">傾向のデータを読み込めませんでした。</p>'; return; }
    const G = Object.fromEntries(Object.entries(trends.groups).filter(([, g]) => g.n >= 20)), now = { ...trendKeys(), ...picked };
    const courses = Object.keys(G).filter(k => /^..[芝ダ]\d/.test(k)).sort((a, b) => a.localeCompare(b, "ja", { numeric: true }));
    const classes = Object.keys(CLASS_NAMES).concat("G3", "G2", "G1").flatMap(c => [c + "芝", c + "ダ"]).filter(k => G[k]);
    const opt = (list, v, label = x => x) => '<option value="">選んでください</option>' + list.map(x => `<option value="${esc(x)}"${x === v ? " selected" : ""}>${esc(label(x))}</option>`).join("");
    const className = k => (CLASS_NAMES[k.slice(0, -1)] || k.slice(0, -1)) + "・" + (k.endsWith("ダ") ? "ダート" : "芝");
    $("#selNamed").innerHTML = opt(Object.keys(trends.races).filter(n => trends.races[n].length >= 3).sort((a, b) => a.localeCompare(b, "ja")), now.named);
    $("#selCourse").innerHTML = opt(courses, now.course); $("#selClass").innerHTML = opt(classes, now.cls, className);
    $("#trend").innerHTML = (trends.races[now.named]?.length >= 3 ? namedCard(now.named) : "") + (G[now.course] ? groupCard(now.course, G[now.course], true) : "") + (G[now.cls] ? groupCard(className(now.cls), G[now.cls], false) : "")
      || '<p class="empty">上から選ぶと、過去の傾向が出ます。</p>';
  }
  function namedCard(name) {
    const L = trends.races[name], all = trends.groups.all, win5 = L.filter(r => r[4] && r[4][0] <= 5).length;
    const usual = all.pop.slice(0, 5).reduce((s, c) => s + c[1], 0) / all.pop.reduce((s, c) => s + c[1], 0);
    const bands = POPS.map(([l, a, b]) => { const at = p => L.filter(r => r[p] && r[p][0] > a && r[p][0] <= b).length; return `<tr><td>${l}</td><td>${at(4)}</td><td>${at(5)}</td><td>${at(6)}</td></tr>`; }).join("");
    return `<div class="card"><h2>${esc(name)}　過去${L.length}回</h2>
      <p style="margin:0 0 8px">1着が<b>1〜5番人気</b>だったのは <b>${L.length}回中${win5}回</b><br><span class="hint">全レースの平均では${pct(usual)}なので、${Math.abs(win5 / L.length - usual) < 0.2 ? "ほぼ平均どおりです。" : win5 / L.length > usual ? "平均より堅めです。" : "平均より荒れています。"}</span></p>
      <table class="band"><thead><tr><th>人気</th><th>1着</th><th>2着</th><th>3着</th></tr></thead><tbody>${bands}</tbody></table>
      <h3>年ごとの結果（人気 / 枠 / 年齢）</h3>
      <table class="band"><thead><tr><th>年</th><th>1着</th><th>2着</th><th>3着</th></tr></thead><tbody>${L.map(r => `<tr><td>${r[0]}</td>${[4, 5, 6].map(p => `<td>${r[p] ? `<b>${r[p][0]}人</b> ${r[p][1]}枠 ${r[p][2]}歳` : "—"}</td>`).join("")}</tr>`).join("")}</tbody></table>
      <p class="hint">${new Set(L.map(r => r[2])).size > 1 ? "年によってコースや競馬場がちがいます。" : ""}10回ほどの数字なので、偏りの多くは偶然です。</p></div>`;
  }
  function groupCard(title, g, detail) {
    const all = trends.groups.all, sum = (t, a, b) => t.slice(a, b).reduce((s, c) => s.map((v, i) => v + c[i]), [0, 0, 0]);
    const line = (l, c, base) => {
      const r = c[0] ? c[1] / c[0] : 0, usual = base[1] / base[0], se = Math.sqrt(usual * (1 - usual) / (c[0] || 1)), far = c[0] && Math.abs(r - usual) > 2.6 * se;
      return `<tr><td>${l}</td><td>${c[0] ? pct(r, 1) : "—"}</td><td>${c[0] ? pct(c[2] / c[0]) : "—"}</td><td>${far ? (r > usual ? '<b class="hit">高い</b>' : '<b class="miss">低い</b>') : "並"}</td></tr>`;
    };
    const tab = (h, rows) => `<h3>${h}</h3><table class="band"><thead><tr><th></th><th>勝率</th><th>3着内</th><th>全体と比べて</th></tr></thead><tbody>${rows}</tbody></table>`;
    const own = t => sum(t, 0, t.length); // frames and styles are compared with this course's average horse
    return `<div class="card"><h2>${esc(title)}　${g.n}レース</h2>
      ${tab("人気", POPS.map(([l, a, b]) => line(l, sum(g.pop, a, b), sum(all.pop, a, b))).join(""))}
      ${detail ? tab("枠", g.gate.map((c, i) => line(`${i + 1}枠`, c, own(g.gate))).join("")) + tab("脚質", STYLES.map((s, i) => line(s, g.style[i], own(g.style))).join("")) : ""}
      <p class="hint">「高い・低い」は、偶然では起こりにくい差があるときだけ出ます。${detail ? "枠と脚質は、このコースの平均と比べています。" : ""}</p></div>`;
  }

  // the app's own record over every JRA race, made by tools/collect.mjs on GitHub Actions
  async function loadReport() {
    const get = f => fetch(`data/${f}.json`, { cache: "no-cache" }).then(r => (r.ok ? r.json() : null)).catch(() => null);
    const [s, r, t] = await Promise.all([get("settings"), get("report"), get("trends")]);
    tuned = s || {}; report = r; trends = t;
    renderResult(); renderReport(); renderTrend();
  }
  const NAMES = { tan: "単勝 ◎", fuku: "複勝 ◎", umaren: "馬連 6点", wide: "ワイド 6点", sanpuku: "三連複 6点", santan: "三連単 6点", fav: "（参考）1番人気の単勝" };
  let span = 0;
  function renderReport() {
    if (!report) { $("#report").innerHTML = '<div class="card"><h2>アプリの成績</h2><p class="hint">開催日の夜に、全レースの的中率と回収率を自動で計算してここに出します。</p></div>'; return; }
    const all = [...(report.now ? [report.now] : []), report.total, ...report.weeks, ...report.months], g = all[span] || all[0];
    const rows = Object.entries(NAMES).map(([k, l]) => { const b = g.bets[k]; return `<tr><td>${l}</td><td>${pct(b.hit / b.races)}</td><td>${pct(b.ret / b.stake)}</td></tr>`; }).join("");
    const next = tuned.nextCheck ? Math.max(0, tuned.nextCheck - report.total.races) : 0;
    $("#report").innerHTML = `<div class="card"><h2>アプリの成績（JRA全レース）</h2>
      <select id="selSpan" aria-label="期間">${all.map((x, i) => `<option value="${i}"${x === g ? " selected" : ""}>${esc(x.label)}（${x.races}レース）</option>`).join("")}</select>
      <table class="band" style="margin-top:8px"><thead><tr><th>買い方</th><th>的中率</th><th>回収率</th></tr></thead><tbody>${rows}</tbody></table>
      <p class="hint">すべてのレースを同じ買い方で買った場合の、実際の払戻での計算です。調教とパドックの評価は入っていません。騎手の勝率には当日の結果がわずかに含まれます。${g.races < 300 ? "レースが少ないうちは、回収率は偶然で大きく動きます。" : ""}</p>
      <h3>複勝の狙い目（試験中）</h3>
      ${g.value?.[0].picks ? `<table class="band"><thead><tr><th>選び方</th><th>買った馬</th><th>的中率</th><th>回収率</th></tr></thead><tbody>${g.value.map((v, i) => `<tr><td>${["割安な馬すべて", "特に割安な馬だけ"][i]}</td><td>${v.picks}頭</td><td>${v.picks ? pct(v.hits / v.picks) : "—"}</td><td>${v.picks ? pct(v.ret / v.picks / 100) : "—"}</td></tr>`).join("")}</tbody></table>
      <p class="hint">発走の数分前のオッズで選び、実際の払戻で計算しています（記録できた${g.value[0].seen}レース）。${g.value[0].picks < 1000 ? "1,000頭くらいたまるまでは、回収率は偶然で大きく動きます。" : ""}</p>`
        : '<p class="hint">次の開催日から、発走の数分前のオッズで自動で選び、的中率と回収率をここに出します。</p>'}
      <h3>精度の見直し</h3><p class="hint">${esc(tuned.note || "")}${next ? ` 次の見直しまで、あと${next}レース。` : ""}</p>
      <p class="hint">更新 ${esc(report.updated)}</p></div>`;
  }

  function renderHistory() {
    renderReport();
    const hist = load(K.hist, []), done = hist.filter(h => h.result);
    const tan = done.filter(h => h.top === h.result[0]), fuku = done.filter(h => h.result.slice(0, h.paid).includes(h.top)), hit = done.filter(h => isHit(h, h.result));
    const priced = done.filter(h => h.topOdds), back = priced.reduce((s, h) => s + (h.top === h.result[0] ? h.topOdds : 0), 0);
    const stat = (l, a) => `<div class="stat"><div class="lab">${l}</div><div class="val">${done.length ? pct(a.length / done.length) : "—"}</div><div class="sub">${a.length} / ${done.length}レース</div></div>`;
    $("#stats").innerHTML = `<div class="card"><h2>自分が保存した予想の成績</h2><div class="summary">${stat("◎が1着", tan)}${stat("◎が複勝圏", fuku)}${stat("買い目が的中", hit)}
      <div class="stat"><div class="lab">◎の単勝 回収率</div><div class="val">${priced.length ? pct(back / priced.length) : "—"}</div><div class="sub">保存時のオッズで計算</div></div></div></div>`;
    $("#historyList").innerHTML = hist.map(h => `<div class="card hist-item"><div class="hist-top"><strong>${esc(h.label)}</strong><span class="when">${esc(h.date)}</span></div>
      <div>◎${h.top} ${esc(h.topName)} ${h.result ? (isHit(h, h.result) ? '<span class="hit">的中</span>' : '<span class="miss">不的中</span>') : ""}</div>
      <div class="hist-buys">${BETS[h.bet]}（${h.buys.length}点）：${esc(h.buys.join(", "))}</div>
      <div class="hist-res"><input type="text" placeholder="結果 例 5-12-3" value="${h.result ? h.result.join("-") : ""}" aria-label="結果"><button class="ghost" data-res="${h.id}">記録</button><button class="del" data-del="${h.id}">削除</button></div></div>`).join("") || '<div class="empty">まだ保存した予想はありません</div>';
  }
  function saveCurrent(btn) {
    const t = last.rows[0], hist = load(K.hist, []);
    hist.unshift({ id: Date.now().toString(36), date: race.date, label: `${race.venue} ${race.raceNo}R`, top: t.no, topName: t.name, topOdds: t.odds, paid: last.paid,
      bet: pref.bet, buys: last.bets[pref.bet].slice(0, pref.points).map(x => x.c), result: null });
    save(K.hist, hist.slice(0, 300));
    btn.textContent = "保存しました（履歴タブで結果を入力）"; btn.disabled = true;
  }

  function sample() {
    const T = `1,ミホンアルファ,見本 一郎,56,14,B,+2,4.8,2/16芝1600良 4/14芝1800良 1/12芝1600稍
2,ミホンブラボー,見本 二郎,56,8,A,-4,9.5,5/16芝1600良 3/15芝1400重 2/13芝1600重
3,ミホンチャーリー,見本 三郎,54,5,C,0,28,9/16芝2000良 8/14ダ1800良 6/12芝1800良
4,ミホンデルタ,見本 四郎,57,21,A,+4,2.3,1/16芝1600良 1/14芝1600良 3/18芝1800良
5,ミホンエコー,見本 五郎,56,6,B,+14,17,3/12芝1200良 7/16芝1600稍 5/15芝1400良
6,ミホンフォックス,見本 六郎,54,10,B,-2,7.2,2/14芝1600稍 6/16芝1600良 2/12芝1800重
7,ミホンゴルフ,見本 七郎,56,4,D,-12,52,14/16芝1600良 10/13芝1800良 11/15芝1600良
8,ミホンホテル,見本 八郎,56,9,C,+6,13,4/16芝1800良 5/14芝1600良 8/16芝2000良`;
    race = { ...fresh(), dist: 1600, post: "15:40", horses: M.parseTable(T) };
    $("#loadMsg").textContent = "架空の見本を入れました。「予想」タブを見てください。";
  }

  async function loadWorkerCode() {
    if ($("#workerCode").value) return;
    try {
      const res = await fetch("worker/keiba-worker.js", { cache: "no-cache" });
      if (!res.ok) throw new Error(res.status);
      $("#workerCode").value = await res.text();
    } catch { $("#copyMsg").textContent = "プログラムを読み込めませんでした。電波を確認して、もう一度押してください。"; }
  }

  // ---------------- events ----------------
  function switchTab(name) {
    $$(".tab").forEach(t => t.classList.toggle("is-on", t.dataset.tab === name));
    $$(".pane").forEach(p => p.classList.toggle("is-on", p.id === "tab-" + name));
    if (name === "history") renderHistory();
    if (name === "paddock") renderPaddock();
    if (name === "trend") renderTrend();
    if (name === "help") loadWorkerCode();
    window.scrollTo(0, 0);
  }
  const all = () => { renderRace(); renderPaddock(); changed(); };
  // another race: keep nothing of the old horses, so one race's data can never be shown under another's name
  function otherRace() { picked = {}; Object.assign(race, { id: null, title: raceList.find(r => r.venue === race.venue && r.no === race.raceNo)?.name || "", goingSet: "", official: false, dist: "", horses: fresh().horses }); all(); }

  document.addEventListener("change", e => {
    const t = e.target;
    if (t.id === "selNamed" || t.id === "selCourse" || t.id === "selClass") { picked[{ selNamed: "named", selCourse: "course", selClass: "cls" }[t.id]] = t.value; renderTrend(); }
    else if (t.id === "selSpan") { span = +t.value; renderReport(); }
    else if (t.id === "date" && t.value) { race.date = t.value; otherRace(); loadList(); }
    else if (t.id === "selVenue") { race.venue = t.value; otherRace(); loadWeather(); }
    else if (t.id === "selRace") { race.raceNo = +t.value; race.post = raceList.find(r => r.venue === race.venue && r.no === race.raceNo)?.post || ""; otherRace(); loadWeather(); }
    else if (t.dataset.r) { race[t.dataset.r] = t.value; if (t.dataset.r === "goingSet") race.official = false; changed(); if (t.dataset.r === "post" || t.dataset.r === "surface") loadWeather(); }
    else if (t.dataset.k) { race.horses[+t.dataset.i][t.dataset.k] = t.type === "checkbox" ? t.checked : t.value.trim(); if (t.dataset.k === "training") race.horses[+t.dataset.i].trainingSet = true; renderRace(); changed(); }
    else if (t.id === "videoUrl" && t.value) {
      const id = M.youtubeId(t.value);
      if (id) showVideo(`https://www.youtube-nocookie.com/embed/${id}?playsinline=1`); else $("#videoMsg").textContent = "YouTubeの動画のアドレスを入れてください。";
    }
  });
  document.addEventListener("input", e => {
    const k = e.target.dataset.s;
    if (!k) return;
    pref.user[k] = +e.target.value; $("b", e.target.parentElement).textContent = pref.user[k] + "倍";
    save(K.pref, pref); renderResult();
  });
  document.addEventListener("click", async e => {
    const t = e.target.closest("button"); if (!t) return;
    const d = t.dataset;
    if (d.tab) switchTab(d.tab);
    else if (d.p) {
      const h = race.horses[+d.p], v = h.paddock?.[d.key] || 0;
      h.paddock = { ...h.paddock, [d.key]: v === 0 ? 1 : v === 1 ? -1 : 0 };
      const nv = h.paddock[d.key];
      t.className = "v" + nv; t.textContent = `${M.PADDOCK.find(x => x[0] === d.key)[1]} ${STATE[nv]}`;
      changed();
    }
    else if (d.bet) { pref.bet = d.bet; save(K.pref, pref); renderResult(); }
    else if (d.points) { pref.points = +d.points; save(K.pref, pref); renderResult(); }
    else if (t.id === "btnLoad") loadRace();
    else if (t.id === "btnLive") showVideo(`https://www.youtube.com/embed/live_stream?channel=${CHANNEL}&playsinline=1`);
    else if (t.id === "btnSample" || t.id === "btnClear") {
      if (race.horses.some(h => h.name) && !confirm("今の入力を消して入れ替えますか？")) return;
      if (t.id === "btnSample") sample(); else { race = fresh(); $("#loadMsg").textContent = ""; }
      all(); loadWeather();
    }
    else if (t.id === "btnAdd") { race.horses.push(blank(Math.max(0, ...race.horses.map(h => h.no)) + 1)); all(); }
    else if (t.id === "btnPaste") {
      const hs = M.parseTable($("#paste").value);
      $("#pasteMsg").textContent = hs.length ? `${hs.length}頭を入れました。` : "読み取れる行がありませんでした。";
      if (hs.length) { race.horses = hs; race.id = null; all(); }
    }
    else if (t.id === "btnSave") saveCurrent(t);
    else if (t.id === "btnCopy") {
      // iPhone allows copying only right after the tap, so the text must already be here
      const box = $("#workerCode"), msg = $("#copyMsg");
      if (!box.value) { msg.textContent = "読み込み中です。少し待ってもう一度押してください。"; loadWorkerCode(); return; }
      let done = false;
      try { await navigator.clipboard.writeText(box.value); done = true; } catch {
        box.focus(); box.setSelectionRange(0, box.value.length);
        try { done = document.execCommand("copy"); } catch { /* the box can still be copied by hand */ }
      }
      msg.textContent = done ? "コピーしました。" : "コピーできませんでした。下の枠を長押しして、「すべてを選択」→「コピー」を押してください。";
    }
    else if (t.id === "btnServer") {
      let u = $("#serverUrl").value.trim().replace(/\/+$/, "");
      if (u && !/^https?:\/\//.test(u)) u = "https://" + u;
      if (!u) { server = ""; save(K.server, ""); $("#serverMsg").textContent = "アドレスを消しました。"; return; }
      $("#serverMsg").textContent = "テスト中…";
      const before = server; server = u;
      try { await call({}); save(K.server, u); $("#serverMsg").textContent = "成功！「レース」タブで取り込めます。"; loadList(); }
      catch (x) { server = before; $("#serverMsg").textContent = errText(x); }
    }
    else if (d.res || d.del) {
      const hist = load(K.hist, []), i = hist.findIndex(h => h.id === (d.res || d.del));
      if (d.res) {
        const r = (t.parentElement.querySelector("input").value.normalize("NFKC").match(/\d+/g) || []).map(Number).slice(0, 3);
        if (r.length < 3 || new Set(r).size < 3 || r.some(n => n < 1 || n > 18)) { alert("結果は「5-12-3」のように1〜3着の馬番を入れてください"); return; }
        hist[i].result = r;
      } else { if (!confirm("この予想を削除しますか？")) return; hist.splice(i, 1); }
      save(K.hist, hist); renderHistory();
    }
  });

  $("#serverUrl").value = server;
  renderRace(); renderPaddock(); renderSliders(); renderResult(); loadList(); loadReport();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();
