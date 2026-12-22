#!/usr/bin/env python3
"""Collect the final 3連単 odds of one day's races from the official site, slowly.

Run once a night after the last race. It reads the day's program to know which races were held, then
opens each race's 3連単 odds page once, waiting --wait seconds between pages (about 140 pages a day),
and saves the 120 odds per race to kyotei/odds-history/YYYYMMDD.json for the backtest.

Usage: python3 kyotei/tools/collect_odds.py [--date 2026-12-01] [--wait 5]
       (default: every day of the last two weeks whose races are over but whose final odds are missing,
        newest first, until --budget minutes are used up. Progress is saved as it goes, so a run that is
        cut short loses nothing and the next one continues. Scheduled runs can start hours late, so a run
        never saves a day before 23:00 JST of that day; days saved without the "final" mark are redone.)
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


def day_over(day, now):
    """True once all of the day's races are over (the last night races end before 23:00 JST)."""
    return now >= dt.datetime.combine(day, dt.time(23, 0), tzinfo=bd.JST)


def load_day(day):
    path = os.path.join(OUT, f"{day:%Y%m%d}.json")
    if not os.path.exists(path):
        return {}
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def save_day(day, races, done, complete):
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, f"{day:%Y%m%d}.json")
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        json.dump({"date": day.isoformat(), "final": True, "complete": complete, "expected": len(races),
                   "collected": dt.datetime.now(bd.JST).strftime("%Y-%m-%d %H:%M"),
                   "order": "row-major, columns = 1着 1..6", "races": done}, f, separators=(",", ":"))
    os.replace(path + ".tmp", path)


def collect(day, wait, deadline=None):
    """Fetch the final odds of every race of a finished day (refetching a day saved before it was over)."""
    now = dt.datetime.now(bd.JST)
    if not day_over(day, now):
        print(f"{day}: races are not over yet, skipped", file=sys.stderr)
        return 0
    old = load_day(day)
    done = old.get("races", {}) if old.get("final") else {}  # odds saved before the day ended are not final
    raw = bd.get_day_file("B", day, None)
    if raw is None:
        print(f"{day}: no program", file=sys.stderr)
        return 0
    races = [(v["code"], r["no"]) for v in bd.parse_program(raw) for r in v["races"]]
    todo = [(v, n) for v, n in races if f"{v}-{n}" not in done]
    print(f"{day}: {len(races)} races, {len(todo)} to fetch", file=sys.stderr)
    complete = True  # every page of the day was opened (cancelled races simply have no odds)
    for k, (v, n) in enumerate(todo):
        if deadline and time.monotonic() > deadline:
            complete = False
            break
        if k:
            time.sleep(wait)
        html = fetch_page(f"https://www.boatrace.jp/owpc/pc/race/odds3t?rno={n}&jcd={v}&hd={day:%Y%m%d}")
        if not html:
            complete = False
            continue
        cells = [c.strip() for c in CELL.findall(html)]
        if len(cells) == 120:
            # same order as the page: row by row, columns = 1着 1..6 (see model.js / odds-worker.js)
            done[f"{v}-{n}"] = [float(re.sub(r"[^0-9.]", "", c) or 0) for c in cells]
        if k % 20 == 19:
            save_day(day, races, done, False)
    save_day(day, races, done, complete)
    print(f"{day}: saved {len(done)} of {len(races)} races, complete={complete}", file=sys.stderr)
    return len(done)


def needs_work(day):
    return not load_day(day).get("complete")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--date", help="YYYY-MM-DD (default: every finished day of the last --days days that lacks final odds)")
    ap.add_argument("--days", type=int, default=30, help="how far back to repair missing or non-final days")
    ap.add_argument("--budget", type=float, default=50, help="stop starting new pages after this many minutes")
    ap.add_argument("--wait", type=float, default=5.0, help="seconds between pages")
    a = ap.parse_args()
    deadline = time.monotonic() + a.budget * 60
    if a.date:
        collect(dt.date.fromisoformat(a.date), a.wait, deadline)
        return
    now = dt.datetime.now(bd.JST)
    days = [now.date() - dt.timedelta(days=i) for i in range(a.days, -1, -1)]
    todo = [d for d in days if day_over(d, now) and needs_work(d)]
    todo.sort(reverse=True)  # newest first, so the latest day is never left behind
    print(f"days to collect: {[str(d) for d in todo]}", file=sys.stderr)
    for d in todo:
        if time.monotonic() > deadline:
            break
        collect(d, a.wait, deadline)


if __name__ == "__main__":
    main()
