// 逃がし率ナビ — prediction model, shared by the app (browser) and the backtest (Node).
(function (root) {
  "use strict";

  // ---- national-average baselines (used when a field is left blank) ----
  const AVG = { wr: 5.5, st: 0.16, motor: 33, nige: 55, nigashi: 55, venueIn: 55 };
  const BASE_WIN = { 2: 14, 3: 12, 4: 10, 5: 6, 6: 3 };          // course 1着率 %
  const BASE_PLACE = { 1: 85, 2: 60, 3: 55, 4: 50, 5: 40, 6: 25 }; // course 3連対率 %, used for 2-3着 strength

  // Tuned by tools/backtest.js on 2026-09〜11 (13,568 races): 重視度 20% and venueK 0.75 gave the most accurate
  // probabilities. venueK: how strongly the venue's in-course win rate moves lane 1.
  // windK fitted on 2026-09〜11 (13,568 races): in races with 5m+ wind lane 1 won 50.6%; predicted 55.5% → 51.6%.
  const DEFAULTS = { weight: 20, venueK: 0.75, points: 6, windK: 1, waveK: 0 };
  // Weather: lane 1 loses windK points per m of wind above 2m and waveK points per cm of waves above 3cm
  // (fitted by tools/fit_weather.js on past results).

  // 荒れ度 bands by the predicted lane-1 win probability (same cut-offs as the backtest)
  const BANDS = [
    { key: "teppan", label: "鉄板", lo: 0.65, t: "good" },
    { key: "honmei", label: "本命", lo: 0.5, t: "good" },
    { key: "haran", label: "波乱含み", lo: 0.38, t: "warn" },
    { key: "are", label: "荒れ", lo: 0, t: "bad" },
  ];
  const band = p1 => BANDS.find(b => p1 >= b.lo);

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
  const PRIOR_N = 5; // shrink small samples toward the national average by this many virtual races
  const shrink = (wins, n, avgPct, m = PRIOR_N) => +(((wins + avgPct / 100 * m) / (n + m)) * 100).toFixed(1);

  // ---------------- racer data → form fields ----------------
  // row: one entry of data/racers.json; local: [2コース走数, 逃がし数, 1コース走数, 1コース1着数] at this venue.
  function racerFields(row, lane, local, venueName) {
    const [name, kyu, wr, st, c2n, nig, sashi, makuri, ...cw] = row;
    const course = c => ({ n: cw[(c - 1) * 2], w: cw[(c - 1) * 2 + 1] });
    const f = { name, note: "" };
    if (wr) f.wr = wr;
    if (st) f.st = st;
    const pctTxt = (w, n) => (n ? `${(w / n * 100).toFixed(1)}%` : "—");
    let n;
    if (lane === 1) {
      let w;
      ({ n, w } = course(1));
      if (n) f.nige = shrink(w, n, AVG.nige);
      f.note = `${kyu || ""} 1コース${n}走 1着${w}回（${pctTxt(w, n)}）`;
    } else if (lane === 2) {
      n = c2n;
      if (c2n) {
        f.nigashi = shrink(nig, c2n, AVG.nigashi);
        f.sashi = shrink(sashi, c2n, 9);
        f.makuri = shrink(makuri, c2n, 4);
      }
      f.note = `${kyu || ""} 2コース${c2n}走：逃がし${nig}回（${pctTxt(nig, c2n)}）差し${sashi}・まくり${makuri}`;
      if (local && local[0]) {
        // shrink the venue rate toward the racer's own national rate (10 virtual races)
        f.local = shrink(local[1], local[0], f.nigashi ?? AVG.nigashi, 10);
        f.note += ` ／ 当地${venueName} 2コース${local[0]}走：逃がし${local[1]}回（${pctTxt(local[1], local[0])}）`;
      } else if (venueName) {
        f.note += ` ／ 当地${venueName}の2コース出走なし`;
      }
    } else {
      let w;
      ({ n, w } = course(lane));
      if (n) f.cwin = shrink(w, n, BASE_WIN[lane]);
      f.note = `${kyu || ""} ${lane}コース${n}走 1着${w}回（${pctTxt(w, n)}）`;
    }
    if (n < 20) f.note += " ※走数少なめ・平均寄りに補正";
    return f;
  }

  // ---------------- model ----------------
  const val = (b, k) => (Number.isFinite(b[k]) ? b[k] : AVG[k]);
  // Today's condition: start timing and motor.
  // td: how much faster than the race average the exhibition time was (seconds)
  const todayFactor = (b, td = 0) => Math.exp(-10 * (val(b, "st") - AVG.st)) * (1 + (val(b, "motor") - AVG.motor) / 120) * Math.exp(4 * td);
  // Overall skill from national win rate.
  const skillFactor = b => Math.exp(0.28 * (val(b, "wr") - AVG.wr));

  // opts.venueIn: this venue's 1コース1着率 (%), opts.venueK: its weight (default DEFAULTS.venueK)
  function predict(race, weight, opts = {}) {
    const B = race.boats, b1 = B[0], b2 = B[1], b3 = B[2];
    const w = weight / 100;
    const notes = [];
    const venueK = opts.venueK ?? DEFAULTS.venueK;
    const venueIn = Number.isFinite(opts.venueIn) ? opts.venueIn : null;

    // 1) lane-1 win probability: blend 2号艇の逃がし率 and 1号艇のイン逃げ率
    const nige = Number.isFinite(b1.nige) ? b1.nige : clamp(AVG.nige + (val(b1, "wr") - AVG.wr) * 8, 25, 80);
    const nigNat = Number.isFinite(b2.nigashi) ? b2.nigashi : AVG.nigashi;
    const local = Number.isFinite(b2.local) ? b2.local : null;
    const nigashi = local == null ? nigNat : (nigNat + local) / 2; // 全国と当地を半々
    const base = w * nigashi + (1 - w) * nige;

    // exhibition times: only used when at least 4 boats have one
    const T = B.map(b => b.tenji).filter(Number.isFinite);
    const tAvg = T.length >= 4 ? mean(T) : null;
    const td = B.map(b => (tAvg != null && Number.isFinite(b.tenji) ? clamp(tAvg - b.tenji, -0.15, 0.15) : 0));
    const adjTenji = td[0] * 100 * 0.4;

    const adjST = (mean([2, 3, 4].map(i => val(B[i - 1], "st"))) - val(b1, "st")) * 100 * 1.2;
    const adjMotor = (val(b1, "motor") - mean(B.slice(1).map(b => val(b, "motor")))) * 0.12;
    const adjWr = (val(b1, "wr") - mean(B.slice(1, 4).map(b => val(b, "wr")))) * 2;
    // 3号艇 starts faster than the 2号艇 "wall" → まくり risk for lane 1
    const wallGap = val(b2, "st") - val(b3, "st");
    const adjWall = wallGap > 0 ? -wallGap * 100 * 0.8 : 0;
    // venues differ a lot in how often the inside boat wins (e.g. 江戸川 vs 大村)
    const adjVenue = venueIn != null ? (venueIn - AVG.venueIn) * venueK : 0;
    // wind and waves make the inside harder to hold (race.wind in m, race.wave in cm)
    const windK = opts.windK ?? DEFAULTS.windK, waveK = opts.waveK ?? DEFAULTS.waveK;
    const wind = Number.isFinite(race.wind) ? race.wind : null, wave = Number.isFinite(race.wave) ? race.wave : null;
    const adjWeather = -(wind != null ? Math.max(0, wind - 2) * windK : 0) - (wave != null ? Math.max(0, wave - 3) * waveK : 0);
    const p1 = clamp(base + adjST + adjMotor + adjWr + adjWall + adjTenji + adjVenue + adjWeather, 5, 92) / 100;

    // 2) split the non-escape share among lanes 2-6
    const attack = [0];
    for (let c = 2; c <= 6; c++) {
      const b = B[c - 1];
      let baseWin, hasCourse;
      if (c === 2) {
        hasCourse = Number.isFinite(b.sashi) || Number.isFinite(b.makuri);
        if (hasCourse) baseWin = (b.sashi || 0) + (b.makuri || 0);
        else if (Number.isFinite(b.nigashi)) { baseWin = (100 - b.nigashi) * 0.31; hasCourse = true; }
        else baseWin = BASE_WIN[2];
      } else {
        hasCourse = Number.isFinite(b.cwin);
        baseWin = hasCourse ? b.cwin : BASE_WIN[c];
      }
      // course-specific data already contains the racer's skill; otherwise use win rate
      attack.push(Math.max(0.3, baseWin) * todayFactor(b, td[c - 1]) * (hasCourse ? Math.sqrt(skillFactor(b)) : skillFactor(b)));
    }
    if (wallGap > 0) attack[2] *= 1 + wallGap * 100 * 0.08;
    const atkSum = attack.reduce((s, x) => s + x, 0);
    const win = [p1, ...attack.slice(1).map(a => (1 - p1) * a / atkSum)];

    // 3) strengths for 2nd/3rd place
    const place = B.map((b, i) => BASE_PLACE[i + 1] * todayFactor(b, td[i]) * skillFactor(b));
    const S = place.reduce((s, x) => s + x, 0);

    const tri = [];
    for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) {
      if (j === i) continue;
      const pij = win[i] * place[j] / (S - place[i]);
      for (let k = 0; k < 6; k++) {
        if (k === i || k === j) continue;
        tri.push({ c: [i + 1, j + 1, k + 1], p: pij * place[k] / (S - place[i] - place[j]) });
      }
    }
    tri.sort((a, b) => b.p - a.p);

    const exa = [];
    for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) {
      if (j !== i) exa.push({ c: [i + 1, j + 1], p: win[i] * place[j] / (S - place[i]) });
    }
    exa.sort((a, b) => b.p - a.p);

    // 4) commentary
    if (nigashi >= 65) notes.push({ t: "good", s: `2号艇は逃がし率${nigashi.toFixed(1)}%と高く、1号艇を逃がしやすい` });
    else if (nigashi < 50) notes.push({ t: "bad", s: `2号艇は逃がし率${nigashi.toFixed(1)}%と低く、1号艇をつぶしにくるタイプ` });
    if (!Number.isFinite(b2.nigashi)) notes.push({ t: "warn", s: "2号艇の逃がし率が未入力（平均55%で計算）" });
    if (local != null && local - nigNat >= 8) notes.push({ t: "good", s: `当地では逃がし率${local}%と全国（${nigNat}%）より高い` });
    if (local != null && nigNat - local >= 8) notes.push({ t: "bad", s: `当地では逃がし率${local}%と全国（${nigNat}%）より低い` });
    if (venueIn != null && venueK && Math.abs(venueIn - AVG.venueIn) >= 4) {
      notes.push(venueIn > AVG.venueIn
        ? { t: "good", s: `このレース場はインが強い（1コース1着率${venueIn.toFixed(0)}%）` }
        : { t: "bad", s: `このレース場はインが弱い（1コース1着率${venueIn.toFixed(0)}%）` });
    }
    if (adjWeather <= -3) notes.push({ t: "bad", s: `風${wind ?? "?"}m・波${wave ?? "?"}cmで水面が荒れ気味 → インには不利` });
    if (tAvg != null) {
      if (td[0] >= 0.05) notes.push({ t: "good", s: "1号艇の展示タイムが平均より速い" });
      if (td[0] <= -0.05) notes.push({ t: "bad", s: "1号艇の展示タイムが平均より遅い" });
      const best = td.indexOf(Math.max(...td));
      if (best > 0 && td[best] >= 0.05) notes.push({ t: "warn", s: `${best + 1}号艇の展示タイムが一番速い` });
    } else if (T.length) {
      notes.push({ t: "warn", s: "展示タイムは4艇以上入れると反映されます" });
    }
    if (adjST >= 2) notes.push({ t: "good", s: "1号艇のSTが周りより速い" });
    if (adjST <= -2) notes.push({ t: "bad", s: "1号艇のSTが周りより遅く、出遅れに注意" });
    if (wallGap >= 0.02) notes.push({ t: "bad", s: "3号艇のSTが2号艇より速く、壁が薄い → 3号艇のまくり注意" });
    if (adjMotor >= 1) notes.push({ t: "good", s: "1号艇のモーターが上位" });
    if (adjMotor <= -1) notes.push({ t: "warn", s: "1号艇のモーターが見劣り" });
    const topAtk = win.slice(1).indexOf(Math.max(...win.slice(1))) + 2;
    if (p1 < 0.5) {
      let how = "";
      if (topAtk === 2) how = (b2.sashi || 0) >= (b2.makuri || 0) ? "差し" : "まくり";
      else if (topAtk === 4) how = "カドまくり";
      else how = "まくり・まくり差し";
      notes.push({ t: "warn", s: `1号艇が負けるなら${topAtk}号艇の${how}が本線` });
    }

    const bd = band(p1);
    const verdict = { t: bd.t, s: bd.label, key: bd.key };
    // 穴目: the best combinations that do not have lane 1 winning
    const ana = tri.filter(x => x.c[0] !== 1);

    return { p1, nige, nigashi, nigNat, local, venueIn, wind, wave, tenjiUsed: tAvg != null, win, tri, ana, exa, notes, verdict, weight };
  }

  const api = { AVG, BASE_WIN, BASE_PLACE, DEFAULTS, BANDS, band, clamp, mean, shrink, val, racerFields, predict };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.KyoteiModel = api;
})(typeof window !== "undefined" ? window : globalThis);
