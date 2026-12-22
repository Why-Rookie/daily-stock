# -*- coding: utf-8 -*-
"""
prices_all.py  ―  전체 상장 종목(기록/전체종목.json)의 최근 1년 종가를 받아 site/px/ 에 나눠 담습니다.

- 종목목록.txt·종목후보.txt 종목은 build_site.py 가 예상·뉴스까지 자세히 계산하므로 여기선 뺍니다.
- 나머지 종목은 가격과 그래프만 보여 주는 용도라, 가볍게 종가만 받습니다.
- 마지막 장 마감 가격을 아직 못 받은 시장(국내·미국)을 새로 받습니다. 예약이 늦게 돌아도 밀린 쪽을 받아요.
  둘 다 받아 두었으면 오후 3시 전에는 미국, 그 뒤에는 국내를 다시 받습니다.
  새로 받지 않는 쪽은 지난번 페이지(gh-pages)에 있던 것을 그대로 씁니다(없으면 같이 받음).
- 휴대폰은 아버님 목록에 있는 종목이 든 묶음 파일만 내려받습니다. 아버님이 고른 종목은 밖으로 보내지 않아요.

사용: python prices_all.py [kr|us|both|auto]   (지난 파일은 site_prev/px 에 있으면 씁니다)
"""

import json
import math
import os
import shutil
import sys
import time
import logging
import warnings
from datetime import datetime
from zoneinfo import ZoneInfo

import pandas as pd
import yfinance as yf

from build_site import read_list
from should_run import read_got, stale

logging.getLogger("yfinance").setLevel(logging.CRITICAL)
warnings.filterwarnings("ignore")

HERE = os.path.dirname(os.path.abspath(__file__))
UNI = os.path.join(HERE, "기록", "전체종목.json")
OUT = os.path.join(HERE, "site", "px")
PREV = os.path.join(HERE, "site_prev", "px")
NB = {"kr": 32, "us": 128}     # 묶음 수 (assets/core.js 의 S.pxBucket 과 같아야 함)
CHUNK = 200
BUDGET = {"kr": 8 * 60, "us": 16 * 60}   # 시장마다 받는 데 쓸 최대 시간(초)
KST = ZoneInfo("Asia/Seoul")


def bucket(code, n):
    h = 0
    for ch in code:
        h = (h * 31 + ord(ch)) % 1000003
    return h % n


def r(v, kr):
    if v is None or (isinstance(v, float) and (math.isnan(v) or math.isinf(v))):
        return None
    return int(round(v)) if kr else round(float(v), 4 if abs(v) < 1 else 2)


def fetch(market, rows):
    """{코드: (기호, 종가 Series)}"""
    kr = market == "kr"
    sym = {(x[0] + "." + x[2] if kr else x[0]): x[0] for x in rows}
    syms = list(sym)
    out, t0 = {}, time.time()
    for i in range(0, len(syms), CHUNK):
        if time.time() - t0 > BUDGET[market]:
            print(f"  시간이 다 돼서 {i}/{len(syms)}개까지만 받았어요", flush=True)
            break
        part = syms[i:i + CHUNK]
        for n in range(2):
            try:
                df = yf.download(part, period="1y", interval="1d", auto_adjust=False, group_by="column",
                                 threads=True, progress=False)
                close = df["Close"] if isinstance(df.columns, pd.MultiIndex) else df[["Close"]].rename(columns={"Close": part[0]})
                for s in close.columns:
                    c = close[s].dropna()
                    ix = pd.DatetimeIndex(c.index)
                    c.index = (ix.tz_localize(None) if ix.tz is not None else ix).normalize()
                    if len(c) >= 2:
                        out[sym[s]] = c
                break
            except Exception as e:
                print(f"  다시 시도 {i}: {e}", flush=True)
                time.sleep(10)
        print(f"  {market} {min(i + CHUNK, len(syms))}/{len(syms)} 받음, 가격 있는 종목 {len(out)}개", flush=True)
        time.sleep(1)
    return out


def write(market, got):
    kr = market == "kr"
    if not got:
        return 0
    idx = sorted(set().union(*[set(c.index) for c in got.values()]))
    idx = idx[-260:]
    days = [int(pd.Timestamp(d).strftime("%y%m%d")) for d in idx]
    files = {}
    for code, c in got.items():
        c = c[~c.index.duplicated(keep="last")].reindex(idx)
        files.setdefault(bucket(code, NB[market]), {})[code] = [r(v, kr) for v in c.tolist()]
    for b, s in files.items():
        with open(os.path.join(OUT, f"{market}-{b:03d}.json"), "w", encoding="utf-8") as f:
            json.dump({"dates": days, "s": s}, f, ensure_ascii=False, separators=(",", ":"))
    return len(got)


def main():
    want = (sys.argv[1] if len(sys.argv) > 1 else "auto").lower()
    if not os.path.exists(UNI):
        print("전체 종목 목록이 아직 없어요.")
        return
    with open(UNI, encoding="utf-8") as f:
        uni = json.load(f)
    core = {code.split(".")[0] for code, *_ in read_list()}
    os.makedirs(OUT, exist_ok=True)
    # 시장마다 마지막으로 받은 시각 (should_run.py 가 이걸 보고 밀린 가격이 있는지 정함)
    try:
        with open(os.path.join(PREV, "meta.json"), encoding="utf-8") as f:
            got_at = read_got(json.load(f))
    except (OSError, ValueError):
        got_at = {}
    now = datetime.now(KST)
    if want == "auto":
        wants = stale(now, got_at) or ["us" if now.hour < 15 else "kr"]
    else:
        wants = ["kr", "us"] if want == "both" else [want]
    meta = {"updated_kst": datetime.now(KST).isoformat(), "nb": NB, "list": uni.get("updated"), "count": {}}
    for market in ("kr", "us"):
        rows = [x for x in uni["rows"] if (x[2] in ("KS", "KQ")) == (market == "kr") and x[0] not in core]
        prev = [f for f in os.listdir(PREV) if f.startswith(market + "-")] if os.path.isdir(PREV) else []
        if market not in wants and prev:
            for f in prev:
                shutil.copy(os.path.join(PREV, f), os.path.join(OUT, f))
            print(f"{market}: 지난번 파일 {len(prev)}개 그대로 씀")
            meta["count"][market] = "prev"
            continue
        print(f"{market}: {len(rows)}개 종목 받기", flush=True)
        began = datetime.now(KST)
        got = fetch(market, rows)
        n = len(got)
        if n:
            got_at[market] = began
        # 이번에 못 받은 종목은 지난번 가격으로 채움
        keep = {x[0] for x in rows}
        for f in prev:
            try:
                with open(os.path.join(PREV, f), encoding="utf-8") as fh:
                    old = json.load(fh)
                idx = [pd.Timestamp(datetime.strptime(str(d).zfill(6), "%y%m%d")) for d in old["dates"]]
                for code, cl in old["s"].items():
                    if code in keep and code not in got:
                        s = pd.Series(cl, index=idx, dtype="float64").dropna()
                        if len(s) >= 2:
                            got[code] = s
            except Exception as e:
                print(f"  지난 파일 {f} 못 읽음: {e}")
        write(market, got)
        meta["count"][market] = n
        print(f"{market}: 가격 {n}/{len(rows)}개", flush=True)
    meta["got"] = {m: t.isoformat() for m, t in got_at.items()}
    with open(os.path.join(OUT, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False)
    # 화면에서 찾기용 전체 목록(코드, 이름, 시장, 종류)
    shutil.copy(UNI, os.path.join(HERE, "site", "all.json"))


if __name__ == "__main__":
    main()
