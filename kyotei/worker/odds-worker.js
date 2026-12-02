// 逃がし率ナビ — オッズ取り込み用の Cloudflare Worker（自分専用）
// アプリのボタンが押されたときだけ、公式サイトの3連単オッズのページを1回読み、120通りのオッズを返します。
// 決まったページ（3連単オッズ）しか読まず、決まったアプリからの呼び出しにしか答えません。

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

function json(body, status, headers) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}
