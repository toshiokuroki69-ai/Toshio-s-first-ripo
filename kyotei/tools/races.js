// Turns a backtest file (tools/backtest_data.py) into races with the same form values the app would fill in.
"use strict";
const fs = require("fs");
const path = require("path");
const M = require(path.join(__dirname, "..", "model.js"));

function loadRaces(file) {
  const d = JSON.parse(fs.readFileSync(file, "utf8"));
  return d.races.map(r => {
    const boats = r.boats.map((b, i) => {
      const row = d.racers[b.toban];
      const f = row ? M.racerFields(row, i + 1, d.local[b.toban]?.[r.venue], "x") : {};
      f.wr = b.wr; f.motor = b.motor;
      if (Number.isFinite(b.setsu)) f.setsu = b.setsu;
      if (Number.isFinite(b.tenji)) f.tenji = b.tenji;
      return f;
    });
    const odds = Array.isArray(r.odds) && r.odds.length === 120 ? Object.fromEntries(M.ODDS_ORDER.map((c, i) => [c, r.odds[i]])) : null;
    return { date: r.date, venue: r.venue, venueIn: d.venues[r.venue], tri: r.tri, pay: r.pay, tan: r.tan || {}, fuku: r.fuku || {}, odds, form: { boats, wind: r.wind, wave: r.wave } };
  });
}
module.exports = { M, loadRaces };
