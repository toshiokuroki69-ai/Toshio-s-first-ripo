#!/usr/bin/env python3
"""Collect the final 3連単 odds of one day's races from the official site, slowly.

Run once a night after the last race. It reads the day's program to know which races were held, then
opens each race's 3連単 odds page once, waiting --wait seconds between pages (about 140 pages a day),
and saves the 120 odds per race to kyotei/odds-history/YYYYMMDD.json for the backtest.

Usage: python3 kyotei/tools/collect_odds.py [--date 2026-12-01] [--wait 5]
       (default date: today in JST; also fills in yesterday if that day is missing)
"""
import argparse
import datetime as dt
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_data as bd  # noqa: E402

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "odds-history")
UA = "Mozilla/5.0 (compatible; personal kyotei odds collector, one page every few seconds)"
CELL = re.compile(r'class="oddsPoint[^"]*"[^>]*>([^<]*)<')


def fetch_page(url):
    for i in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read().decode("utf-8", "replace")
        except (urllib.error.URLError, OSError):
            time.sleep(10 * (i + 1))
    return None


def collect(day, wait):
    path = os.path.join(OUT, f"{day:%Y%m%d}.json")
    done = {}
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            done = json.load(f).get("races", {})
    raw = bd.get_day_file("B", day, None)
    if raw is None:
        print(f"{day}: no program", file=sys.stderr)
        return 0
    races = [(v["code"], r["no"]) for v in bd.parse_program(raw) for r in v["races"]]
    todo = [(v, n) for v, n in races if f"{v}-{n}" not in done]
    print(f"{day}: {len(races)} races, {len(todo)} to fetch", file=sys.stderr)
    for k, (v, n) in enumerate(todo):
        if k:
            time.sleep(wait)
        html = fetch_page(f"https://www.boatrace.jp/owpc/pc/race/odds3t?rno={n}&jcd={v}&hd={day:%Y%m%d}")
        if not html:
            continue
        cells = [c.strip() for c in CELL.findall(html)]
        if len(cells) != 120:
            continue  # cancelled race, or odds not shown
        # same order as the page: row by row, columns = 1着 1..6 (see model.js / odds-worker.js)
        done[f"{v}-{n}"] = [float(re.sub(r"[^0-9.]", "", c) or 0) for c in cells]
    os.makedirs(OUT, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump({"date": day.isoformat(), "order": "row-major, columns = 1着 1..6", "races": done},
                  f, separators=(",", ":"))
    print(f"{day}: saved {len(done)} races", file=sys.stderr)
    return len(done)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--date", help="YYYY-MM-DD (default: today in JST, plus yesterday if missing)")
    ap.add_argument("--wait", type=float, default=5.0, help="seconds between pages")
    a = ap.parse_args()
    if a.date:
        days = [dt.date.fromisoformat(a.date)]
    else:
        today = dt.datetime.now(bd.JST).date()
        y = today - dt.timedelta(days=1)
        days = ([y] if not os.path.exists(os.path.join(OUT, f"{y:%Y%m%d}.json")) else []) + [today]
    for d in days:
        collect(d, a.wait)


if __name__ == "__main__":
    main()
