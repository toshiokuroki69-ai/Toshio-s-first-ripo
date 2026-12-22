// せどりリサーチ — 利益の計算（画面とサーバーの両方で同じものを使う）
const SedoriCalc = (() => {
  const DEFAULTS = {
    shipIn: 700,     // 「送料別」の商品にかかる送料の見込み（円）
    inbound: 100,    // Amazon倉庫への納品送料など、1個あたり（円）
    drop: 5,         // 売れるまでの値下がりの見込み（%）
    pointRate: 1,    // 楽天の基本ポイント（%）。商品のポイント倍率を掛ける
    minProfit: 500,  // 候補にする最低利益（円、ポイント抜き）
    minRoi: 10,      // 候補にする最低利益率（%、仕入れ額に対して）
  };

  // 文字や空欄が混ざっても計算が壊れないよう、範囲外は標準の値に戻す
  function settings(s) {
    const out = {};
    for (const [k, d] of Object.entries(DEFAULTS)) {
      const raw = s ? s[k] : undefined;
      const v = raw === "" || raw == null ? NaN : Number(raw);
      out[k] = Number.isFinite(v) && v >= 0 && v <= 100000 ? v : d;
    }
    out.drop = Math.min(out.drop, 100);
    return out;
  }

  // buy: { price（税込）, freeShip, pointMult } / sell: { price, feeRate（%）, fba（円） }
  function profit(buy, sell, s) {
    const cost = Math.round(buy.price + (buy.freeShip ? 0 : s.shipIn));
    const price = Math.floor(sell.price * (1 - s.drop / 100));
    // 販売手数料は最低30円。表の料率は税抜きのことがあるので、消費税10%を足して厳しめに見る
    const fee = Math.ceil(Math.max(30, price * sell.feeRate / 100) * 1.1);
    const value = price - fee - sell.fba - s.inbound - cost;
    const points = Math.floor(buy.price / 1.1 * s.pointRate / 100) * (buy.pointMult || 1);
    return {
      cost, price, fee, fba: sell.fba, inbound: s.inbound,
      profit: Math.round(value), points,
      roi: cost > 0 ? Math.round(value / cost * 1000) / 10 : 0,
    };
  }

  // 利益に見えても、別商品（ケース・部品など）の疑いがあるものは分ける
  function judge(r, sellPrice, buyPrice, s) {
    if (r.profit < s.minProfit || r.roi < s.minRoi) return "no";
    return buyPrice < sellPrice * 0.4 ? "check" : "ok";
  }

  // JANコード（8桁・13桁）の検査数字を確かめる
  function validJan(jan) {
    if (!/^(\d{8}|\d{13})$/.test(jan)) return false;
    const d = [...jan].map(Number), c = d.pop();
    const sum = d.reverse().reduce((a, n, i) => a + n * (i % 2 ? 1 : 3), 0);
    return (10 - sum % 10) % 10 === c;
  }

  return { DEFAULTS, settings, profit, judge, validJan };
})();
if (typeof module !== "undefined") module.exports = SedoriCalc;
