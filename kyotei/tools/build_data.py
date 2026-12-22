#!/usr/bin/env python3
"""Build the data files the 逃がし率ナビ app reads, from official BOAT RACE open data.

Sources (published by BOAT RACE / mbrace):
  - 競走成績 (race results)   https://www1.mbrace.or.jp/od2/K/YYYYMM/kYYMMDD.lzh
  - 番組表   (race programs)  https://www1.mbrace.or.jp/od2/B/YYYYMM/bYYMMDD.lzh
  - ファン手帳 (racer period stats)  linked from https://www.boatrace.jp/owpc/pc/extra/data/download.html

Outputs (under kyotei/data/):
  racers.json               per-racer stats: 逃がし率, 2コース差し/まくり, コース別1着率, 勝率, 平均ST
  local.json                per-racer, per-venue (当地) 逃がし率 and 1コース1着率
  venues.json               per-venue 1コース1着率 (how strong the inside is at each venue)
  programs/YYYYMMDD.json    出走表 for one day (all venues)
  programs/index.json       list of available program dates

Usage:  python3 kyotei/tools/build_data.py [--days 365] [--local-days 1095] [--cache DIR]
Requires: pip install lhafile
"""
import argparse
import datetime as dt
import io
import json
import os
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.request

import lhafile

JST = dt.timezone(dt.timedelta(hours=9))
UA = "Mozilla/5.0 (compatible; kyotei-nigashi-navi data builder)"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data")

VENUES = {
    "01": "桐生", "02": "戸田", "03": "江戸川", "04": "平和島", "05": "多摩川", "06": "浜名湖",
    "07": "蒲郡", "08": "常滑", "09": "津", "10": "三国", "11": "びわこ", "12": "住之江",
    "13": "尼崎", "14": "鳴門", "15": "丸亀", "16": "児島", "17": "宮島", "18": "徳山",
    "19": "下関", "20": "若松", "21": "芦屋", "22": "福岡", "23": "唐津", "24": "大村",
}


# ---------------------------------------------------------------- download
def fetch(url, retries=3):
    for i in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            if i == retries - 1:
                raise
        except (urllib.error.URLError, OSError):  # includes timeouts and connection resets
            if i == retries - 1:
                raise
        time.sleep(2 * (i + 1))
    return None


def lzh_text(data):
    """Return the decoded text of the single file inside an LZH archive."""
    arc = lhafile.LhaFile(io.BytesIO(data))
    name = arc.infolist()[0].filename
    return arc.read(name)


def get_day_file(kind, day, cache):
    """kind: 'K' (results) or 'B' (programs). Returns raw bytes (cp932) or None."""
    ymd = day.strftime("%y%m%d")
    path = os.path.join(cache, f"{kind.lower()}{ymd}.lzh") if cache else None
    if path and os.path.exists(path):
        with open(path, "rb") as f:
            data = f.read()
    else:
        url = f"https://www1.mbrace.or.jp/od2/{kind}/{day:%Y%m}/{kind.lower()}{ymd}.lzh"
        try:
            data = fetch(url, retries=4)
        except OSError as e:  # skip a day that keeps failing rather than abort the whole build
            print(f"skip {url}: {e}", file=sys.stderr)
            return None
        time.sleep(0.3)
        if data is None or b"-lh" not in data[:16]:
            return None
        # results for past days never change, so they are safe to cache; programs may be re-issued
        if path and kind == "K" and day < dt.datetime.now(JST).date():
            with open(path, "wb") as f:
                f.write(data)
    return lzh_text(data)


# ---------------------------------------------------------------- 競走成績 (K)
RACE_HEAD = re.compile(r"^\s+(\d{1,2})R\s{2,}.*H\d+m")
ENTRY = re.compile(r"^  (..)  ([1-6]) (\d{4}) (.{8})(.*)$")


