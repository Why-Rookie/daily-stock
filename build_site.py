# -*- coding: utf-8 -*-
"""
build_site.py  ―  아버님 휴대폰용 주가 앱의 자료(site/data.json)를 만듭니다.

- 종목목록.txt(처음 화면에 나오는 종목)와 종목후보.txt(휴대폰에서 더 고를 수 있는 종목)의
  주가를 야후 파이낸스에서 받고, 종목마다 최근 뉴스(구글 뉴스, 야후 파이낸스)를 모읍니다.
- 화면(큰 글씨 화면 index.html, 대시보드 dashboard.html)은 assets/ 폴더에 있고,
  휴대폰이 data.json 을 읽어서 그립니다. 종목 추가·삭제와 즐겨찾기는 휴대폰마다 저장됩니다.
- "한 달 뒤 예상"은 지난 5년 중 지금과 흐름이 비슷했던 날들이 한 달 뒤 어떻게 됐는지를
  세어 본 참고 숫자입니다. 앞날을 맞힌다는 보장은 없습니다.
- GitHub Actions 가 평일마다 이 파일을 실행하고, 결과를 GitHub Pages 에 올립니다.
"""

import json
import os
import re
import shutil
import sys
import time
import logging
import warnings
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
import yfinance as yf

logging.getLogger("yfinance").setLevel(logging.CRITICAL)
warnings.filterwarnings("ignore")

HERE = os.path.dirname(os.path.abspath(__file__))
LIST_FILE = os.path.join(HERE, "종목목록.txt")
MORE_FILE = os.path.join(HERE, "종목후보.txt")
OUT_DIR = os.path.join(HERE, "site")
PERIOD = "5y"             # 예상 계산에 쓸 기간
HORIZON = 20              # 예상 기간: 거래일 20일 ≈ 한 달
MIN_SAME = 40             # 비슷한 날이 이보다 적으면 전체 날로 계산
MOVER_PCT = 3             # 하루에 이만큼(%) 넘게 움직이면 "많이 움직임" 표시
TEST_DAYS = 500           # 맞힌 비율을 따져 볼 기간: 거래일 500일 ≈ 2년
SERIES_DAYS = 260         # 화면 그래프용으로 넘길 날 수(약 1년)
NEWS_KO = 10              # 종목마다 모을 국내 뉴스 수
NEWS_EN = 6               # 종목마다 모을 해외(영어) 뉴스 수
WORKERS = 6               # 한꺼번에 받을 종목 수
KST = ZoneInfo("Asia/Seoul")
WEEKDAY = "월화수목금토일"
UA = "Mozilla/5.0 (compatible; daily-stock-page/1.0)"


# ------------------------------------------------------------
# 종목 목록 읽기
# ------------------------------------------------------------
def read_file(path):
    items = []
    if not os.path.exists(path):
        return items
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            fav = line[0] in "*★"
            if fav:
                line = line[1:].strip()
            parts = line.split(None, 1)
            code = parts[0].strip().upper()
            name = parts[1].strip() if len(parts) > 1 else ""
            items.append((code, name, fav))
    return items


def read_list():
    """(코드, 이름, 미리 즐겨찾기, 처음 화면에 보임) 목록. 같은 코드는 한 번만."""
    out, seen = [], set()
    for default, path in ((True, LIST_FILE), (False, MORE_FILE)):
        for code, name, fav in read_file(path):
            key = code.split(".")[0]
            if key in seen:
                continue
            seen.add(key)
            out.append((code, name, fav, default))
    return out


# ------------------------------------------------------------
# 주가 받기
# ------------------------------------------------------------
def download(symbol, tries=3):
    """일별 주가와 부가 정보를 받습니다. 못 받으면 (빈 표, {})"""
    for n in range(tries):
        try:
            t = yf.Ticker(symbol)
            df = t.history(period=PERIOD, interval="1d", auto_adjust=False)
            meta = getattr(t, "history_metadata", None) or {}
            if df is not None and not df.empty:
                df = df[["Close", "Volume"]].dropna(subset=["Close"])
                tzname = meta.get("exchangeTimezoneName") or "UTC"
                df.index = df.index.tz_convert(tzname).tz_localize(None).normalize()
                df = df[~df.index.duplicated(keep="last")]
                df = add_latest(df, meta, tzname)
                return df, meta
        except Exception:
            pass
        time.sleep(3 * (n + 1))
    return pd.DataFrame(), {}


