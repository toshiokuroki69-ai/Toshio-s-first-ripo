// せどりリサーチ — 自分専用の Cloudflare Worker（この上に calc.js をつなげて使う）
// 登録した商品を楽天市場で探し、Amazonで売った場合の見込み利益を計算して保存する。購入は一切しない。
// 必要な設定: KV「SEDORI」、シークレット PASSCODE / RAKUTEN_APP_ID / RAKUTEN_ACCESS_KEY
// 任意: KEEPA_KEY（Amazon価格の自動取得・有料）、NTFY_TOPIC（スマホ通知）

const APP_ORIGIN = "https://toshiokuroki69-ai.github.io";
const RAKUTEN_URL = "https://openapi.rakuten.co.jp/ichibams/api/IchibaItem/Search/20260701";
const MAX_ITEMS = 30;       // 無料枠の外部アクセス数（1回50件）に収める
const RAKUTEN_WAIT = 1100;  // 楽天APIは1秒に1回まで
const TEST_DAYS = 14;       // 仮想テストの答え合わせまでの日数
const NG_WORDS = /中古|訳あり|訳アリ|ジャンク|開封済|アウトレット|レンタル|空箱|互換/;

export default {
  async fetch(request, env) {
    const cors = {
      "Access-Control-Allow-Origin": APP_ORIGIN,
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    };
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const reply = (body, status = 200) => new Response(JSON.stringify(body), {
      status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors },
    });
    if (!env.PASSCODE || env.PASSCODE.length < 12) return reply({ error: "サーバーに12文字以上の PASSCODE を設定してください" }, 503);
    if (request.headers.get("Authorization") !== `Bearer ${env.PASSCODE}`) return reply({ error: "合言葉がちがいます" }, 401);
    if (!env.SEDORI) return reply({ error: "KV「SEDORI」がつながっていません" }, 503);

    const route = `${request.method} ${new URL(request.url).pathname}`;
    try {
      if (route === "GET /state") return reply(await state(env));
      if (route === "POST /watch") {
        await env.SEDORI.put("watch", JSON.stringify(cleanWatch(await request.json(), await load(env, "watch", []))));
        return reply(await state(env));
      }
      if (route === "POST /settings") {
        await env.SEDORI.put("settings", JSON.stringify(SedoriCalc.settings(await request.json())));
        return reply(await state(env));
      }
      if (route === "POST /scan") {
        await scan(env);
        return reply(await state(env));
      }
      return reply({ error: "その機能はありません" }, 404);
    } catch (e) {
      return reply({ error: e instanceof UserError ? e.message : "サーバーでエラーが起きました" }, e instanceof UserError ? 400 : 500);
    }
  },

  async scheduled(event, env) {
    let text;
    try {
      const { found, errors } = await scan(env);
      // 通知先は名前を知っていれば誰でも読めるので、商品名は送らず件数だけにする
      if (found) text = `新しい候補が${found}件あります。アプリで確認してください`;
      else if (errors) text = `調べられなかった商品が${errors}件あります`;
    } catch (e) {
      text = `自動リサーチが失敗しました: ${e instanceof UserError ? e.message : "サーバーのエラー"}`;
    }
    if (text && env.NTFY_TOPIC) {
      await fetch(`https://ntfy.sh/${encodeURIComponent(env.NTFY_TOPIC)}`, { method: "POST", body: text });
    }
  },
};

class UserError extends Error {}

async function load(env, key, empty) {
  return (await env.SEDORI.get(key, "json")) ?? empty;
}

async function state(env) {
  const [watch, settings, result, tests] = await Promise.all([
    load(env, "watch", []), load(env, "settings", {}), load(env, "result", null), load(env, "tests", []),
  ]);
  return { watch, settings: SedoriCalc.settings(settings), result, tests, keepa: !!env.KEEPA_KEY };
}

