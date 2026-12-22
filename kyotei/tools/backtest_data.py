#!/usr/bin/env python3
"""Prepare a leak-free backtest set for tools/backtest.js.

Racer / venue statistics are built only from results BEFORE --start, exactly like build_data.py does
for the live app. Test races (--start .. --end) carry the program (勝率・モーター), the exhibition times
and the official 3連単 result and payout.

Usage: python3 kyotei/tools/backtest_data.py --start 2026-09-01 --end 2026-11-30 --cache DIR --out FILE
"""
import argparse
import datetime as dt
import json
import os
import re
import sys
import unicodedata
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_data as bd  # noqa: E402


def parse_extra(raw):
    """Per race: exhibition times, actual courses, 3連単 result and payout, 欠場 flag."""
    text = raw.decode("cp932", errors="replace").replace("\r", "")
    out, venue, cur = {}, None, None
    for line in text.split("\n"):
        m = re.match(r"^(\d{2})KBGN", line)
        if m:
            venue = m.group(1)
            continue
        m = bd.RACE_HEAD.match(line)
        if m:
            cur = {"tenji": {}, "course": {}, "tri": None, "pay": None, "absent": False, "wind": None, "wave": None}
            w = re.search(r"風\s+\S+\s+(\d+)m\s+波\s+(\d+)cm", unicodedata.normalize("NFKC", line))
            if w:
                cur["wind"], cur["wave"] = int(w.group(1)), int(w.group(2))
            out[(venue, int(m.group(1)))] = cur
            continue
        if cur is None:
            continue
        m = bd.ENTRY.match(line)
        if m:
            boat = int(m.group(2))
            parts = m.group(5).split()
            if len(parts) > 3 and re.fullmatch(r"\d\.\d\d", parts[2]):
                cur["tenji"][boat] = float(parts[2])
            if len(parts) > 3 and parts[3].isdigit():
                cur["course"][boat] = int(parts[3])
            else:
                cur["absent"] = True
            continue
        m = re.match(r"^\s+(単勝|複勝)\s+(.*)$", line)
        if m:
            cur["tan" if m.group(1) == "単勝" else "fuku"] = {
                int(b): int(p) for b, p in re.findall(r"(?<!\S)([1-6])\s+(\d+)", m.group(2))}
            continue
        m = re.match(r"^\s+３連単\s+(\d-\d-\d)\s+(\d+)", line)
        if m and cur["tri"] is None:
            cur["tri"], cur["pay"] = m.group(1), int(m.group(2))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--start", required=True)
    ap.add_argument("--end", required=True)
    ap.add_argument("--train-days", type=int, default=365)
    ap.add_argument("--local-days", type=int, default=1095)
    ap.add_argument("--cache", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--odds-dir", default=os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "odds-history"),
                    help="collected final odds (tools/collect_odds.py); attached to races when present")
    a = ap.parse_args()
    start = dt.date.fromisoformat(a.start)
    end = dt.date.fromisoformat(a.end)
    os.makedirs(a.cache, exist_ok=True)

    # 1) statistics from before the test period only
    agg = bd.Agg()
    span = max(a.train_days, a.local_days)
    offsets = list(range(span, 0, -1))
    days = [start - dt.timedelta(days=i) for i in offsets]
    with ThreadPoolExecutor(max_workers=6) as pool:
        for i, day, raw in zip(offsets, days, pool.map(lambda d: bd.get_day_file("K", d, a.cache), days)):
            if raw is None:
                continue
            for race in bd.parse_results(raw):
                agg.add_race(race, i <= a.train_days)
    racers = {}
    for t, r in agg.r.items():
        if not sum(r["n"]):
            continue
        st = round(r["st_sum"] / r["st_n"], 2) if r["st_n"] else None
        row = [r["name"], "", None, st, r["nig_n"], r["nig"], r["sashi"], r["makuri"]]
        for c in range(1, 7):
            row += [r["n"][c], r["w"][c]]
        racers[t] = row
    local = {t: r["loc"] for t, r in agg.r.items() if r["loc"] and t in racers}
    venues = {k: round(w / n * 100, 1) for k, (n, w) in agg.venue.items() if n}
    print(f"stats: {len(racers)} racers, {len(venues)} venues (before {start})", file=sys.stderr)

    # 2) test races
    tdays = [start + dt.timedelta(days=i) for i in range((end - start).days + 1)]

    def load(day):
        b = bd.get_day_file("B", day, None)
        k = bd.get_day_file("K", day, a.cache)
        return day, b, k

    races, skipped = [], {"no_result": 0, "absent": 0, "no_payout": 0}
    with ThreadPoolExecutor(max_workers=6) as pool:
        for day, braw, kraw in pool.map(load, tdays):
            if braw is None or kraw is None:
                continue
            extra = parse_extra(kraw)
            odds_path = os.path.join(a.odds_dir, f"{day:%Y%m%d}.json")
            day_odds = {}
            if os.path.exists(odds_path):
                with open(odds_path, encoding="utf-8") as f:
                    od = json.load(f)
                day_odds = od.get("races", {}) if od.get("final") else {}  # only odds saved after the day ended
            for v in bd.parse_program(braw):
                for r in v["races"]:
                    x = extra.get((v["code"], r["no"]))
                    if x is None:
                        skipped["no_result"] += 1
                        continue
                    if x["absent"]:
                        skipped["absent"] += 1
                        continue
                    if not x["tri"]:
                        skipped["no_payout"] += 1
                        continue
                    races.append({
                        "date": day.isoformat(), "venue": v["code"], "no": r["no"],
                        "boats": [{"toban": b["toban"], "wr": b["wr"], "motor": b["motor2"], "setsu": b["setsu"],
                                   "tenji": x["tenji"].get(b["boat"])} for b in r["boats"]],
                        "waku": all(x["course"].get(i) == i for i in range(1, 7)),
                        "wind": x["wind"], "wave": x["wave"],
                        "tri": x["tri"], "pay": x["pay"], "tan": x.get("tan", {}), "fuku": x.get("fuku", {}),
                        "odds": day_odds.get(f"{v['code']}-{r['no']}"),
                    })
    races.sort(key=lambda r: (r["date"], r["venue"], r["no"]))
    print(f"test races: {len(races)}  skipped: {skipped}", file=sys.stderr)
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump({"start": a.start, "end": a.end, "racers": racers, "local": local, "venues": venues, "races": races},
                  f, ensure_ascii=False)


if __name__ == "__main__":
    main()
