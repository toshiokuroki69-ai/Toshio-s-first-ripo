// せどりリサーチのテスト: node sedori/tools/test.js（外部には接続しない）
const fs = require("fs"), path = require("path"), os = require("os"), assert = require("assert");
const root = path.join(__dirname, "..");
const C = require("../calc.js");
const DAY = 86400000;

(async () => {
  // --- 計算 ---
  const s = C.settings({});
  const r = C.profit({ price: 3000, freeShip: true, pointMult: 2 }, { price: 5000, feeRate: 10, fba: 400 }, s);
  // 5000→4750（5%値下がり）、手数料 475×1.1=523、4750-523-400-100-3000=727
  assert.deepStrictEqual([r.price, r.fee, r.profit, r.roi, r.points], [4750, 523, 727, 24.2, 54]);
  assert.strictEqual(C.profit({ price: 3000, freeShip: false }, { price: 5000, feeRate: 10, fba: 400 }, s).profit, 27);
  assert.strictEqual(C.judge(r, 5000, 3000, s), "ok");
  assert.strictEqual(C.judge({ profit: 3000, roi: 300 }, 5000, 1000, s), "check");
  assert.strictEqual(C.settings({ shipIn: "", drop: "abc", minProfit: 0 }).minProfit, 0);
  assert.strictEqual(C.settings({ shipIn: "" }).shipIn, 700);
  assert(C.validJan("4901234567894") && C.validJan("49968712") && !C.validJan("4901234567890"));

  // --- サーバー（画面の「コピー」と同じつなげ方で読む） ---
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sedori-")), "w.mjs");
  fs.writeFileSync(f, fs.readFileSync(root + "/calc.js", "utf8") + "\n" + fs.readFileSync(root + "/worker/worker.js", "utf8"));
  const worker = (await import("file://" + f)).default;
  const kv = {};
  const env = {
    PASSCODE: "test-passcode-1", RAKUTEN_APP_ID: "app", RAKUTEN_ACCESS_KEY: "key", NTFY_TOPIC: "topic", WAIT_MS: 0,
    SEDORI: { get: async k => (k in kv ? JSON.parse(kv[k]) : null), put: async (k, v) => { kv[k] = v; } },
  };
  let rakuten, keepa, sent = [];
  const res = (b, st = 200) => new Response(JSON.stringify(b), { status: st });
  globalThis.fetch = async (u, o) => {
    u = String(u);
    if (u.includes("rakuten")) return rakuten(new URL(u).searchParams.get("keyword"));
    if (u.includes("keepa")) return keepa(new URL(u).searchParams);
    if (u.includes("ntfy")) { sent.push(o.body); return res({}); }
    throw new Error("想定外の接続: " + u);
  };
  const call = async (m, p, body, pass = env.PASSCODE) => {
    const x = await worker.fetch(new Request("https://w.test" + p, { method: m, headers: { Authorization: "Bearer " + pass }, body: body && JSON.stringify(body) }), env);
    return { status: x.status, ...(await x.json()) };
  };
  const J1 = "4901234567894", J2 = "49968712";
  const item = (price, extra) => ({ itemName: "商品", itemPrice: price, postageFlag: 0, taxFlag: 0, pointRate: 1, shopName: "店", itemUrl: "https://item.rakuten.co.jp/a/b/", ...extra });

  assert.strictEqual((await call("GET", "/state", null, "wrong")).status, 401);
  assert.strictEqual((await worker.fetch(new Request("https://w.test/state"), { ...env, PASSCODE: "" })).status, 503);
  assert.strictEqual((await call("POST", "/scan")).status, 400);
  assert.strictEqual((await call("POST", "/watch", [{ jan: "123" }])).status, 400);
  await call("POST", "/watch", [{ jan: J1, name: "A", price: 5000, feeRate: 10, fba: 400 }, { jan: J2, name: "B" }]);

  // 送料込みの3000円が、送料別の2500円（+700円）や中古より選ばれる
  rakuten = () => res({ Items: [item(1000, { itemName: "【中古】商品" }), item(2500, { postageFlag: 1 }), item(3000)] });
  let st = await call("POST", "/scan");
  assert.strictEqual(st.result.rows[0].buy.price, 3000);
  assert.strictEqual(st.result.rows[0].judge, "ok");
  assert(st.result.rows[1].error.includes("未入力"));
  assert.strictEqual(st.tests.length, 1);
  assert.strictEqual((await call("POST", "/scan")).tests.length, 1, "同じ商品を二重に記録しない");

  // エラーを0件と取りちがえない / 旧形式（Item で包む形）も読む / 税別
  rakuten = () => res({ errors: "x" });
  assert((await call("POST", "/scan")).result.rows[0].error);
  rakuten = () => res({}, 403);
  assert.strictEqual((await call("POST", "/scan")).status, 400);
  rakuten = () => res({ Items: [{ Item: item(1000, { taxFlag: 1 }) }] });
  st = await call("POST", "/scan");
  assert.strictEqual(st.result.rows[0].buy.price, 1100);
  assert.strictEqual(st.result.rows[0].judge, "check");

  // 答え合わせ: 2週間たっても、価格を確かめ直すまでは閉じない
  const t = JSON.parse(kv.tests); t[0].at -= 15 * DAY; kv.tests = JSON.stringify(t);
  const w = JSON.parse(kv.watch); w[0].pricedAt -= 15 * DAY; kv.watch = JSON.stringify(w);
  assert(!(await call("POST", "/scan")).tests.at(-1).closed);
  await call("POST", "/watch", [{ ...w[0], confirm: true }]);
  st = await call("POST", "/scan");
  assert.strictEqual(st.tests.at(-1).closed.profit, 5000 - 550 - 400 - 100 - 3000);

  // Keepa の価格を優先し、複数の商品が当たれば要確認
  env.KEEPA_KEY = "k";
  const p = (asin, price) => ({ asin, title: "K", eanList: [J1], stats: { current: [-1, price], salesRankDrops30: 9 }, referralFeePercentage: 8, fbaFees: { pickAndPackFee: 318 } });
  keepa = q => { assert.strictEqual(q.get("domain"), "5"); return res({ products: [p("B000000001", 6000), p("B000000002", 9000)] }); };
  rakuten = () => res({ Items: [item(3500)] });
  st = await call("POST", "/scan");
  assert.deepStrictEqual([st.result.rows[0].sell.price, st.result.rows[0].sell.source, st.result.rows[0].judge], [6000, "keepa", "check"]);
  keepa = () => res({}, 429);
  st = await call("POST", "/scan");
  assert.strictEqual(st.result.rows[0].sell.source, "manual");
  assert(st.result.keepaError);

  // 通知は件数だけ。商品名は出さない
  kv.tests = "[]"; delete env.KEEPA_KEY; rakuten = () => res({ Items: [item(3000)] });
  await worker.scheduled({}, env);
  assert(sent.length === 1 && sent[0].includes("1件") && !sent[0].includes("商品A"));
  console.log("すべてのテストに合格");
})().catch(e => { console.error(e); process.exit(1); });