function cleanWatch(list, before) {
  if (!Array.isArray(list)) throw new UserError("商品リストの形がちがいます");
  if (list.length > MAX_ITEMS) throw new UserError(`登録できるのは${MAX_ITEMS}件までです`);
  const seen = new Set();
  return list.map(x => {
    const jan = String(x?.jan ?? "");
    if (!SedoriCalc.validJan(jan)) throw new UserError(`JANコードがちがいます: ${jan.slice(0, 20)}`);
    if (seen.has(jan)) throw new UserError(`同じJANコードが2つあります: ${jan}`);
    seen.add(jan);
    const num = (v, max) => { const n = Number(v); return Number.isFinite(n) && n > 0 && n <= max ? n : 0; };
    const item = {
      jan, name: String(x.name ?? "").slice(0, 100),
      asin: /^[A-Z0-9]{10}$/.test(x.asin ?? "") ? x.asin : "",
      price: Math.round(num(x.price, 1e7)), feeRate: num(x.feeRate, 50), fba: Math.round(num(x.fba, 1e5)),
    };
    // 価格をいつ確かめたか。同じ価格のまま確かめ直したときは x.confirm で更新する
    const old = before.find(b => b.jan === jan);
    item.pricedAt = old && old.price === item.price && !x.confirm ? old.pricedAt : Date.now();
    return item;
  });
}

async function scan(env) {
  if (!env.RAKUTEN_APP_ID || !env.RAKUTEN_ACCESS_KEY) throw new UserError("楽天APIのキーが設定されていません");
  const watch = await load(env, "watch", []);
  if (!watch.length) throw new UserError("先に商品を登録してください");
  const s = SedoriCalc.settings(await load(env, "settings", {}));
  const tests = await load(env, "tests", []);
  const now = Date.now();

  let amazon = {}, keepaError = "";
  if (env.KEEPA_KEY) {
    try { amazon = await keepa(env, watch); } catch (e) { keepaError = e instanceof UserError ? e.message : "Keepaを読めませんでした"; }
  }

  const rows = [];
  let found = 0;
  for (const [i, w] of watch.entries()) {
    if (i) await new Promise(r => setTimeout(r, env.WAIT_MS ?? RAKUTEN_WAIT));
    const k = amazon[w.jan];
    const sell = {
      price: k?.price || w.price, feeRate: k?.feeRate || w.feeRate, fba: k?.fba || w.fba,
      source: k?.price ? "keepa" : "manual", at: k?.price ? now : w.pricedAt,
      drops30: k?.drops30 ?? null, unsure: !!k?.unsure,
    };
    const row = { jan: w.jan, name: w.name || k?.title || w.jan, asin: w.asin || k?.asin || "", sell };
    rows.push(row);
    closeTests(tests, w.jan, sell, s, now);
    if (!sell.price || !sell.feeRate || !sell.fba) { row.error = "Amazonの価格・手数料が未入力です"; continue; }
    try {
      const offers = await rakuten(env, w.jan);
      row.hits = offers.length;
      if (!offers.length) continue;
      const best = offers.map(o => ({ o, r: SedoriCalc.profit(o, sell, s) })).sort((a, b) => a.r.cost - b.r.cost)[0];
      row.buy = best.o;
      row.calc = best.r;
      row.judge = SedoriCalc.judge(best.r, sell.price, best.o.price, s);
      if (row.judge === "ok" && sell.unsure) row.judge = "check";
    } catch (e) {
      row.error = e instanceof UserError ? e.message : "楽天を読めませんでした";
      if (e.fatal) throw e;
      continue;
    }
    // 候補は「買ったつもり」で記録し、2週間後の価格で答え合わせする（同じ商品は同時に1つ）
    if (row.judge === "ok" && !tests.some(t => t.jan === w.jan && !t.closed)) {
      tests.unshift({ jan: w.jan, name: row.name, at: now, buy: row.buy, sellPrice: sell.price, expect: row.calc.profit });
      found++;
    }
  }
  const errors = rows.filter(r => r.error).length;
  await env.SEDORI.put("tests", JSON.stringify(tests.slice(0, 300)));
  await env.SEDORI.put("result", JSON.stringify({ at: now, rows, keepaError }));
  return { found, errors };
}

