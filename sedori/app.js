(() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const yen = n => (n < 0 ? "−" : "") + Math.abs(Math.round(n)).toLocaleString("ja-JP") + "円";
  const day = t => new Date(t).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const sign = n => (n >= 0 ? "good" : "bad");
  const DAY = 86400000;

  let server = null;
  try { server = JSON.parse(localStorage.getItem("sedori-server")); } catch { /* 壊れていたら未設定として扱う */ }
  let state = demo();

  // サーバーをつなぐ前に画面を試すための、架空のデータ
  function demo() {
    const s = SedoriCalc.settings({}), now = Date.now();
    const make = (jan, name, price, feeRate, fba, buy) => {
      const calc = SedoriCalc.profit(buy, { price, feeRate, fba }, s);
      return { jan, name, asin: "", hits: 5, buy: { name: name + "（見本）", shop: "見本ショップ", url: "", ...buy }, calc,
        judge: SedoriCalc.judge(calc, price, buy.price, s), sell: { price, feeRate, fba, source: "manual", at: now, drops30: null } };
    };
    const rows = [
      make("4900000000016", "見本：電動ドライバー", 8980, 10, 480, { price: 5980, freeShip: true, pointMult: 2 }),
      make("4900000000023", "見本：コーヒー豆 6袋セット", 5400, 10, 520, { price: 980, freeShip: false, pointMult: 1 }),
      make("4900000000030", "見本：ボードゲーム", 3980, 10, 440, { price: 3480, freeShip: true, pointMult: 1 }),
    ];
    return {
      settings: s, keepa: false, result: { at: now, rows, keepaError: "" },
      watch: rows.map(r => ({ jan: r.jan, name: r.name, asin: "", price: r.sell.price, feeRate: r.sell.feeRate, fba: r.sell.fba, pricedAt: now })),
      tests: [
        { jan: rows[0].jan, name: rows[0].name, at: now - 2 * DAY, buy: rows[0].buy, sellPrice: 8980, expect: rows[0].calc.profit },
        { jan: "4900000000047", name: "見本：水筒", at: now - 20 * DAY, buy: { price: 2200 }, sellPrice: 4200, expect: 737, closed: { at: now - 6 * DAY, price: 3300, profit: 97 } },
      ],
    };
  }

  async function api(method, path, body) {
    let res;
    try {
      res = await fetch(server.url + path, { method, headers: { Authorization: "Bearer " + server.pass, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
    } catch { throw new Error("サーバーにつながりません。アドレスと通信を確かめてください"); }
    const data = await res.json().catch(() => ({ error: "サーバーの応答が読めません" }));
    if (!res.ok || data.error) throw new Error(data.error || `サーバーのエラー（${res.status}）`);
    return data;
  }

  // ボタンを押せなくしてから実行し、失敗したら理由を画面の上に出す
  async function run(btn, label, job) {
    $("msg").textContent = "";
    if (!server) { fail("先に「設定」でサーバーをつないでください"); return false; }
    const old = btn.textContent;
    btn.disabled = true; btn.textContent = label;
    try { state = await job(); render(); return true; }
    catch (e) { fail(e.message); return false; }
    finally { btn.disabled = false; btn.textContent = old; }
  }
  function fail(text) { $("msg").textContent = text; scrollTo(0, 0); }

  const breakdown = (c, buy) => `<table>
    <tr><td>Amazonの販売額（値下がり込み）</td><td>${yen(c.price)}</td></tr>
    <tr><td>楽天の仕入れ${buy.freeShip ? "（送料込み）" : "（見込み送料を含む）"}</td><td>${yen(-c.cost)}</td></tr>
    <tr><td>Amazonの販売手数料（税込）</td><td>${yen(-c.fee)}</td></tr>
    <tr><td>FBA配送手数料</td><td>${yen(-c.fba)}</td></tr>
    <tr><td>納品送料など</td><td>${yen(-c.inbound)}</td></tr>
    <tr><td><b>見込み利益</b></td><td><b class="${sign(c.profit)}">${yen(c.profit)}</b></td></tr>
    <tr><td>楽天ポイント（利益に含めない）</td><td>${c.points.toLocaleString("ja-JP")}pt</td></tr></table>`;

  const TAG = { ok: ["good", "候補"], check: ["warn", "要確認：別の商品かもしれません"], no: ["dim", "見送り"] };

  function rowCard(r) {
    if (r.error || !r.calc) {
      return `<div class="card"><h3>${esc(r.name)}</h3><p class="${r.error ? "err" : "dim"}">${esc(r.error || "楽天に在庫のある新品が見つかりませんでした")}</p></div>`;
    }
    const url = /^https:\/\/([\w-]+\.)*rakuten\.co\.jp\//.test(r.buy.url) ? r.buy.url : "";
    const amazon = r.asin ? `https://www.amazon.co.jp/dp/${encodeURIComponent(r.asin)}` : `https://www.amazon.co.jp/s?k=${encodeURIComponent(r.jan)}`;
    return `<div class="card">
      <div class="head"><span class="tag ${TAG[r.judge][0]}">${TAG[r.judge][1]}</span><span class="big ${sign(r.calc.profit)}">${yen(r.calc.profit)}</span></div>
      <h3>${esc(r.name)}</h3>
      <p>楽天 ${yen(r.calc.cost)} → Amazon ${yen(r.sell.price)}　<span class="dim">利益率 ${r.calc.roi}%</span></p>
      <p class="dim">Amazon価格：${r.sell.source === "keepa" ? "Keepa" : "手入力"}（${day(r.sell.at)}）${r.sell.drops30 == null ? "" : `・30日間のランキング上昇 ${r.sell.drops30}回`}</p>
      <details><summary>内訳と仕入れ先</summary>
        <p class="dim">${esc(r.buy.shop)}：${esc(r.buy.name)}</p>${breakdown(r.calc, r.buy)}
        ${server ? `<div class="row">${url ? `<a class="btn" href="${esc(url)}" target="_blank" rel="noopener">楽天で見る</a>` : ""}<a class="btn" href="${amazon}" target="_blank" rel="noopener">Amazonで見る</a></div>` : ""}
      </details></div>`;
  }

  function render() {
    $("demo").hidden = !!server;
    const { result, watch, tests, settings } = state;
    const order = { ok: 0, check: 1, no: 2 };
    const rows = [...(result?.rows ?? [])].sort((a, b) => (order[a.judge] ?? 3) - (order[b.judge] ?? 3) || (b.calc?.profit ?? 0) - (a.calc?.profit ?? 0));
    $("scanInfo").textContent = result ? `最終：${day(result.at)}・${rows.length}商品中、候補${rows.filter(r => r.judge === "ok").length}件${result.keepaError ? "・" + result.keepaError : ""}` : "まだ調べていません。「商品」で登録してから始めてください。";
    $("rows").innerHTML = rows.map(rowCard).join("");

    $("items").innerHTML = watch.map((w, i) => {
      const old = !state.keepa && Date.now() - w.pricedAt > 7 * DAY;
      return `<div class="card"><h3>${esc(w.name || w.jan)}</h3>
        <p class="dim">JAN ${esc(w.jan)}・Amazon ${w.price ? yen(w.price) : "未入力"}・手数料 ${w.feeRate}%・FBA ${yen(w.fba)}</p>
        ${old ? `<p class="warn">Amazonの価格を7日以上確かめていません</p>` : ""}
        <div class="row"><button class="btn" data-edit="${i}">編集・価格更新</button><button class="btn" data-del="${i}">削除</button></div></div>`;
    }).join("") || `<p class="dim">まだ登録がありません。</p>`;

    const closed = tests.filter(t => t.closed), total = closed.reduce((a, t) => a + t.closed.profit, 0);
    $("testSum").innerHTML = `<h2>買ったつもりの成績</h2>
      <div class="big ${sign(total)}">${closed.length ? yen(total) : "結果待ち"}</div>
      <p>答え合わせ済み ${closed.length}件（黒字 ${closed.filter(t => t.closed.profit > 0).length}件）・待ち ${tests.length - closed.length}件</p>
      <p class="dim">候補が出た時点で1個買ったことにして、2週間後のAmazon価格で計算し直します。手入力の場合は、2週間たってから価格を確かめて保存してください。実際に売れたかどうかまでは分かりません。</p>`;
    $("tests").innerHTML = tests.map(t => `<div class="card"><h3>${esc(t.name)}</h3>
      <p class="dim">${day(t.at)} に記録・Amazon ${yen(t.sellPrice)}${t.closed ? ` → ${yen(t.closed.price)}` : ""}</p>
      <p>見込み ${yen(t.expect)}　${t.closed ? `結果 <b class="${sign(t.closed.profit)}">${yen(t.closed.profit)}</b>` : `<span class="dim">${day(t.at + 14 * DAY)} 以降に答え合わせ</span>`}</p></div>`).join("");

    for (const [k, v] of Object.entries(settings)) $("setForm").elements[k].value = v;
    calc();
  }

  function calc() {
    const f = $("calcForm").elements, n = k => Number(f[k].value) || 0;
    if (!n("buy") || !n("price")) { $("calcOut").innerHTML = `<p class="dim">楽天の価格とAmazonの販売価格を入れてください。</p>`; return; }
    const buy = { price: n("buy"), freeShip: f.free.checked, pointMult: n("mult") };
    const c = SedoriCalc.profit(buy, { price: n("price"), feeRate: n("feeRate"), fba: n("fba") }, state.settings);
    $("calcOut").innerHTML = `<div class="head"><h2>見込み利益</h2><span class="big ${sign(c.profit)}">${yen(c.profit)}</span></div><p class="dim">利益率 ${c.roi}%</p>${breakdown(c, buy)}`;
  }

  function show(tab) {
    for (const b of document.querySelectorAll("nav button")) b.setAttribute("aria-selected", b.dataset.tab === tab);
    for (const s of document.querySelectorAll("main > section")) s.hidden = s.id !== tab;
    scrollTo(0, 0);
  }
  document.querySelector("nav").addEventListener("click", e => e.target.dataset.tab && show(e.target.dataset.tab));

  $("scan").addEventListener("click", e => run(e.target, "調べています…（最大1分ほど）", () => api("POST", "/scan")));
  $("calcForm").addEventListener("input", calc);
  $("calcForm").addEventListener("submit", e => e.preventDefault());

  $("itemForm").addEventListener("submit", async e => {
    e.preventDefault();
    const f = e.target, item = { ...Object.fromEntries(new FormData(f)), confirm: true };
    item.jan = item.jan.trim(); item.asin = item.asin.trim().toUpperCase();
    if (!SedoriCalc.validJan(item.jan)) return fail("JANコードがちがいます。バーコードの下の数字を確かめてください");
    if (item.asin && !/^[A-Z0-9]{10}$/.test(item.asin)) return fail("ASINは英数字10文字です");
    if (await run(e.submitter, "保存中…", () => api("POST", "/watch", [item, ...state.watch.filter(w => w.jan !== item.jan)]))) f.reset();
  });
  $("items").addEventListener("click", e => {
    const { edit, del } = e.target.dataset;
    if (edit != null) {
      for (const k of ["jan", "name", "price", "feeRate", "fba", "asin"]) $("itemForm").elements[k].value = state.watch[edit][k] || "";
      scrollTo(0, 0);
    } else if (del != null && confirm("この商品を削除しますか？")) {
      run(e.target, "削除中…", () => api("POST", "/watch", state.watch.filter((_, i) => i !== Number(del))));
    }
  });
  $("setForm").addEventListener("submit", e => {
    e.preventDefault();
    run(e.submitter, "保存中…", () => api("POST", "/settings", Object.fromEntries(new FormData(e.target))));
  });
  $("serverForm").addEventListener("submit", async e => {
    e.preventDefault();
    const f = e.target.elements, before = server;
    server = { url: f.url.value.trim().replace(/\/+$/, ""), pass: f.pass.value };
    if (await run(e.submitter, "接続中…", () => api("GET", "/state"))) {
      localStorage.setItem("sedori-server", JSON.stringify(server));
      show("watch");
    } else server = before;
  });
  $("copy").addEventListener("click", async () => {
    try {
      const parts = await Promise.all(["calc.js", "worker/worker.js"].map(async p => {
        const r = await fetch(p); if (!r.ok) throw new Error(); return r.text();
      }));
      await navigator.clipboard.writeText(parts.join("\n"));
      $("copyMsg").textContent = "コピーしました。CloudflareのWorkerに貼り付けてください。";
    } catch { $("copyMsg").textContent = "コピーできませんでした。もう一度押してください。"; }
  });

  if (server) {
    $("serverForm").elements.url.value = server.url; $("serverForm").elements.pass.value = server.pass;
    state = { settings: SedoriCalc.settings({}), watch: [], tests: [], result: null, keepa: false };
    run($("scan"), "読み込み中…", () => api("GET", "/state"));
  }
  render();
})();
