// 逃がし率ナビ — prediction model, shared by the app (browser) and the backtest (Node).
(function (root) {
  "use strict";

  // ---- national-average baselines (used when a field is left blank) ----
  const AVG = { wr: 5.5, st: 0.16, motor: 33, nige: 55, nigashi: 55, venueIn: 55 };
  const BASE_WIN = { 2: 14, 3: 12, 4: 10, 5: 6, 6: 3 };          // course 1着率 %

  // weight: the user's own extra emphasis on 逃がし率 (0 = none). On 16,704 races 逃がし率 added nothing once
  // the other features were in, so the default is 0. mix: see blend().
  const DEFAULTS = { weight: 0, points: 6, mix: 0.05, evTh: 1.1 };
  const NIGASHI_TILT = 0.3; // at weight 100, lane 1's log-strength per 10 points of 逃がし率 above average

  // 荒れ度 bands by the predicted lane-1 win probability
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
  // Three conditional logits (1着, then 2着 among the rest, then 3着), each a weighted sum of the features
  // below. The weights live in coef.js and are fitted on past races by tools/fit_model.js.
  const FEATURES = [
    "wr", "wr1", "st", "st1", "motor", "motor1", "tenji", "tenji1", "course", "course1", "setsu", "setsu1",
    "venue_1", "venue_2", "venue_456", "wind_1", "wind_2", "wind_456",
    "lane2", "lane3", "lane4", "lane5", "lane6",
  ];
  const LANE_GROUPS = [[0], [1], [3, 4, 5]];
  const COURSE_AVG = [55, 14, 12, 10, 6, 3];
  const num = v => (Number.isFinite(v) ? v : null);

  // each boat's value minus the race average; missing values count as average
  function centered(values, minKnown = 1) {
    const known = values.filter(v => v != null);
    if (known.length < minKnown) return values.map(() => 0);
    const m = mean(known);
    return values.map(v => (v == null ? 0 : v - m));
  }

  // race → [6 boats][features]
  function features(race, venueIn) {
    const B = race.boats, b2 = B[1];
    const sashi = num(b2.sashi), makuri = num(b2.makuri);
    const course = B.map((b, i) => {
      const v = i === 0 ? num(b.nige) : i === 1 ? (sashi == null && makuri == null ? null : (sashi ?? 9) + (makuri ?? 4)) : num(b.cwin);
      return Math.log(clamp(v ?? COURSE_AVG[i], 0.5, 99) / COURSE_AVG[i]);
    });
    const perBoat = [
      centered(B.map(b => num(b.wr))),
      centered(B.map(b => num(b.st))).map(v => v * 10),
      centered(B.map(b => num(b.motor))).map(v => v / 10),
      centered(B.map(b => num(b.tenji)), 4).map(v => clamp(v, -0.3, 0.3) * 10), // used from 4 boats up
      course,
      centered(B.map(b => num(b.setsu))), // average finish in this meeting
    ];
    const perRace = [
      (Number.isFinite(venueIn) ? venueIn - AVG.venueIn : 0) / 10,
      clamp((num(race.wind) ?? 2) - 2, 0, 8) / 3,
    ];
    return B.map((_, i) => {
      const x = [];
      for (const a of perBoat) x.push(a[i], i === 0 ? a[0] : 0);
      for (const v of perRace) for (const g of LANE_GROUPS) x.push(g.includes(i) ? v : 0);
      for (let l = 1; l <= 5; l++) x.push(l === i ? 1 : 0);
      return x;
    });
  }
  // 逃がし率 used by the model: 全国 and 当地 half and half
  function nigashiOf(b2) {
    const nat = num(b2.nigashi) ?? AVG.nigashi, local = num(b2.local);
    return local == null ? nat : (nat + local) / 2;
  }

  const dot = (x, w) => x.reduce((s, v, i) => s + v * w[i], 0);
  // probabilities of the 120 3連単 (and win / 2連単) from the features and the three weight vectors
  function probabilities(X, coef, lane1Tilt = 0) {
    const [e1, e2, e3] = coef.map(w => X.map(x => Math.exp(dot(x, w))));
    e1[0] *= Math.exp(lane1Tilt);
    const S1 = e1.reduce((s, v) => s + v, 0), S2 = e2.reduce((s, v) => s + v, 0), S3 = e3.reduce((s, v) => s + v, 0);
    const win = e1.map(v => v / S1), tri = [], exa = [];
    for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) {
      if (j === i) continue;
      const pij = win[i] * e2[j] / (S2 - e2[i]);
      exa.push({ c: [i + 1, j + 1], p: pij });
      for (let k = 0; k < 6; k++) {
        if (k !== i && k !== j) tri.push({ c: [i + 1, j + 1, k + 1], p: pij * e3[k] / (S3 - e3[i] - e3[j]) });
      }
    }
    return { win, tri, exa };
  }

  // Chance and expected return of each 3連単 once its odds are known. The odds are everyone's forecast and
  // are more accurate than this model, so the chance starts from the odds and moves toward the model only by
  // `mix` (0 = odds alone, 1 = model alone; estimated by tools/tune.js). 1.337 = the 25% cut (1 / 0.748).
  const TAKEOUT = 1.337;
  function blend(p, odds, mix = DEFAULTS.mix) {
    if (!(odds > 0)) return null;
    const chance = Math.pow(1 / (TAKEOUT * odds), 1 - mix) * Math.pow(p, mix);
    return { chance, ev: chance * odds };
  }

  // weight: extra emphasis on 逃がし率 in %; opts.venueIn: this venue's 1コース1着率 (%)
  function predict(race, weight = DEFAULTS.weight, opts = {}) {
    const B = race.boats, b1 = B[0], b2 = B[1], b3 = B[2];
    const venueIn = num(opts.venueIn);
    const tilt = weight / 100 * NIGASHI_TILT * (nigashiOf(b2) - AVG.nigashi) / 10;
    const { win, tri, exa } = probabilities(features(race, venueIn), opts.coef || COEF, tilt);
    tri.sort((a, b) => b.p - a.p);
    exa.sort((a, b) => b.p - a.p);
    const p1 = win[0];

    // 複勝 pays when the boat finishes 1st or 2nd
    const place = win.map((p, i) => p + exa.reduce((s, x) => s + (x.c[1] === i + 1 ? x.p : 0), 0));

    const nige = num(b1.nige) ?? AVG.nige, nigNat = num(b2.nigashi) ?? AVG.nigashi, local = num(b2.local);
    const nigashi = nigashiOf(b2);
    const tenjiUsed = B.filter(b => num(b.tenji) != null).length >= 4;

    // commentary
    const notes = [], add = (t, s) => notes.push({ t, s });
    if (nigashi >= 65) add("good", `2号艇は逃がし率${nigashi.toFixed(1)}%と高く、1号艇を逃がしやすい`);
    else if (nigashi < 50) add("bad", `2号艇は逃がし率${nigashi.toFixed(1)}%と低く、1号艇をつぶしにくるタイプ`);
    if (num(b2.nigashi) == null) add("warn", "2号艇の逃がし率が未入力（平均55%で計算）");
    if (local != null && local - nigNat >= 8) add("good", `当地では逃がし率${local}%と全国（${nigNat}%）より高い`);
    if (local != null && nigNat - local >= 8) add("bad", `当地では逃がし率${local}%と全国（${nigNat}%）より低い`);
    if (venueIn != null && Math.abs(venueIn - AVG.venueIn) >= 4) {
      if (venueIn > AVG.venueIn) add("good", `このレース場はインが強い（1コース1着率${venueIn.toFixed(0)}%）`);
      else add("bad", `このレース場はインが弱い（1コース1着率${venueIn.toFixed(0)}%）`);
    }
    if (num(race.wind) != null && race.wind >= 5) add("bad", `風が${race.wind}mと強く、インには不利`);
    if (tenjiUsed) {
      const faster = centered(B.map(b => num(b.tenji))).map(v => -v); // seconds faster than average
      if (faster[0] >= 0.05) add("good", "1号艇の展示タイムが平均より速い");
      if (faster[0] <= -0.05) add("bad", "1号艇の展示タイムが平均より遅い");
      const best = faster.indexOf(Math.max(...faster));
      if (best > 0 && faster[best] >= 0.05) add("warn", `${best + 1}号艇の展示タイムが一番速い`);
    } else if (B.some(b => num(b.tenji) != null)) {
      add("warn", "展示タイムは4艇以上入れると反映されます");
    }
    const form = centered(B.map(b => num(b.setsu)));
    if (form[0] <= -0.8) add("good", "1号艇は今節の成績が良い");
    if (form[0] >= 0.8) add("bad", "1号艇は今節の成績が悪い");
    const hot = form.indexOf(Math.min(...form));
    if (hot > 0 && form[hot] <= -1.2) add("warn", `${hot + 1}号艇は今節の調子が良い（平均${B[hot].setsu}着）`);
    const stGap = mean([1, 2, 3].map(i => val(B[i], "st"))) - val(b1, "st");
    if (stGap >= 0.015) add("good", "1号艇のSTが周りより速い");
    if (stGap <= -0.015) add("bad", "1号艇のSTが周りより遅く、出遅れに注意");
    if (val(b2, "st") - val(b3, "st") >= 0.02) add("bad", "3号艇のSTが2号艇より速く、壁が薄い → 3号艇のまくり注意");
    const motorGap = val(b1, "motor") - mean(B.slice(1).map(b => val(b, "motor")));
    if (motorGap >= 8) add("good", "1号艇のモーターが上位");
    if (motorGap <= -8) add("warn", "1号艇のモーターが見劣り");
    if (p1 < 0.5) {
      const top = win.slice(1).indexOf(Math.max(...win.slice(1))) + 2;
      const how = top === 2 ? ((b2.sashi || 0) >= (b2.makuri || 0) ? "差し" : "まくり") : top === 4 ? "カドまくり" : "まくり・まくり差し";
      add("warn", `1号艇が負けるなら${top}号艇の${how}が本線`);
    }

    const bd = band(p1);
    return {
      p1, nige, nigashi, nigNat, local, venueIn, tenjiUsed, win, place, tri, exa, notes, weight,
      ana: tri.filter(x => x.c[0] !== 1), // 穴目: combinations without lane 1 winning
      verdict: { t: bd.t, s: bd.label, key: bd.key },
    };
  }
  const val = (b, k) => (Number.isFinite(b[k]) ? b[k] : AVG[k]);

  // the official odds page lists the 120 odds row by row: column = 1着, row r = r-th (2着, 3着) pair
  const ODDS_ORDER = (() => {
    const pairs = [1, 2, 3, 4, 5, 6].map(f => {
      const l = [];
      for (let s = 1; s <= 6; s++) for (let t = 1; t <= 6; t++) if (s !== f && t !== f && t !== s) l.push(`${f}-${s}-${t}`);
      return l;
    });
    return Array.from({ length: 120 }, (_, i) => pairs[i % 6][Math.floor(i / 6)]);
  })();

  const isNode = typeof module !== "undefined" && module.exports;
  const COEF = isNode ? require("./coef.js") : root.KyoteiCoef;
  const api = { AVG, BASE_WIN, DEFAULTS, BANDS, FEATURES, ODDS_ORDER, band, clamp, mean, val, racerFields, features, probabilities, blend, predict };
  if (isNode) module.exports = api;
  else root.KyoteiModel = api;
})(typeof window !== "undefined" ? window : globalThis);