function closeTests(tests, jan, sell, s, now) {
  for (const t of tests) {
    const due = t.at + TEST_DAYS * 86400000;
    // 2週間たってから確かめた価格でしか答え合わせしない（古い手入力の価格は使わない）
    if (t.jan !== jan || t.closed || now < due || sell.at < due || !sell.price || !sell.feeRate || !sell.fba) continue;
    const r = SedoriCalc.profit(t.buy, sell, { ...s, drop: 0 });
    t.closed = { at: now, price: sell.price, profit: r.profit };
  }
}

async function rakuten(env, jan) {
  const q = new URLSearchParams({
    applicationId: env.RAKUTEN_APP_ID, accessKey: env.RAKUTEN_ACCESS_KEY, format: "json", formatVersion: "2",
    keyword: jan, availability: "1", sort: "+itemPrice", hits: "30",
  });
  const res = await fetch(`${RAKUTEN_URL}?${q}`, { headers: { Referer: `${APP_ORIGIN}/`, Origin: APP_ORIGIN } });
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new UserError("楽天APIに断られました。キーと、登録したサイトのURLを確かめてください"), { fatal: true });
  }
  if (res.status === 429) throw new UserError("楽天APIの回数制限です。少し待ってください");
  if (!res.ok) throw new UserError(`楽天APIのエラー（${res.status}）`);
  const body = await res.json();
  // エラーの応答を「0件」と取りちがえないよう、一覧があることを確かめる
  const list = body.Items ?? body.items;
  if (!Array.isArray(list)) throw new UserError("楽天APIの応答の形が変わったようです");
  return list.map(x => x.Item ?? x.item ?? x)
    .filter(x => Number(x.itemPrice) > 0 && !NG_WORDS.test(x.itemName ?? ""))
    .map(x => ({
      name: String(x.itemName ?? "").slice(0, 150), shop: String(x.shopName ?? ""), url: String(x.itemUrl ?? ""),
      price: Math.round(Number(x.itemPrice) * (Number(x.taxFlag) === 1 ? 1.1 : 1)),
      freeShip: String(x.postageFlag) === "0", pointMult: Number(x.pointRate) || 1,
    }));
}

async function keepa(env, watch) {
  const out = {};
  // ASINがあればASINで、なければJANで聞く（1回の問い合わせに混ぜられない）
  for (const [param, key] of [["asin", "asin"], ["code", "jan"]]) {
    const items = watch.filter(w => (param === "asin") === !!w.asin);
    if (!items.length) continue;
    const q = new URLSearchParams({ key: env.KEEPA_KEY, domain: "5", stats: "30", history: "0", [param]: items.map(w => w[key]).join(",") });
    const res = await fetch(`https://api.keepa.com/product?${q}`);
    if (res.status === 429) throw new UserError("Keepaの回数制限です。手入力の価格で計算しました");
    if (!res.ok) throw new UserError(`Keepaのエラー（${res.status}）。手入力の価格で計算しました`);
    const { products } = await res.json();
    for (const w of items) {
      const hit = (products ?? []).filter(p => param === "asin" ? p.asin === w.asin : (p.eanList ?? []).includes(w.jan))
        .map(p => ({
          asin: p.asin, title: String(p.title ?? "").slice(0, 100),
          price: Math.max(0, p.stats?.current?.[1] ?? 0),  // 1 = 新品の最安値（円）。在庫なしは -1
          feeRate: p.referralFeePercentage || 0, fba: p.fbaFees?.pickAndPackFee || 0,
          drops30: p.stats?.salesRankDrops30 >= 0 ? p.stats.salesRankDrops30 : null,
        })).filter(p => p.price).sort((a, b) => a.price - b.price);
      // 1つのJANに複数の商品（単品とセットなど）があれば、いちばん安いものを使い「要確認」にする
      if (hit.length) out[w.jan] = { ...hit[0], unsure: hit.length > 1 };
    }
  }
  return out;
}