def clean_name(s):
    # "吉　川　　勇　作" → "吉川 勇作" (a double space separates family and given names)
    s = s.strip().replace("\u3000\u3000", " ").replace("\u3000", "")
    return re.sub(r" +", " ", s).strip()


def parse_results(raw):
    """Yield races: dict(venue, no, kimarite, entries=[dict(toban,name,boat,course,rank,st)])."""
    text = raw.decode("cp932", errors="replace").replace("\r", "")
    venue = None
    race = None
    for line in text.split("\n"):
        m = re.match(r"^(\d{2})KBGN", line)
        if m:
            venue = m.group(1)
            continue
        m = RACE_HEAD.match(line)
        if m:
            if race:
                yield race
            race = {"venue": venue, "no": int(m.group(1)), "kimarite": "", "entries": []}
            continue
        if race is None:
            continue
        if "ﾚｰｽﾀｲﾑ" in line:
            race["kimarite"] = line.split("ﾚｰｽﾀｲﾑ")[-1].strip().replace("\u3000", "")
            continue
        m = ENTRY.match(line)
        if not m:
            continue
        rank_s, boat, toban, name, rest = m.groups()
        parts = rest.split()
        # rest: motor boat 展示 進入 ST time  (K/欠場 rows have 'K' / '.' instead)
        course = int(parts[3]) if len(parts) > 4 and parts[3].isdigit() else None
        st = None
        if len(parts) > 4 and re.fullmatch(r"\d?\.\d\d", parts[4]):
            st = float(parts[4])
        rank_s = rank_s.strip()
        rank = int(rank_s) if rank_s.isdigit() else None
        race["entries"].append({"toban": toban, "name": clean_name(name), "boat": int(boat),
                                "course": course, "rank": rank, "st": st})
    if race:
        yield race


class Agg:
    def __init__(self):
        self.r = {}
        self.venue = {}  # venue code → [1コース走数, 1コース1着数] (national window)

    def get(self, toban, name):
        a = self.r.get(toban)
        if a is None:
            a = self.r[toban] = {"name": name, "n": [0] * 7, "w": [0] * 7,
                                 "nig_n": 0, "nig": 0, "sashi": 0, "makuri": 0,
                                 "st_sum": 0.0, "st_n": 0, "loc": {}}
        return a

    def add_race(self, race, national=True):
        """national=False: only count the per-venue (当地) figures (used for the longer 当地 window)."""
        ents = race["entries"]
        winner = next((e for e in ents if e["rank"] == 1), None)
        c1 = next((e for e in ents if e["course"] == 1), None)
        if national and winner is not None and c1 is not None and race["venue"]:
            v = self.venue.setdefault(race["venue"], [0, 0])
            v[0] += 1
            v[1] += c1["rank"] == 1
        for e in ents:
            a = self.get(e["toban"], e["name"])
            c = e["course"]
            if national:
                if e["st"] is not None:
                    a["st_sum"] += e["st"]
                    a["st_n"] += 1
                if c:
                    a["n"][c] += 1
                    if e["rank"] == 1:
                        a["w"][c] += 1
            if not c:
                continue
            if c in (1, 2) and winner is not None and race["venue"]:
                # 当地: [2コース走数, 逃がし数, 1コース走数, 1コース1着数]
                loc = a["loc"].setdefault(race["venue"], [0, 0, 0, 0])
                if c == 2:
                    loc[0] += 1
                    if c1 is not None and c1["rank"] == 1:
                        loc[1] += 1
                else:
                    loc[2] += 1
                    if e["rank"] == 1:
                        loc[3] += 1
            if national and c == 2 and winner is not None:
                a["nig_n"] += 1
                if c1 is not None and c1["rank"] == 1:
                    a["nig"] += 1
                if e["rank"] == 1:
                    k = race["kimarite"]
                    if k.startswith("差し"):
                        a["sashi"] += 1
                    elif k.startswith("まくり"):
                        a["makuri"] += 1