def to_datetime(v, tzname):
    """야후 시각 값(숫자 또는 날짜)을 그 거래소 시간대의 datetime 으로 바꿉니다."""
    if v is None:
        return None
    try:
        if isinstance(v, (int, float)):
            return datetime.fromtimestamp(int(v), ZoneInfo(tzname))
        ts = pd.Timestamp(v)
        if ts.tzinfo is None:
            ts = ts.tz_localize("UTC")
        return ts.tz_convert(tzname).to_pydatetime()
    except Exception:
        return None


def add_latest(df, meta, tzname):
    """야후가 마지막 날 종가를 아직 일봉에 안 넣었으면, 현재가 정보로 채웁니다."""
    price = meta.get("regularMarketPrice")
    when = to_datetime(meta.get("regularMarketTime"), tzname)
    if not price or when is None:
        return df
    day = pd.Timestamp(when.date())
    if df.empty or day > df.index[-1]:
        df.loc[day, ["Close", "Volume"]] = [float(price), float(meta.get("regularMarketVolume") or 0)]
    return df


def resolve(code):
    """적은 코드를 야후 기호로 바꿔 주가를 받습니다. (기호, 표, 부가정보)"""
    if re.fullmatch(r"\d{6}", code):
        # 코스피(.KS)·코스닥(.KQ) 둘 다 받아 보고, 최근 거래가 더 활발한 쪽을 씁니다
        best = (None, pd.DataFrame(), {}, None)
        for suffix in (".KS", ".KQ"):
            df, meta = download(code + suffix)
            if df.empty:
                continue
            score = (df.index[-1], df["Volume"].tail(20).sum())
            if best[0] is None or score > best[3]:
                best = (code + suffix, df, meta, score)
        return best[:3]
    df, meta = download(code)
    return (code if not df.empty else None), df, meta


def currency_of(symbol, meta):
    cur = (meta.get("currency") or "").upper()
    if cur:
        return cur
    if symbol.endswith((".KS", ".KQ")):
        return "KRW"
    return "USD"


def forecast(df):
    """
    흐름(state)을 세 가지로 나눕니다.
      - 최근 한 달 평균가(20일)보다 높은가
      - 최근 석 달 평균가(60일)보다 높은가
      - 지난 1주일(5일) 동안 올랐는가
    지금과 흐름이 같았던 지난날들이 20거래일 뒤 올랐는지 세어 '오를 가능성'으로 보여 줍니다.
    그리고 같은 방법을 지난 2년 동안 그날그날 써 봤다면 몇 번 맞혔을지도 따져 봅니다.
    """
    c = df["Close"].astype(float)
    ma20, ma60 = c.rolling(20).mean(), c.rolling(60).mean()
    r5 = c / c.shift(5) - 1
    fwd = c.shift(-HORIZON) / c - 1
    valid = ma60.notna() & r5.notna()
    state = ((c > ma20).astype(int) * 4 + (c > ma60).astype(int) * 2 + (r5 > 0).astype(int))
    state = state.where(valid)

    if not valid.iloc[-1]:
        return None
    cur_state = int(state.iloc[-1])
    hist = pd.DataFrame({"s": state, "f": fwd}).dropna()
    if len(hist) < 120:
        return None

    same = hist[hist["s"] == cur_state]
    used_all = len(same) < MIN_SAME
    pool = hist if used_all else same
    p_up = float((pool["f"] > 0).mean())
    q25, q50, q75 = (float(x) for x in pool["f"].quantile([0.25, 0.5, 0.75]))
    last = float(c.iloc[-1])

    # 지난 2년 동안 그날그날 써 봤다면? (그날까지 결과가 나온 날만 써서)
    s_arr = state.to_numpy()
    f_arr = fwd.to_numpy()
    n = len(c)
    cnt = np.zeros(8)
    upc = np.zeros(8)
    tot = up_tot = 0
    hits = tries = always_up_hits = 0
    start = max(0, n - HORIZON - TEST_DAYS)
    for i in range(n):
        j = i - HORIZON  # 오늘(i) 기준으로 결과가 이미 나온 날
        if j >= 0 and not np.isnan(s_arr[j]) and not np.isnan(f_arr[j]):
            k = int(s_arr[j])
            cnt[k] += 1
            upc[k] += f_arr[j] > 0
            tot += 1
            up_tot += f_arr[j] > 0
        if i < start or np.isnan(s_arr[i]) or np.isnan(f_arr[i]) or tot < 120:
            continue
        k = int(s_arr[i])
        p = upc[k] / cnt[k] if cnt[k] >= MIN_SAME else up_tot / tot
        went_up = f_arr[i] > 0
        hits += (p >= 0.5) == went_up
        always_up_hits += went_up
        tries += 1

    words = [
        "최근 한 달 평균가보다 " + ("높고" if cur_state & 4 else "낮고"),
        "석 달 평균가보다 " + ("높고" if cur_state & 2 else "낮고"),
        "지난 1주일 동안 " + ("올랐던" if cur_state & 1 else "내렸던"),
    ]
    return {
        "p_up": p_up,
        "n": int(len(pool)),
        "n_up": int((pool["f"] > 0).sum()),
        "used_all": used_all,
        "state_words": ", ".join(words) + " 때",
        "low": last * (1 + q25),
        "mid": last * (1 + q50),
        "high": last * (1 + q75),
        "hit_rate": (hits / tries) if tries else None,
        "always_up_rate": (always_up_hits / tries) if tries else None,
        "tries": tries,
    }


