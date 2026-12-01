// 逃がし率ナビ: boat-race (kyotei) predictor that weights the lane-2 racer's "nigashi" rate
// (how often the lane-1 boat wins when this racer starts from lane 2).
(() => {
  "use strict";

  const M = window.KyoteiModel;
  const { AVG, BASE_WIN } = M;

  const COMMON = [
    ["wr", "全国勝率", "6.50"],
    ["st", "平均ST", "0.15"],
    ["motor", "モーター2連率%", "35"],
  ];
  const EXTRA = {
    1: [["nige", "1コース1着率%", "55", true]],
    2: [["nigashi", "逃がし率%", "55", true], ["local", "当地逃がし率%", "55", true], ["sashi", "2コース差し率%", "9"], ["makuri", "2コースまくり率%", "4"]],
  };
  for (let c = 3; c <= 6; c++) EXTRA[c] = [["cwin", `${c}コース1着率%`, String(BASE_WIN[c])]];

  const SAMPLE = {
    venue: "住之江", raceNo: 12,
    boats: [
      { name: "山田 一郎", wr: 7.42, st: 0.14, motor: 41, nige: 68 },
      { name: "佐藤 二郎", wr: 6.10, st: 0.16, motor: 33, nigashi: 71, sashi: 7, makuri: 3 },
      { name: "鈴木 三郎", wr: 6.35, st: 0.15, motor: 38, cwin: 13 },
      { name: "高橋 四郎", wr: 5.80, st: 0.14, motor: 30, cwin: 11 },
      { name: "田中 五郎", wr: 5.20, st: 0.17, motor: 29, cwin: 5 },
      { name: "伊藤 六郎", wr: 4.60, st: 0.18, motor: 26, cwin: 2 },
    ],
  };

  const VENUES = ["桐生", "戸田", "江戸川", "平和島", "多摩川", "浜名湖", "蒲郡", "常滑", "津", "三国", "びわこ", "住之江",
    "尼崎", "鳴門", "丸亀", "児島", "宮島", "徳山", "下関", "若松", "芦屋", "福岡", "唐津", "大村"];
  const venueCode = name => {
    const n = String(name || "").replace(/[\s\u3000]|ボートレース/g, "");
    const i = VENUES.indexOf(n);
    return i < 0 ? "" : String(i + 1).padStart(2, "0");
  };
  const FORM_INPUTS = "#boats input, #tenjiCard input";

  const STORE_DRAFT = "kyotei-draft-v1";
  const STORE_HIST = "kyotei-history-v1";
  const STORE_PREF = "kyotei-pref-v2"; // v2: defaults re-tuned by the backtest
  const STORE_ODDS = "kyotei-odds-v1";

  const $ = (s, el = document) => el.querySelector(s);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } };
  const pct = (p, d = 1) => (p * 100).toFixed(d) + "%";
  const numBox = n => `<span class="num sm n${n}">${n}</span>`;
  const comboHtml = arr => `<span class="combo">${arr.map(numBox).join('<span class="dash">-</span>')}</span>`;

  let pref = Object.assign({ weight: M.DEFAULTS.weight, points: M.DEFAULTS.points, mode: "normal", evTh: 1.2 }, load(STORE_PREF, {}));

  // ---------------- 3連単 odds (imported from the official odds page by the bookmarklet) ----------------
  // The official page lists the 120 odds row by row: column = 1着 (1..6), row r = r-th (2着, 3着) pair in ascending order.
  const ODDS_ORDER = (() => {
    const pairs = {};
    for (let f = 1; f <= 6; f++) {
      pairs[f] = [];
      for (let s = 1; s <= 6; s++) for (let t = 1; t <= 6; t++) if (s !== f && t !== f && t !== s) pairs[f].push(`${f}-${s}-${t}`);
    }
    const order = [];
    for (let r = 0; r < 20; r++) for (let f = 1; f <= 6; f++) order.push(pairs[f][r]);
    return order;
  })();
  let odds = load(STORE_ODDS, null); // { jcd, rno, hd, at, v: { "1-2-3": 7.4, ... } }

  function parseOddsHash(hash) {
    const m = String(hash).match(/^#odds=(\d{2}),(\d{1,2}),(\d{8}),([\d._]+)(?:,(\d+))?$/);
    if (!m) return null;
    const vals = m[4].split("_").map(Number);
    if (vals.length !== 120) return null;
    const v = {};
    ODDS_ORDER.forEach((c, i) => { v[c] = vals[i] || 0; });
    return { jcd: m[1], rno: +m[2], hd: m[3], at: +m[5] || Date.now(), v };
  }
  // odds that belong to the race currently in the form
  function currentOdds(race) {
    if (!odds) return null;
    return venueCode(race.venue) === odds.jcd && race.raceNo === odds.rno ? odds : null;
  }
  const hhmm = t => { const d = new Date(t); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };

  // ---------------- input form ----------------
  function buildBoats() {
    const wrap = $("#boats");
    wrap.innerHTML = [1, 2, 3, 4, 5, 6].map(c => {
      const fields = [...(EXTRA[c] || []), ...COMMON].map(([k, lab, ph, key]) => `
        <label class="${key ? "key" : ""}">${lab}
          <input type="number" inputmode="decimal" step="any" data-c="${c}" data-k="${k}" placeholder="${ph}">
        </label>`).join("");
      return `<div class="card boat${c === 2 ? " focus" : ""}">
        <div class="boat-head"><span class="num n${c}">${c}</span>
          <input type="text" data-c="${c}" data-k="name" list="racerList" autocomplete="off" placeholder="選手名か登録番号で検索"></div>
        <div class="boat-note" data-note="${c}"></div>
        <div class="fields">${fields}</div></div>`;
    }).join("");
  }

  function readForm() {
    const boats = [1, 2, 3, 4, 5, 6].map(() => ({}));
    document.querySelectorAll(FORM_INPUTS).forEach(inp => {
      const b = boats[+inp.dataset.c - 1], k = inp.dataset.k;
      if (k === "name") { b.name = inp.value.trim(); if (inp.dataset.toban) b.toban = inp.dataset.toban; return; }
      const v = parseFloat(inp.value);
      if (Number.isFinite(v)) b[k] = v;
    });
    document.querySelectorAll("[data-note]").forEach(el => { boats[+el.dataset.note - 1].note = el.textContent; });
    return { venue: $("#venue").value.trim(), raceNo: parseInt($("#raceNo").value, 10) || null, boats };
  }

  function fillForm(d) {
    $("#venue").value = d?.venue ?? "";
    $("#raceNo").value = d?.raceNo ?? "";
    document.querySelectorAll(FORM_INPUTS).forEach(inp => {
      const b = d?.boats?.[+inp.dataset.c - 1];
      inp.value = b?.[inp.dataset.k] ?? "";
      if (inp.dataset.k === "name") inp.dataset.toban = b?.toban ?? "";
    });
    updateBeforeLink();
    document.querySelectorAll("[data-note]").forEach(el => {
      el.textContent = d?.boats?.[+el.dataset.note - 1]?.note ?? "";
    });
  }

  // ---------------- official data (built by tools/build_data.py) ----------------
  const DB = { racers: null, local: null, venues: null, bt: null, meta: null, programs: {}, nameIndex: new Map() };
  const normName = s => String(s || "").replace(/[\s　]/g, "");

  // Values a racer brings to a given lane (枠なり: lane = course).
  function racerFields(toban, lane, vc = venueCode($("#venue").value)) {
    const row = DB.racers?.[toban];
    if (!row) return null;
    const f = M.racerFields(row, lane, vc ? DB.local?.[toban]?.[vc] : null, vc ? VENUES[+vc - 1] : "");
    f.toban = toban;
    return f;
  }

  function setBoat(lane, f, keep = {}) {
    const keys = ["name", "wr", "st", "motor", "nige", "nigashi", "local", "sashi", "makuri", "cwin"];
    $(`#boats input[data-c="${lane}"][data-k="name"]`).dataset.toban = f.toban || "";
    keys.forEach(k => {
      const inp = $(`#boats input[data-c="${lane}"][data-k="${k}"]`);
      if (!inp) return;
      const v = k in keep ? keep[k] : f[k];
      if (k === "motor" && !(k in keep)) return; // motor comes from the program only
      inp.value = v ?? "";
    });
    $(`[data-note="${lane}"]`).textContent = f.note || "";
  }

  function lookupName(value) {
    const v = String(value).trim();
    const m = v.match(/(\d{4})/);
    if (m && DB.racers?.[m[1]]) return m[1];
    const hits = DB.nameIndex.get(normName(v));
    return hits && hits.length === 1 ? hits[0] : null;
  }

  async function loadData() {
    const status = $("#dataStatus");
    try {
      const res = await fetch("data/racers.json", { cache: "no-cache" });
      if (!res.ok) throw new Error(res.status);
      const j = await res.json();
      DB.racers = j.racers;
      DB.meta = j;
      fetch("data/local.json", { cache: "no-cache" }).then(r => r.ok ? r.json() : null)
        .then(l => { DB.local = l?.racers || null; refreshLocal(); }).catch(() => {});
      Promise.all(["venues", "backtest"].map(n => fetch(`data/${n}.json`, { cache: "no-cache" }).then(r => (r.ok ? r.json() : null)).catch(() => null)))
        .then(([v, bt]) => { DB.venues = v?.venues || null; DB.bt = bt; render(); });
      const opts = [];
      for (const [toban, row] of Object.entries(j.racers)) {
        const key = normName(row[0]);
        if (!DB.nameIndex.has(key)) DB.nameIndex.set(key, []);
        DB.nameIndex.get(key).push(toban);
        opts.push(`<option value="${esc(row[0])}（${toban}）"></option>`);
      }
      $("#racerList").innerHTML = opts.join("");
      status.textContent = `選手データ ${Object.keys(j.racers).length}人（成績 ${j.period}・${j.updated} 更新）`;
    } catch {
      status.textContent = "選手データを読み込めませんでした（手入力で使えます）";
      return;
    }
    try {
      const idx = await (await fetch("data/programs/index.json", { cache: "no-cache" })).json();
      const wd = "日月火水木金土";
      $("#selDate").innerHTML = `<option value="">日付</option>` + idx.dates.map(d => {
        const t = new Date(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8));
        return `<option value="${d}">${t.getMonth() + 1}/${t.getDate()}(${wd[t.getDay()]})</option>`;
      }).join("");
      if (idx.dates.length) { $("#selDate").value = idx.dates.find(d => d <= todayStr()) || idx.dates[0]; await onDate(); }
    } catch {
      status.textContent += "／出走表データなし";
    }
  }

  const todayStr = () => { const t = new Date(); return `${t.getFullYear()}${String(t.getMonth() + 1).padStart(2, "0")}${String(t.getDate()).padStart(2, "0")}`; };

  async function onDate() {
    const d = $("#selDate").value;
    const sv = $("#selVenue"), sr = $("#selRace");
    sv.innerHTML = `<option value="">レース場</option>`; sr.innerHTML = `<option value="">R</option>`;
    sv.disabled = sr.disabled = true;
    if (!d) return;
    if (!DB.programs[d]) DB.programs[d] = await (await fetch(`data/programs/${d}.json`, { cache: "no-cache" })).json();
    sv.innerHTML += DB.programs[d].venues.map(v => `<option value="${v.code}">${esc(v.name)}</option>`).join("");
    sv.disabled = false;
  }

  function onVenue() {
    const v = currentVenue(), sr = $("#selRace");
    sr.innerHTML = `<option value="">R</option>` + (v ? v.races.map(r => `<option value="${r.no}">${r.no}R ${r.deadline}</option>`).join("") : "");
    sr.disabled = !v;
  }

  const currentVenue = () => DB.programs[$("#selDate").value]?.venues.find(v => v.code === $("#selVenue").value);

  function onRace() {
    const v = currentVenue();
    const race = v?.races.find(r => r.no === +$("#selRace").value);
    if (!race) return;
    $("#venue").value = v.name;
    $("#raceNo").value = race.no;
    race.boats.forEach(b => {
      const f = racerFields(b.toban, b.boat, v.code) || { name: b.name, note: "選手データなし" };
      setBoat(b.boat, f, { wr: b.wr, motor: b.motor2, name: f.name || b.name });
    });
    document.querySelectorAll('#tenjiCard input').forEach(i => { i.value = ""; });
    updateBeforeLink();
    render();
    renderOddsCard();
    $("#tenjiCard").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // Re-derive lane 2's 当地 figure when the venue changes.
  function refreshLocal() {
    const inp = $('#boats input[data-c="2"][data-k="name"]');
    const toban = inp?.dataset.toban;
    if (!toban || !DB.racers) return;
    const f = racerFields(toban, 2);
    if (!f) return;
    $('#boats input[data-c="2"][data-k="local"]').value = f.local ?? "";
    $('[data-note="2"]').textContent = f.note;
  }

  function updateBeforeLink() {
    const a = $("#beforeLink");
    if (!a) return;
    const vc = venueCode($("#venue").value), rno = parseInt($("#raceNo").value, 10);
    const hd = $("#selDate")?.value || todayStr();
    a.hidden = !(vc && rno >= 1 && rno <= 12);
    if (!a.hidden) a.href = `https://www.boatrace.jp/owpc/pc/race/beforeinfo?rno=${rno}&jcd=${vc}&hd=${hd}`;
  }

  // ---------------- model (model.js) ----------------
  const { val, mean, predict } = M;

  // ---------------- 荒れ度 card (backtest results for this kind of race) ----------------
  function arekdoCard(r, n, ana) {
    const bt = DB.bt;
    const b = bt?.bands.find(x => x.key === r.verdict.key);
    const bandInfo = {
      teppan: "1号艇がかなり有力。点数を絞るほど成績が安定しやすいタイプ。",
      honmei: "1号艇が本命だが、2着以下は割れやすい。",
      haran: "1号艇が負ける可能性も半分以上。2〜3連単の相手選びが大事。",
      are: "1号艇は苦しい。穴目も選択肢だが、回収率が良くなるとは限らない。",
    }[r.verdict.key];
    if (!b) return `<div class="card"><h2>荒れ度：${r.verdict.s}</h2><p class="hint">${bandInfo}</p></div>`;
    const cell = (b[ana ? "ana" : "normal"] || {})[n];
    const best = Object.entries(b.normal).sort((x, y) => y[1].roi - x[1].roi)[0];
    const rows = [1, 3, 6, 10].map(k => `<tr><td>${k}点</td><td>${pct(b.normal[k].roi, 0)}</td><td>${pct(b.ana[k].roi, 0)}</td><td>${pct(b.normal[k].hit, 0)}</td></tr>`).join("");
    return `<div class="card">
      <h2>荒れ度：<span class="tag ${r.verdict.t}" style="margin:0">${r.verdict.s}</span></h2>
      <p class="hint" style="margin-top:0">${bandInfo}</p>
      <div class="summary">
        <div class="stat"><div class="lab">過去3か月のこのタイプ</div><div class="val">${b.races.toLocaleString()}R</div>
          <div class="sub">1号艇1着 実際 ${pct(b.actual1, 0)}</div></div>
        <div class="stat"><div class="lab">今の買い方（${ana ? "穴目" : "通常"}${n}点）</div><div class="val">${cell ? pct(cell.roi, 0) : "—"}</div>
          <div class="sub">回収率（的中率 ${cell ? pct(cell.hit, 0) : "—"}）</div></div>
      </div>
      <table class="band" style="margin-top:8px"><thead><tr><th>点数</th><th>通常 回収率</th><th>穴目 回収率</th><th>通常 的中率</th></tr></thead><tbody>${rows}</tbody></table>
      <p class="hint">${bt.period}・${bt.races.toLocaleString()}レースの検証（重視度${bt.weight}%・展示タイムあり）。このタイプで回収率が一番高かったのは通常${best[0]}点（${pct(best[1].roi, 0)}）。どの買い方も100%は超えていないので、オッズが「必要オッズ」を上回る買い目に絞るのがおすすめです。</p>
    </div>`;
  }

  // ---------------- render prediction ----------------
  let last = null;

  function render() {
    const race = readForm();
    save(STORE_DRAFT, race);
    const vc = venueCode(race.venue);
    const venueIn = vc && DB.venues?.[vc] ? DB.venues[vc][2] : null;
    const r = predict(race, pref.weight, { venueIn });
    last = { race, r };

    const nigashiNote = r.nigashi >= 65 ? "高い：イン信頼度UP" : r.nigashi < 50 ? "低い：イン不信" : "標準的";
    const bars = r.win.map((p, i) => `
      <div class="bar-row">${`<span class="num n${i + 1}">${i + 1}</span>`}
        <div class="bar"><span style="width:${(p * 100).toFixed(1)}%"></span></div>
        <span class="pct">${pct(p)}</span></div>`).join("");

    const n = pref.points;
    const ana = pref.mode === "ana";
    const od = currentOdds(race);
    const oddsOf = x => od?.v[x.c.join("-")] || 0;
    const ev = x => oddsOf(x) * x.p;
    const picks = pickList(r, od).slice(0, n);
    const cum = picks.reduce((s, x) => s + x.p, 0);
    const evCell = x => {
      if (!od) return "";
      const e = ev(x);
      return `<td>${oddsOf(x) ? oddsOf(x).toFixed(1) : "—"}</td><td class="${e >= pref.evTh ? "ev-good" : e < 0.8 ? "ev-bad" : ""}">${e ? e.toFixed(2) : "—"}</td>`;
    };
    const rows = picks.map(x => `<tr><td>${comboHtml(x.c)}</td><td>${pct(x.p)}</td><td>${(1 / x.p).toFixed(1)}倍</td>${evCell(x)}</tr>`).join("");
    const modeBtns = [["normal", "通常"], ["ana", "穴目（1号艇頭なし）"], ["value", "期待値"]]
      .map(([k, l]) => `<button class="chip${k === pref.mode ? " is-on" : ""}" data-mode="${k}">${l}</button>`).join("");
    const evBtns = pref.mode === "value"
      ? `<div class="points"><span class="hint" style="margin:0;align-self:center">期待値</span>${[1.0, 1.2, 1.5].map(k => `<button class="chip${k === pref.evTh ? " is-on" : ""}" data-evth="${k}">${k.toFixed(1)}以上</button>`).join("")}</div>`
      : "";
    const oddsHead = od ? "<th>オッズ</th><th>期待値</th>" : "";
    const oddsNote = od
      ? `オッズ：${od.hd.slice(4, 6)}/${od.hd.slice(6)} ${hhmm(od.at)} 時点（締切までに変わります）。期待値＝確率×オッズ、1.0を超えると理屈の上ではプラス。`
      : "公式のオッズを取り込むと、オッズと期待値が表示されます（展示タイムの下の「オッズ」から）。";
    const valueEmpty = pref.mode === "value" && !picks.length
      ? `<p class="hint">${od ? `期待値${pref.evTh.toFixed(1)}以上の買い目はありません（見送り候補）。` : "「期待値」はオッズを取り込むと使えます。"}</p>` : "";
    const pointBtns = [1, 2, 3, 4, 6, 8, 10, 15, 20].map(k => `<button class="chip${k === n ? " is-on" : ""}" data-points="${k}">${k}点</button>`).join("");
    const exaRows = r.exa.slice(0, 5).map(x => `<tr><td>${comboHtml(x.c)}</td><td>${pct(x.p)}</td><td>${(1 / x.p).toFixed(1)}倍</td></tr>`).join("");

    $("#result").innerHTML = `
      <div class="card">
        <h2>予想結果</h2>
        <div class="summary">
          <div class="stat"><div class="lab">1号艇の1着確率</div><div class="val">${pct(r.p1, 0)}</div>
            <div class="sub">イン逃げ率 ${r.nige.toFixed(0)}% / 逃がし率 ${r.nigashi.toFixed(0)}%</div></div>
          <div class="stat"><div class="lab">本命 3連単</div><div class="val" style="font-size:20px">${comboHtml(r.tri[0].c)}</div>
            <div class="sub">${pct(r.tri[0].p)}</div></div>
        </div>
        <span class="tag ${r.verdict.t}">荒れ度：${r.verdict.s}</span>
      </div>
      ${arekdoCard(r, n, ana)}

      <div class="card">
        <h2>2号艇の逃がし率チェック</h2>
        <div class="weight-head"><span>${esc(race.boats[1].name || "2号艇")}</span><strong>${r.nigashi.toFixed(0)}%</strong></div>
        <div class="gauge"><span class="fill" style="width:${clamp(r.nigashi, 0, 100)}%"></span><span class="avg" style="left:${AVG.nigashi}%"></span></div>
        <div class="gauge-scale"><span>0%</span><span>全国平均 ${AVG.nigashi}%</span><span>100%</span></div>
        <div class="nig-split"><span>全国 <b>${r.nigNat.toFixed(0)}%</b></span><span>当地 <b>${r.local == null ? "—" : r.local.toFixed(0) + "%"}</b></span>${r.local == null ? "" : "<span>→ 半々で使用</span>"}</div>
        <p class="hint">${nigashiNote}（重視度 ${pref.weight}% で計算${r.tenjiUsed ? "・展示タイム反映" : ""}）</p>
      </div>

      <div class="card">
        <h2>1着確率</h2>
        <div class="bars">${bars}</div>
        ${r.notes.length ? `<h3>展開メモ</h3><ul class="comment">${r.notes.map(x => `<li class="${x.t}">${esc(x.s)}</li>`).join("")}</ul>` : ""}
      </div>

      <div class="card">
        <h2>おすすめ買い目（3連単）</h2>
        <div class="points">${modeBtns}</div>
        ${evBtns}
        <div class="points">${pointBtns}</div>
        ${valueEmpty}
        ${picks.length ? `<table class="picks"><thead><tr><th>買い目</th><th>確率</th><th>必要オッズ</th>${oddsHead}</tr></thead>
          <tbody>${rows}<tr class="total-row"><td>${picks.length}点 合計</td><td>${pct(cum)}</td><td>${(picks.length / cum).toFixed(1)}倍</td>${od ? "<td></td><td></td>" : ""}</tr></tbody></table>` : ""}
        <p class="hint">必要オッズ：これより高いオッズなら期待値プラスの目安。${pref.mode === "value" ? `「期待値」は期待値${pref.evTh.toFixed(1)}以上（確率0.5%以上）の買い目を確率の高い順に最大${n}点。` : ""}</p>
        <p class="hint">${oddsNote}</p>
      </div>

      <div class="card">
        <h2>2連単 上位</h2>
        <table class="picks"><thead><tr><th>買い目</th><th>確率</th><th>必要オッズ</th></tr></thead><tbody>${exaRows}</tbody></table>
      </div>

      <button id="btnSave" class="primary">この予想を履歴に保存</button>`;
  }

  // the buy list for the current mode
  function pickList(r, od) {
    if (pref.mode === "ana") return r.ana;
    if (pref.mode === "value") {
      if (!od) return [];
      return r.tri.filter(x => x.p >= 0.005 && (od.v[x.c.join("-")] || 0) * x.p >= pref.evTh);
    }
    return r.tri;
  }

  // odds card under the exhibition times: link to the official page + import status
  function renderOddsCard() {
    const race = readForm();
    const vc = venueCode(race.venue), rno = race.raceNo;
    const hd = $("#selDate")?.value || todayStr();
    const a = $("#oddsLink");
    a.hidden = !(vc && rno >= 1 && rno <= 12);
    if (!a.hidden) a.href = `https://www.boatrace.jp/owpc/pc/race/odds3t?rno=${rno}&jcd=${vc}&hd=${hd}`;
    const od = currentOdds(race);
    $("#oddsStatus").innerHTML = od
      ? `<span class="hit">取り込み済み</span> ${VENUES[+od.jcd - 1]} ${od.rno}R・${hhmm(od.at)} 時点 <button class="chip" id="btnOddsClear" type="button">消す</button>`
      : odds ? `取り込んだオッズ（${VENUES[+odds.jcd - 1]} ${odds.rno}R）はこのレースのものではありません` : "まだ取り込んでいません";
  }

  // ---------------- history ----------------
  const parseResult = s => {
    const m = String(s).replace(/[０-９]/g, d => String.fromCharCode(d.charCodeAt(0) - 0xfee0)).match(/[1-6]/g);
    return m && m.length >= 3 ? m.slice(0, 3).map(Number) : null;
  };
  const band = n => (n >= 65 ? "高（65%〜）" : n >= 50 ? "中（50〜65%）" : "低（〜50%）");

  function renderHistory() {
    const hist = load(STORE_HIST, []);
    const done = hist.filter(h => h.result);
    const hits = done.filter(h => h.buys.includes(h.result.join("-")));
    const escaped = done.filter(h => h.result[0] === 1);
    const avgPredP1 = done.length ? mean(done.map(h => h.p1)) : 0;
    // 回収率: only races saved with odds (payout estimated from the imported odds)
    const withOdds = done.filter(h => h.odds);
    const cost = withOdds.reduce((s, h) => s + h.buys.length * 100, 0);
    const ret = withOdds.reduce((s, h) => s + (h.odds[h.result.join("-")] || 0) * 100, 0);
    const byMode = ["normal", "ana", "value"].map(m => {
      const g = withOdds.filter(h => (h.mode || "normal") === m);
      const c = g.reduce((s, h) => s + h.buys.length * 100, 0);
      const r = g.reduce((s, h) => s + (h.odds[h.result.join("-")] || 0) * 100, 0);
      return `<tr><td>${{ normal: "通常", ana: "穴目", value: "期待値" }[m]}</td><td>${g.length}</td><td>${c ? pct(r / c, 0) : "—"}</td></tr>`;
    }).join("");

    const bands = ["高（65%〜）", "中（50〜65%）", "低（〜50%）"].map(name => {
      const g = done.filter(h => band(h.nigashi) === name);
      const esc1 = g.filter(h => h.result[0] === 1).length;
      return `<tr><td>${name}</td><td>${g.length}</td><td>${g.length ? pct(esc1 / g.length, 0) : "—"}</td><td>${g.length ? pct(mean(g.map(h => h.p1)), 0) : "—"}</td></tr>`;
    }).join("");

    $("#stats").innerHTML = `
      <div class="card">
        <h2>成績</h2>
        <div class="summary">
          <div class="stat"><div class="lab">3連単 的中率</div><div class="val">${done.length ? pct(hits.length / done.length, 0) : "—"}</div>
            <div class="sub">${hits.length} / ${done.length} レース</div></div>
          <div class="stat"><div class="lab">1号艇が逃げた割合</div><div class="val">${done.length ? pct(escaped.length / done.length, 0) : "—"}</div>
            <div class="sub">予想の平均 ${done.length ? pct(avgPredP1, 0) : "—"}</div></div>
        </div>
        <h3>回収率（オッズを取り込んで保存したレース）</h3>
        <div class="summary">
          <div class="stat"><div class="lab">回収率</div><div class="val">${cost ? pct(ret / cost, 0) : "—"}</div>
            <div class="sub">${withOdds.length}レース・投資 ${cost.toLocaleString()}円</div></div>
        </div>
        <table class="band"><thead><tr><th>買い方</th><th>件数</th><th>回収率</th></tr></thead><tbody>${byMode}</tbody></table>
        <p class="hint">払戻は取り込んだ時点のオッズ×100円で計算しています（確定オッズとは少しずれます）。</p>
        <h3>2号艇の逃がし率別：1号艇が本当に逃げたか</h3>
        <table class="band"><thead><tr><th>逃がし率</th><th>件数</th><th>実際</th><th>予想</th></tr></thead><tbody>${bands}</tbody></table>
        <p class="hint">「実際」が「予想」より高ければ重視度を上げる、低ければ下げる目安になります。</p>
      </div>`;

    $("#historyList").innerHTML = hist.length ? hist.map(h => {
      const res = h.result ? h.result.join("-") : "";
      const status = h.result ? (h.buys.includes(res) ? `<span class="hit">的中</span>` : `<span class="miss">不的中</span>`) : "";
      return `<div class="card hist-item" data-id="${h.id}">
        <div class="hist-top"><strong>${esc(h.label)}</strong><span class="when">${esc(h.date)}</span></div>
        <div>1号艇 ${pct(h.p1, 0)}・逃がし率 ${h.nigashi.toFixed(0)}%・重視度 ${h.weight}% ${status}</div>
        <div class="hist-buys">買い目(${h.buys.length}点)：${esc(h.buys.join(", "))}</div>
        <div class="hist-res"><input type="text" inputmode="numeric" placeholder="結果 例 1-2-3" value="${esc(res)}" data-res="${h.id}">
          <button class="ghost" data-setres="${h.id}">記録</button><button class="del" data-del="${h.id}" aria-label="削除">削除</button></div>
      </div>`;
    }).join("") : `<div class="empty">まだ保存した予想はありません</div>`;
  }

  function saveCurrent() {
    if (!last) return;
    const { race, r } = last;
    const hist = load(STORE_HIST, []);
    const now = new Date();
    hist.unshift({
      id: now.getTime().toString(36),
      date: `${now.getMonth() + 1}/${now.getDate()} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`,
      label: [race.venue, race.raceNo ? race.raceNo + "R" : ""].filter(Boolean).join(" ") || "レース",
      p1: r.p1, nigashi: r.nigashi, weight: r.weight,
      buys: pickList(r, currentOdds(race)).slice(0, pref.points).map(x => x.c.join("-")),
      mode: pref.mode,
      result: null,
    });
    const od = currentOdds(race);
    if (od) hist[0].odds = Object.fromEntries(hist[0].buys.map(c => [c, od.v[c] || 0]));
    if (!hist[0].buys.length) { alert("買い目がないので保存できません"); hist.shift(); return; }
    save(STORE_HIST, hist.slice(0, 300));
    const btn = $("#btnSave");
    btn.textContent = "保存しました（履歴タブで結果を入力）";
    btn.disabled = true;
  }

  // ---------------- events ----------------
  function switchTab(name) {
    document.querySelectorAll(".tab").forEach(t => t.classList.toggle("is-on", t.dataset.tab === name));
    document.querySelectorAll(".pane").forEach(p => p.classList.toggle("is-on", p.id === "tab-" + name));
    if (name === "history") renderHistory();
    window.scrollTo(0, 0);
  }

  function init() {
    buildBoats();
    fillForm(load(STORE_DRAFT, null));
    $("#weight").value = pref.weight;
    $("#weightVal").textContent = pref.weight + "%";

    $("#selDate").addEventListener("change", () => onDate().catch(() => {}));
    $("#selVenue").addEventListener("change", onVenue);
    $("#selRace").addEventListener("change", onRace);

    $("#tab-predict").addEventListener("input", e => {
      if (e.target.dataset.k === "name" && DB.racers) {
        const toban = lookupName(e.target.value);
        if (toban) {
          const lane = +e.target.dataset.c;
          const motor = $(`#boats input[data-c="${lane}"][data-k="motor"]`).value;
          setBoat(lane, racerFields(toban, lane), { motor });
        }
      }
      if (e.target.id === "venue" || e.target.id === "raceNo") { refreshLocal(); updateBeforeLink(); }
      if (e.target.id === "weight") {
        pref.weight = +e.target.value;
        $("#weightVal").textContent = pref.weight + "%";
        save(STORE_PREF, pref);
      }
      if (e.target.closest("#boats, #tenjiCard, .race-meta, .weight-card")) render();
      if (e.target.closest(".race-meta")) renderOddsCard();
    });
    $("#tab-predict").addEventListener("click", e => {
      const pt = e.target.closest("[data-points]");
      if (pt) { pref.points = +pt.dataset.points; save(STORE_PREF, pref); render(); }
      const th = e.target.closest("[data-evth]");
      if (th) { pref.evTh = +th.dataset.evth; save(STORE_PREF, pref); render(); }
      if (e.target.id === "btnOddsClear") { odds = null; save(STORE_ODDS, null); renderOddsCard(); render(); }
      if (e.target.id === "btnCopyBm") copyBookmarklet();
      const md = e.target.closest("[data-mode]");
      if (md) { pref.mode = md.dataset.mode; save(STORE_PREF, pref); render(); }
      if (e.target.id === "btnWeightReset") {
        pref.weight = M.DEFAULTS.weight;
        $("#weight").value = pref.weight;
        $("#weightVal").textContent = pref.weight + "%";
        save(STORE_PREF, pref); render();
      }
      if (e.target.id === "btnSave") saveCurrent();
      if (e.target.id === "btnSample") { fillForm(SAMPLE); render(); }
      if (e.target.id === "btnClear") { fillForm(null); render(); }
    });
    document.querySelectorAll(".tab").forEach(t => t.addEventListener("click", () => switchTab(t.dataset.tab)));

    $("#historyList").addEventListener("click", e => {
      const hist = load(STORE_HIST, []);
      const setId = e.target.dataset.setres, delId = e.target.dataset.del;
      if (setId) {
        const h = hist.find(x => x.id === setId);
        const res = parseResult($(`[data-res="${setId}"]`).value);
        if (!res) { alert("結果は「1-2-3」のように3艇入力してください"); return; }
        h.result = res;
      } else if (delId) {
        if (!confirm("この予想を削除しますか？")) return;
        hist.splice(hist.findIndex(x => x.id === delId), 1);
      } else return;
      save(STORE_HIST, hist);
      renderHistory();
    });

    $("#bmCode").value = bookmarkletCode();
    $("#tab-help").addEventListener("click", e => { if (e.target.id === "btnCopyBm") copyBookmarklet(); });
    render();
    renderOddsCard();
    loadData().then(importOddsFromHash);
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  }

  // ---------------- bookmarklet ----------------
  function bookmarkletCode() {
    const app = location.origin + location.pathname;
    return "javascript:(function(){var e=document.querySelectorAll('td.oddsPoint');" +
      "if(e.length!==120){alert('ボートレース公式（PC版）の3連単オッズのページで使ってください');return}" +
      "var v=[].map.call(e,function(x){return x.textContent.replace(/[^0-9.]/g,'')||'0'}).join('_');" +
      "var q=new URLSearchParams(location.search);" +
      `location.href='${app}#odds='+[q.get('jcd'),q.get('rno'),q.get('hd'),v,Date.now()].join(',')})();`;
  }
  function copyBookmarklet() {
    const t = $("#bmCode");
    t.select();
    (navigator.clipboard?.writeText(t.value) ?? Promise.reject()).then(
      () => { $("#btnCopyBm").textContent = "コピーしました"; },
      () => { document.execCommand?.("copy"); $("#btnCopyBm").textContent = "コピーしました"; });
  }

  // #odds=... from the bookmarklet: store it and open that race if it is not the one in the form
  async function importOddsFromHash() {
    const o = parseOddsHash(location.hash);
    if (!o) return;
    history.replaceState(null, "", location.pathname + location.search);
    odds = o;
    save(STORE_ODDS, odds);
    const race = readForm();
    if (!currentOdds(race)) {
      try {
        const sd = $("#selDate");
        if ([...sd.options].some(x => x.value === o.hd)) {
          sd.value = o.hd;
          await onDate();
          $("#selVenue").value = o.jcd;
          onVenue();
          $("#selRace").value = String(o.rno);
          onRace();
        } else {
          $("#venue").value = VENUES[+o.jcd - 1];
          $("#raceNo").value = o.rno;
        }
      } catch { /* program not available: fall back to just the venue/R fields */ }
    }
    renderOddsCard();
    render();
    $("#result").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  init();
})();