# ---------------------------------------------------------------- ファン手帳
def fan_urls():
    """Fan handbook archives, newest first (the newest listed one may not be published yet)."""
    html = fetch("https://www.boatrace.jp/owpc/pc/extra/data/download.html").decode("utf-8", "replace")
    names = sorted(set(re.findall(r"/static_extra/pc_static/download/data/kibetsu/fan(\d{4})\.lzh", html)), reverse=True)
    return [f"https://www.boatrace.jp/static_extra/pc_static/download/data/kibetsu/fan{n}.lzh" for n in names]


def parse_fan(raw):
    out = {}
    for line in raw.split(b"\r\n"):
        if len(line) < 82 or not line[:4].isdigit():
            continue
        toban = line[:4].decode()
        name = clean_name(line[4:20].decode("cp932", "replace"))
        kyu = line[39:41].decode("ascii", "replace").strip()
        try:
            wr = int(line[58:62]) / 100
            st = int(line[79:82]) / 100
        except ValueError:
            continue
        out[toban] = {"name": name, "kyu": kyu, "wr": wr, "st": st or None}
    return out


# ---------------------------------------------------------------- 番組表 (B)
B_ROW = re.compile(
    r"^([1-6]) (\d{4})(.{4})(\d{2})(.{2})(\d{2})([AB][12]) +(\d+\.\d\d) +(\d+\.\d\d) +(\d+\.\d\d) +(\d+\.\d\d)"
    r" +(\d+) +(\d+\.\d\d) *(\d+) +(\d+\.\d\d)")


def setsu_average(line, m):
    """Average finish in this meeting so far (今節成績: 12 columns after the boat's 2率), from 2 runs up."""
    runs = [int(c) for c in line[m.end():m.end() + 13] if c in "123456"]
    return round(sum(runs) / len(runs), 2) if len(runs) >= 2 else None


def parse_program(raw):
    text = raw.decode("cp932", errors="replace").replace("\r", "")
    venues = []
    v = None
    race = None
    title_next = False
    for line in text.split("\n"):
        m = re.match(r"^(\d{2})BBGN", line)
        if m:
            v = {"code": m.group(1), "name": VENUES.get(m.group(1), m.group(1)), "title": "", "races": []}
            venues.append(v)
            race = None
            title_next = False
            continue
        if v is None:
            continue
        if "＊＊＊　番組表　＊＊＊" in line:
            title_next = True
            continue
        n = unicodedata.normalize("NFKC", line)
        if title_next and n.strip():
            v["title"] = n.strip()
            title_next = False
            continue
        m = re.match(r"^\s*(\d{1,2})R\s+(.*?)\s+H\d+m\s*(?:電話投票締切予定(\d\d:\d\d))?", n)
        if m:
            race = {"no": int(m.group(1)), "name": m.group(2).strip(), "deadline": m.group(3) or "", "boats": []}
            v["races"].append(race)
            continue
        m = B_ROW.match(line)
        if m and race is not None:
            g = m.groups()
            race["boats"].append({
                "boat": int(g[0]), "toban": g[1], "name": g[2].replace("\u3000", ""), "kyu": g[6],
                "wr": float(g[7]), "motorNo": int(g[11]), "motor2": float(g[12]),
                "setsu": setsu_average(line, m),
            })
    for v in venues:
        v["races"] = [r for r in v["races"] if len(r["boats"]) == 6]
    return [v for v in venues if v["races"]]


