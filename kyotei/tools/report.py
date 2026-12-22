#!/usr/bin/env python3
"""Weekly / monthly 「買い」-only report from the collected final odds.

  python3 kyotei/tools/report.py --kind week  [--end 2026-12-06]   # the 7 days ending --end (Mon–Sun)
  python3 kyotei/tools/report.py --kind month [--end 2026-12-31]   # the month of --end, up to --end
  python3 kyotei/tools/report.py --kind tune                         # re-tune the app's buying settings now
  python3 kyotei/tools/report.py --auto                              # what the nightly workflow runs

--auto looks at the race day that just finished (JST, counting runs after midnight as the previous
day) and makes a week report on Sundays and, on the last day of the month, a month report plus a
re-tuning of the app's buying settings (kyotei/data/settings.json, see tune.js).
Reports go to kyotei/data/reports/ and are listed in reports/index.json for the app.
"""
import argparse
import datetime as dt
import json
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
RDIR = os.path.join(ROOT, "data", "reports")
JST = dt.timezone(dt.timedelta(hours=9))
POINTS = [3, 4, 6, 8, 10]
THS = [1.0, 1.2, 1.5, 2.0]


def make(kind, end, cache):
    start = end - dt.timedelta(days=6) if kind == "week" else end.replace(day=1)
    with tempfile.TemporaryDirectory() as tmp:
        bt, out = os.path.join(tmp, "bt.json"), os.path.join(tmp, "out.json")
        subprocess.run([sys.executable, os.path.join(HERE, "backtest_data.py"), "--start", start.isoformat(),
                        "--end", end.isoformat(), "--cache", cache, "--out", bt], check=True)
        subprocess.run(["node", os.path.join(HERE, "backtest.js"), bt, "--split", start.isoformat(), "--defaults",
                        "--json", out], check=True, stdout=subprocess.DEVNULL)
        with open(out, encoding="utf-8") as f:
            o = json.load(f)
    value = [v for v in o.get("value", []) if v["n"] in POINTS and v["th"] in THS]
    # reference: same races (those with odds), top N without looking at odds
    plain = [{"n": r["n"], "races": r["races"], "hit": r["hit"], "cost": r["cost"], "ret": r["ret"], "roi": round(r["roi"], 4)}
             for r in o.get("plainWithOdds", []) if r["n"] in POINTS]
    rep = {
        "kind": kind, "start": start.isoformat(), "end": end.isoformat(),
        "label": f"{start.month}/{start.day}〜{end.month}/{end.day}" if kind == "week" else f"{end.year}年{end.month}月",
        "races": o["nTest"], "racesWithOdds": value[0]["races"] if value else 0,
        "weight": o["chosen"]["weight"], "venueK": o["chosen"]["venueK"],
        "value": [{k: (round(v[k], 4) if k == "roi" else v[k]) for k in ("n", "th", "raced", "bets", "hit", "cost", "ret", "roi")} for v in value],
        "plain": plain,
        "made": dt.datetime.now(JST).strftime("%Y-%m-%d %H:%M"),
    }
    os.makedirs(RDIR, exist_ok=True)
    name = f"{kind}-{start:%Y%m%d}.json"
    idx_path = os.path.join(RDIR, "index.json")
    idx = {"reports": []}
    if os.path.exists(idx_path):
        with open(idx_path, encoding="utf-8") as f:
            idx = json.load(f)
    with open(os.path.join(RDIR, name), "w", encoding="utf-8") as f:
        json.dump(rep, f, ensure_ascii=False, separators=(",", ":"))
    idx["reports"] = [r for r in idx["reports"] if r["file"] != name]
    st = {}
    sp = os.path.join(ROOT, "data", "settings.json")
    if os.path.exists(sp):
        with open(sp, encoding="utf-8") as f:
            st = json.load(f)
    rep["setting"] = {"points": st.get("points", 6), "evTh": st.get("evTh", 1.2)}
    best = next((v for v in rep["value"] if v["n"] == rep["setting"]["points"] and v["th"] == rep["setting"]["evTh"]), None) \
        or next((v for v in rep["value"] if v["n"] == 6 and v["th"] == 1.2), None)
    idx["reports"].append({"file": name, "kind": kind, "label": rep["label"], "end": rep["end"],
                           "roi": best["roi"] if best else None, "hit": best["hit"] if best else None})
    idx["reports"].sort(key=lambda r: (r["end"], r["kind"]), reverse=True)
    with open(idx_path, "w", encoding="utf-8") as f:
        json.dump(idx, f, ensure_ascii=False, separators=(",", ":"))
    print(f"{kind} report {rep['label']}: {rep['racesWithOdds']} races with odds, setting = {best['roi'] if best else None}",
          file=sys.stderr)


def tune(cache):
    """Re-tune the app's buying settings on every day with collected odds (see tune.js)."""
    odds_dir = os.path.join(ROOT, "odds-history")
    days = sorted(f[:8] for f in os.listdir(odds_dir) if f.endswith(".json")) if os.path.isdir(odds_dir) else []
    if not days:
        return
    start, end = (dt.date(int(d[:4]), int(d[4:6]), int(d[6:])) for d in (days[0], days[-1]))
    with tempfile.TemporaryDirectory() as tmp:
        bt = os.path.join(tmp, "bt.json")
        subprocess.run([sys.executable, os.path.join(HERE, "backtest_data.py"), "--start", start.isoformat(),
                        "--end", end.isoformat(), "--cache", cache, "--out", bt], check=True)
        subprocess.run(["node", os.path.join(HERE, "tune.js"), bt, os.path.join(ROOT, "data", "settings.json")], check=True)


def have_report(kind, start):
    path = os.path.join(RDIR, f"{kind}-{start:%Y%m%d}.json")
    if not os.path.exists(path):
        return False
    with open(path, encoding="utf-8") as f:
        return json.load(f).get("racesWithOdds", 0) > 0


def odds_complete(start, end):
    """Report only once every day of the period has all its final odds (days are repaired newest first)."""
    for i in range((end - start).days + 1):
        path = os.path.join(ROOT, "odds-history", f"{start + dt.timedelta(days=i):%Y%m%d}.json")
        if not os.path.exists(path):
            return False
        with open(path, encoding="utf-8") as f:
            if not json.load(f).get("complete"):
                return False
    return True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--kind", choices=["week", "month", "tune"])
    ap.add_argument("--end")
    ap.add_argument("--auto", action="store_true")
    ap.add_argument("--cache", default=os.environ.get("KYOTEI_CACHE", ".kyotei-cache"))
    a = ap.parse_args()
    if a.auto:
        # scheduled runs can be hours late: look at the last few finished days and make any report that is due
        # but missing (or was made without data). A day is finished after 23:00 JST.
        now = dt.datetime.now(JST)
        last = now.date() if now.hour >= 23 else now.date() - dt.timedelta(days=1)
        for i in range(30, -1, -1):
            day = last - dt.timedelta(days=i)
            mon, first = day - dt.timedelta(days=6), day.replace(day=1)
            if day.weekday() == 6 and not have_report("week", mon) and odds_complete(mon, day):
                make("week", day, a.cache)
            if (day + dt.timedelta(days=1)).day == 1 and not have_report("month", first) and odds_complete(first, day):
                make("month", day, a.cache)
                tune(a.cache)
        return
    if a.kind == "tune":
        tune(a.cache)
        return
    end = dt.date.fromisoformat(a.end) if a.end else (dt.datetime.now(JST) - dt.timedelta(hours=6)).date()
    make(a.kind, end, a.cache)


if __name__ == "__main__":
    main()