def change_since(c, days):
    if len(c) <= days:
        return None
    return (float(c.iloc[-1]) / float(c.iloc[-1 - days]) - 1) * 100


# ------------------------------------------------------------
# 뉴스 모으기
# ------------------------------------------------------------
def http_get(url, timeout=15):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def news_query(name, code):
    base = re.sub(r"\(.*?\)", "", name).strip() or code
    return f'"{base}" 주가'


def google_news(query, limit=NEWS_KO):
    """구글 뉴스(한국어) 검색 결과. 링크는 누르면 원래 기사로 넘어갑니다."""
    url = "https://news.google.com/rss/search?" + urllib.parse.urlencode(
        {"q": query + " when:14d", "hl": "ko", "gl": "KR", "ceid": "KR:ko"})
    for n in range(2):
        try:
            root = ET.fromstring(http_get(url))
            out = []
            for it in root.iter("item"):
                title = (it.findtext("title") or "").strip()
                link = (it.findtext("link") or "").strip()
                src_el = it.find("source")
                src = (src_el.text or "").strip() if src_el is not None else ""
                if src and title.endswith(" - " + src):
                    title = title[: -len(src) - 3].strip()
                try:
                    when = parsedate_to_datetime(it.findtext("pubDate")).astimezone(timezone.utc)
                except Exception:
                    when = None
                if title and link.startswith("https://"):
                    out.append({"t": title, "s": src, "u": link,
                                "d": when.strftime("%Y-%m-%dT%H:%M:%SZ") if when else None})
            out.sort(key=lambda x: x["d"] or "", reverse=True)
            return out[:limit]
        except Exception:
            time.sleep(2 * (n + 1))
    return []