# ---------------------------------------------------------------- main
def write_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=365, help="how many past days of results to aggregate")
    ap.add_argument("--local-days", type=int, default=1095, help="window for the per-venue (当地) figures")
    ap.add_argument("--cache", default=os.environ.get("KYOTEI_CACHE", ""), help="directory to cache result archives")
    ap.add_argument("--keep-programs", type=int, default=4, help="how many program days to keep")
    args = ap.parse_args()
    if args.cache:
        os.makedirs(args.cache, exist_ok=True)

    today = dt.datetime.now(JST).date()

    # 1) results → per-racer course stats
    agg = Agg()
    first = last = None
    span = max(args.days, args.local_days)
    offsets = list(range(span, 0, -1))
    days = [today - dt.timedelta(days=i) for i in offsets]
    # download in parallel (a few at a time) and parse in date order
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=6) as pool:
        for i, day, raw in zip(offsets, days, pool.map(lambda d: get_day_file("K", d, args.cache), days)):
            if raw is None:
                continue
            national = i <= args.days
            for race in parse_results(raw):
                agg.add_race(race, national)
            if national:
                first = first or day
                last = day
            if i % 60 == 0:
                print(f"results up to {day}: {len(agg.r)} racers", file=sys.stderr)

    # 2) fan handbook → official 勝率 / 平均ST / 級
    fan = {}
    fan_period = ""
    for fan_url in fan_urls()[:3]:
        data = fetch(fan_url)
        if data and b"-lh" in data[:16]:
            fan = parse_fan(lzh_text(data))
            fan_period = re.search(r"fan(\d{4})", fan_url).group(1)
            break

    racers = {}
    active = {t for t, a in agg.r.items() if sum(a["n"])}
    for toban in active | set(fan):
        a = agg.r.get(toban)
        f = fan.get(toban, {})
        # the model is fitted on last year's average start timing, so prefer that over the handbook's
        st = round(a["st_sum"] / a["st_n"], 2) if a and a["st_n"] >= 10 else f.get("st")
        row = [f.get("name") or a["name"], f.get("kyu", ""), f.get("wr"), st]
        if a:
            row += [a["nig_n"], a["nig"], a["sashi"], a["makuri"]]
            for c in range(1, 7):
                row += [a["n"][c], a["w"][c]]
        else:
            row += [0] * 16
        racers[toban] = row

    write_json(os.path.join(OUT, "racers.json"), {
        "updated": dt.datetime.now(JST).strftime("%Y-%m-%d %H:%M"),
        "period": f"{first}〜{last}" if first else "",
        "fan": fan_period,
        "fields": ["name", "kyu", "wr", "st", "c2_n", "nigashi", "c2_sashi", "c2_makuri",
                   "c1_n", "c1_w", "c2_n_all", "c2_w", "c3_n", "c3_w", "c4_n", "c4_w", "c5_n", "c5_w", "c6_n", "c6_w"],
        "racers": racers,
    })
    write_json(os.path.join(OUT, "venues.json"), {
        "fields": ["c1_n", "c1_w", "in_pct"],
        "venues": {k: [n, w, round(w / n * 100, 1)] for k, (n, w) in sorted(agg.venue.items()) if n},
    })
    write_json(os.path.join(OUT, "local.json"), {
        "fields": ["c2_n", "nigashi", "c1_n", "c1_w"],
        "days": args.local_days,
        "racers": {t: a["loc"] for t, a in agg.r.items() if a["loc"] and t in racers},
    })
    print(f"racers.json: {len(racers)} racers ({first}〜{last}, fan{fan_period})", file=sys.stderr)

    # 3) programs for today and tomorrow
    pdir = os.path.join(OUT, "programs")
    for day in (today, today + dt.timedelta(days=1)):
        raw = get_day_file("B", day, None)
        if raw is None:
            continue
        venues = parse_program(raw)
        if venues:
            write_json(os.path.join(pdir, f"{day:%Y%m%d}.json"), {"date": f"{day:%Y-%m-%d}", "venues": venues})
            print(f"programs {day}: {len(venues)} venues", file=sys.stderr)
    days = sorted(fn[:8] for fn in os.listdir(pdir) if re.fullmatch(r"\d{8}\.json", fn)) if os.path.isdir(pdir) else []
    for old in days[:-args.keep_programs]:
        os.remove(os.path.join(pdir, f"{old}.json"))
    days = days[-args.keep_programs:]
    write_json(os.path.join(pdir, "index.json"), {"dates": days[::-1]})


if __name__ == "__main__":
    main()
