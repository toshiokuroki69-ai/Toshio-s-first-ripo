// 逃がし率ナビ — オッズ・展示タイム取り込み用の Cloudflare Worker（自分専用）
// アプリのボタンが押されたときだけ、公式サイトのページを1回読みます。
//   ?jcd=..&rno=..&hd=..            → 3連単オッズ（120通り）
//   ?jcd=..&rno=..&hd=..&type=tenji → 展示タイム（6艇）と風速・波高
// 決まったページ（3連単オッズ・直前情報）しか読まず、決まったアプリからの呼び出しにしか答えません。
// version 3（展示タイムと一緒に、風速・波高も返します）

const APP_ORIGINS = ["https://toshiokuroki69-ai.github.io"];

export default {
  async fetch(request) {
    const origin = request.headers.get("Origin") || "";
    const cors = {
      "Access-Control-Allow-Origin": APP_ORIGINS.includes(origin) ? origin : APP_ORIGINS[0],
      "Vary": "Origin",
    };
    const url = new URL(request.url);
    const jcd = url.searchParams.get("jcd") || "";
    const rno = url.searchParams.get("rno") || "";
    const hd = url.searchParams.get("hd") || "";
    if (!url.searchParams.has("jcd")) {
      return json({ ok: true, message: "オッズ取り込みサーバーは動いています" }, 200, cors);
    }
    if (!/^(0[1-9]|1\d|2[0-4])$/.test(jcd) || !/^([1-9]|1[0-2])$/.test(rno) || !/^\d{8}$/.test(hd)) {
      return json({ ok: false, error: "レース場・R・日付の形がちがいます" }, 400, cors);
    }

    if (url.searchParams.get("type") === "tenji") return tenji(jcd, rno, hd, cors);

    const page = `https://www.boatrace.jp/owpc/pc/race/odds3t?rno=${rno}&jcd=${jcd}&hd=${hd}`;
    const res = await fetch(page, { headers: { "User-Agent": "Mozilla/5.0" }, cf: { cacheTtl: 20 } });
    if (!res.ok) return json({ ok: false, error: `公式サイトが応答しません（${res.status}）` }, 502, cors);
    const html = await res.text();

    const cells = [...html.matchAll(/class="oddsPoint[^"]*"[^>]*>([^<]*)</g)].map(m => m[1].trim());
    if (cells.length !== 120) {
      return json({ ok: false, error: "まだオッズが出ていないか、ページの形が変わりました" }, 404, cors);
    }
    // 公式ページの並び: 列 = 1着(1〜6)、行 r = 2着・3着の組み合わせ（小さい順）の r 番目
    const pairs = {};
    for (let f = 1; f <= 6; f++) {
      pairs[f] = [];
      for (let s = 1; s <= 6; s++) for (let t = 1; t <= 6; t++) if (s !== f && t !== f && t !== s) pairs[f].push(`${f}-${s}-${t}`);
    }
    const odds = {};
    let i = 0;
    for (let r = 0; r < 20; r++) for (let f = 1; f <= 6; f++) {
      const v = parseFloat(cells[i++].replace(/[^0-9.]/g, ""));
      if (Number.isFinite(v) && v > 0) odds[pairs[f][r]] = v;
    }
    return json({ ok: true, jcd, rno: +rno, hd, at: Date.now(), odds }, 200, cors);
  },
};

// 直前情報のページから、6艇の展示タイムを読む
async function tenji(jcd, rno, hd, cors) {
  const page = `https://www.boatrace.jp/owpc/pc/race/beforeinfo?rno=${rno}&jcd=${jcd}&hd=${hd}`;
  const res = await fetch(page, { headers: { "User-Agent": "Mozilla/5.0" }, cf: { cacheTtl: 20 } });
  if (!res.ok) return json({ ok: false, error: `公式サイトが応答しません（${res.status}）` }, 502, cors);
  const html = await res.text();
  const times = {};
  // 1艇ごとに <tbody class="is-fs12"> があり、最初の行の5番目のマスが展示タイム
  for (const part of html.split(/<tbody class="is-fs12[^"]*">/).slice(1)) {
    const firstRow = part.split("</tr>")[0];
    const cells = [...firstRow.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(m => m[1].replace(/<[^>]+>/g, "").replace(/&nbsp;/g, "").trim());
    const boat = parseInt(cells[0], 10);
    const t = parseFloat(cells[4]);
    if (boat >= 1 && boat <= 6 && t > 5 && t < 9) times[boat] = t;
  }
  if (!Object.keys(times).length) {
    return json({ ok: false, error: "展示タイムはまだ出ていません（レースの10〜20分前に出ます）" }, 404, cors);
  }
  // 水面気象情報（風速 m・波高 cm）
  const wind = html.match(/is-wind">[\s\S]*?LabelData">\s*(\d+)m/);
  const wave = html.match(/is-wave">[\s\S]*?LabelData">\s*(\d+)cm/);
  return json({ ok: true, jcd, rno: +rno, hd, at: Date.now(), tenji: times,
    wind: wind ? +wind[1] : null, wave: wave ? +wave[1] : null }, 200, cors);
}

function json(body, status, headers) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}