def yahoo_news(symbol, limit=NEWS_EN):
    """야후 파이낸스 뉴스(영어). 원문 기사 주소로 바로 연결됩니다."""
    try:
        raw = yf.Ticker(symbol).news or []
    except Exception:
        return []
    out = []
    for n in raw:
        c = n.get("content", n) if isinstance(n, dict) else {}
        title = (c.get("title") or "").strip()
        link = ((c.get("canonicalUrl") or {}).get("url") or (c.get("clickThroughUrl") or {}).get("url")
                or c.get("link") or "")
        src = (c.get("provider") or {}).get("displayName") or c.get("publisher") or ""
        when = c.get("pubDate") or c.get("displayTime")
        if not when and c.get("providerPublishTime"):
            when = datetime.fromtimestamp(int(c["providerPublishTime"]), timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        if title and str(link).startswith("https://"):
            out.append({"t": title, "s": src, "u": link, "d": when})
    out.sort(key=lambda x: x["d"] or "", reverse=True)
    return out[:limit]


# ------------------------------------------------------------
# 종목 하나 처리
# ------------------------------------------------------------
def r2(v, cur):
    if v is None or (isinstance(v, float) and np.isnan(v)):
        return None
    return round(float(v), 0 if cur == "KRW" else (4 if abs(v) < 1 else 2))


def one(entry, fx):
    code, name, fav, default = entry
    symbol, df, meta = resolve(code)
    if not name:
        name = meta.get("shortName") or meta.get("longName") or code
    base = {"code": code, "name": name, "fav": fav, "def": default}
    if symbol is None or len(df) < 2:
        print(f"[{code}] 못 받음", flush=True)
        base["error"] = True
        return base, None

    cur = currency_of(symbol, meta)
    rate = fx if (cur == "USD" and fx) else None
    c = df["Close"].astype(float)
    last, prev = float(c.iloc[-1]), float(c.iloc[-2])
    pct = (last / prev - 1) * 100
    kind = "ETF" if (meta.get("instrumentType") or "").upper() == "ETF" or "ETF" in name or name.startswith(("KODEX", "TIGER")) else "주식"
    market = "한국" if symbol.endswith((".KS", ".KQ")) else "미국"
    fc = forecast(df)
    year = c.tail(252)
    tail = c.tail(SERIES_DAYS)
    ma20, ma60 = c.rolling(20).mean().iloc[-1], c.rolling(60).mean().iloc[-1]
    d = df.index[-1]

    ko = google_news(news_query(name, code))
    en = yahoo_news(symbol) if market == "미국" else []

    base.update({
        "symbol": symbol, "cur": cur, "fx": rate, "market": market, "kind": kind,
        "last": r2(last, cur), "prev": r2(prev, cur), "pct": round(pct, 3),
        "day": str(d.date()), "when": f"{d.month}월 {d.day}일({WEEKDAY[d.weekday()]})",
        "w": change_since(c, 5), "m": change_since(c, 21), "m3": change_since(c, 63), "y": change_since(c, 252),
        "hi": r2(year.max(), cur), "lo": r2(year.min(), cur), "ma20": r2(ma20, cur), "ma60": r2(ma60, cur),
        "big": abs(pct) >= MOVER_PCT,
        "dates": [int(x.strftime("%y%m%d")) for x in tail.index], "closes": [r2(v, cur) for v in tail],
        "fc": ({k: (round(v, 4) if isinstance(v, float) else v) for k, v in fc.items()} if fc else None),
        "news": ko, "news_en": en,
    })
    for k in ("w", "m", "m3", "y"):
        if base[k] is not None:
            base[k] = round(base[k], 3)
    rmt = to_datetime(meta.get("regularMarketTime"), "Asia/Seoul")
    status = {"code": code, "symbol": symbol, "last_day": str(d.date()), "last_close": last,
              "market_time_kst": rmt.isoformat() if rmt else None, "news_ko": len(ko), "news_en": len(en)}
    print(f"[{code}] 완료 ({symbol}, {base['when']}, {pct:+.2f}%, 뉴스 {len(ko)}+{len(en)})", flush=True)
    return base, status


# ------------------------------------------------------------
# 만들기
# ------------------------------------------------------------
def build():
    if os.path.isdir(OUT_DIR):
        shutil.rmtree(OUT_DIR)
    shutil.copytree(os.path.join(HERE, "assets"), OUT_DIR)

    entries = read_list()
    fx = None
    fx_df, _ = download("KRW=X")
    if not fx_df.empty:
        fx = float(fx_df["Close"].iloc[-1])
    print(f"달러 환율: {fx}, 종목 {len(entries)}개")

    with ThreadPoolExecutor(WORKERS) as ex:
        results = list(ex.map(lambda e: one(e, fx), entries))
    items = [r[0] for r in results]
    status = [r[1] for r in results if r[1]]
    ok = len(status)
    if ok == 0 or not any(not it.get("error") for it in items if it["def"]):
        print("처음 화면 종목을 하나도 못 받아서 페이지를 바꾸지 않아요.")
        sys.exit(1)

    now = datetime.now(KST)
    ampm = "오전" if now.hour < 12 else "오후"
    h12 = now.hour % 12 or 12
    updated = f"{now.month}월 {now.day}일({WEEKDAY[now.weekday()]}) {ampm} {h12}시 {now.minute}분"
    with open(os.path.join(OUT_DIR, "data.json"), "w", encoding="utf-8") as f:
        json.dump({"updated": updated, "updated_kst": now.isoformat(), "usd_krw": fx,
                   "horizon": HORIZON, "mover_pct": MOVER_PCT, "items": items},
                  f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(OUT_DIR, "status.json"), "w", encoding="utf-8") as f:
        json.dump({"updated_kst": now.isoformat(), "usd_krw": fx, "ok": ok, "total": len(items),
                   "failed": [it["code"] for it in items if it.get("error")], "items": status},
                  f, ensure_ascii=False, indent=1)
    open(os.path.join(OUT_DIR, ".nojekyll"), "w").close()
    print(f"\n완료: {ok}/{len(items)}개 종목, {updated}")


if __name__ == "__main__":
    build()
