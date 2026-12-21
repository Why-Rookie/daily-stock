# -*- coding: utf-8 -*-
"""
build_site.py  ―  아버님 휴대폰용 주가 앱의 자료(site/data.json)를 만듭니다.

- 종목목록.txt(처음 화면에 나오는 종목)와 종목후보.txt(휴대폰에서 더 고를 수 있는 종목)의
  주가를 야후 파이낸스에서 받고, 종목마다 최근 뉴스(구글 뉴스, 야후 파이낸스)를 모읍니다.
- 화면(큰 글씨 화면 index.html, 대시보드 dashboard.html)은 assets/ 폴더에 있고,
  휴대폰이 data.json 을 읽어서 그립니다. 종목 추가·삭제와 즐겨찾기는 휴대폰마다 저장됩니다.
- 7일·한 달 뒤 예상, 크게 오를 가능성, 기간별 추천, 모의 투자 계산은 predict.py 에 있습니다.
  모두 지난 기록을 세어 본 참고 숫자이고, 앞날을 약속하거나 투자를 권하는 것이 아닙니다.
- 모의 투자 기록은 기록/모의투자.json 에 쌓이고, GitHub Actions 가 저장소에 다시 올려 둡니다.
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

import predict

logging.getLogger("yfinance").setLevel(logging.CRITICAL)
warnings.filterwarnings("ignore")

HERE = os.path.dirname(os.path.abspath(__file__))
LIST_FILE = os.path.join(HERE, "종목목록.txt")
MORE_FILE = os.path.join(HERE, "종목후보.txt")
OUT_DIR = os.path.join(HERE, "site")
PERIOD = "5y"             # 예상 계산에 쓸 기간
MOVER_PCT = 3             # 하루에 이만큼(%) 넘게 움직이면 "많이 움직임" 표시
SIM_FILE = os.path.join(HERE, "기록", "모의투자.json")  # 모의 투자 기록(저장소에 남음)
TR_FILE = os.path.join(HERE, "기록", "번역.json")      # 해외 기사 번역 저장(같은 기사를 다시 번역하지 않게)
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
            out = out[:limit]
            for x in out:   # 한국어 검색에 섞여 나온 영어 기사도 제목을 옮겨 둠
                if not re.search("[가-힣]", x["t"]) and len(re.findall("[A-Za-z]", x["t"])) > 10:
                    tr = translate(x["u"], x["t"], "")
                    if tr:
                        x["tk"], x["sk"] = tr
            return out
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
        summ = re.sub(r"\s+", " ", (c.get("summary") or c.get("description") or "")).strip()[:400]
        when = c.get("pubDate") or c.get("displayTime")
        if not when and c.get("providerPublishTime"):
            when = datetime.fromtimestamp(int(c["providerPublishTime"]), timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        if title and str(link).startswith("https://"):
            out.append({"t": title, "s": src, "u": link, "d": when, "sm": summ})
    out.sort(key=lambda x: x["d"] or "", reverse=True)
    out = out[:limit]
    for n in out:   # 한국어로 옮긴 제목·요약(못 옮기면 영어 그대로 보여 줌)
        tr = translate(n["u"], n["t"], n["sm"])
        if tr:
            n["tk"], n["sk"] = tr
    return out


# ------------------------------------------------------------
# 해외 기사 번역 (구글 번역, 같은 기사는 저장해 둔 번역을 다시 씀)
# ------------------------------------------------------------
TR_CACHE = {}
TR_NEW = {}


def load_tr():
    global TR_CACHE
    try:
        with open(TR_FILE, encoding="utf-8") as f:
            TR_CACHE = json.load(f)
    except Exception:
        TR_CACHE = {}


def save_tr(keep_urls):
    # 지금 화면에 나오는 기사 번역만 남겨 파일이 커지지 않게 해요
    merged = {**TR_CACHE, **TR_NEW}
    out = {u: v for u, v in merged.items() if u in keep_urls}
    os.makedirs(os.path.dirname(TR_FILE), exist_ok=True)
    with open(TR_FILE, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))


def gtrans(text):
    url = "https://translate.googleapis.com/translate_a/single?" + urllib.parse.urlencode(
        {"client": "gtx", "sl": "en", "tl": "ko", "dt": "t", "q": text})
    for n in range(2):
        try:
            data = json.loads(http_get(url, timeout=15))
            return "".join(seg[0] for seg in data[0] if seg and seg[0]).strip()
        except Exception:
            time.sleep(1.5 * (n + 1))
    return None


def translate(url, title, summ):
    if url in TR_CACHE:
        return TR_CACHE[url]
    if url in TR_NEW:
        return TR_NEW[url]
    tk = gtrans(title)
    if not tk:
        return None
    sk = gtrans(summ) if summ else ""
    TR_NEW[url] = [tk, sk or ""]
    return TR_NEW[url]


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
        return base, None, None

    cur = currency_of(symbol, meta)
    rate = fx if (cur == "USD" and fx) else None
    c = df["Close"].astype(float)
    last, prev = float(c.iloc[-1]), float(c.iloc[-2])
    pct = (last / prev - 1) * 100
    kind = "ETF" if (meta.get("instrumentType") or "").upper() == "ETF" or "ETF" in name or name.startswith(("KODEX", "TIGER")) else "주식"
    market = "한국" if symbol.endswith((".KS", ".KQ")) else "미국"
    fc, series = predict.forecast(df)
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
        "fc": round_fc(fc, cur),
        "g": growth_inputs(symbol, kind, c, last, fc),
        "news": ko, "news_en": en,
    })
    for k in ("w", "m", "m3", "y"):
        if base[k] is not None:
            base[k] = round(base[k], 3)
    rmt = to_datetime(meta.get("regularMarketTime"), "Asia/Seoul")
    status = {"code": code, "symbol": symbol, "last_day": str(d.date()), "last_close": last,
              "market_time_kst": rmt.isoformat() if rmt else None, "news_ko": len(ko), "news_en": len(en)}
    print(f"[{code}] 완료 ({symbol}, {base['when']}, {pct:+.2f}%, 뉴스 {len(ko)}+{len(en)})", flush=True)
    return base, status, {"closes": c, "series": series}


def round_fc(fc, cur):
    if not fc:
        return None
    out = {"state_words": fc.get("state_words", "")}
    for key in predict.HORIZONS:
        f = fc.get(key)
        if not f:
            continue
        out[key] = {k: (r2(v, cur) if k in ("mid", "lo50", "hi50", "lo80", "hi80")
                        else (round(v, 4) if isinstance(v, float) else v)) for k, v in f.items()}
    return out


def growth_inputs(symbol, kind, c, last, fc):
    """크게 오를 가능성 재료. 주식은 야후 파이낸스 기업 정보(실적, 전문가 목표가)도 씁니다."""
    g = predict.price_factors(c)
    if kind == "주식":
        info = {}
        for n in range(2):
            try:
                info = yf.Ticker(symbol).info or {}
                break
            except Exception:
                time.sleep(2 * (n + 1))
        g.update(predict.info_factors(info, last))
    d30 = (fc or {}).get("d30") or {}
    g["p_big"], g["base_big"] = d30.get("p_big"), d30.get("base_big")
    return {k: (round(v, 4) if isinstance(v, float) else v) for k, v in g.items()}


def monthly(symbol):
    df = yf.Ticker(symbol).history(period="max", interval="1mo", auto_adjust=True)
    if df is None or df.empty:
        return None
    s = df["Close"].dropna()
    s.index = pd.DatetimeIndex([pd.Timestamp(x.year, x.month, 1) for x in s.index])
    return s[~s.index.duplicated(keep="last")]


# ------------------------------------------------------------
# 만들기
# ------------------------------------------------------------
def build():
    if os.path.isdir(OUT_DIR):
        shutil.rmtree(OUT_DIR)
    shutil.copytree(os.path.join(HERE, "assets"), OUT_DIR)

    entries = read_list()
    load_tr()
    fx = None
    fx_df, _ = download("KRW=X")
    if not fx_df.empty:
        fx = float(fx_df["Close"].iloc[-1])
    fx_hist = None
    if not fx_df.empty:
        t = fx_df["Close"].astype(float).tail(SERIES_DAYS)
        fx_hist = {"dates": [int(x.strftime("%y%m%d")) for x in t.index], "closes": [round(float(v), 2) for v in t]}
    print(f"달러 환율: {fx}, 종목 {len(entries)}개")

    with ThreadPoolExecutor(WORKERS) as ex:
        results = list(ex.map(lambda e: one(e, fx), entries))
    items = [r[0] for r in results]
    status = [r[1] for r in results if r[1]]
    extra = {r[0]["code"]: r[2] for r in results if r[2]}
    ok = len(status)
    if ok == 0 or not any(not it.get("error") for it in items if it["def"]):
        print("처음 화면 종목을 하나도 못 받아서 페이지를 바꾸지 않아요.")
        sys.exit(1)

    # 크게 오를 가능성 점수, 기간별 추천, 지난 기록으로 시험, 10·20년 기록, 모의 투자
    predict.growth_scores(items)
    series = {c: x["series"] for c, x in extra.items() if x.get("series")}
    closes = {c: x["closes"] for c, x in extra.items()}
    picks = {k: predict.short_picks(items, k) for k in predict.HORIZONS}
    picks["y1"] = predict.year_picks(items)
    bt = {k: predict.backtest_short(series, items, k, h) for k, h in predict.HORIZONS.items()}
    bt["y1"] = predict.backtest_year(closes, items)
    by_code = {it["code"]: it for it in items}
    long = predict.long_term(monthly, by_code)
    print("추천:", {k: [p["code"] for p in v] for k, v in picks.items()})
    print("시험:", json.dumps(bt, ensure_ascii=False))

    now = datetime.now(KST)
    os.makedirs(os.path.dirname(SIM_FILE), exist_ok=True)
    sim = predict.update_sim(SIM_FILE, items, picks, now.date())
    with open(os.path.join(OUT_DIR, "sim.json"), "w", encoding="utf-8") as f:
        json.dump(predict.sim_for_page(sim), f, ensure_ascii=False, separators=(",", ":"))
    ampm = "오전" if now.hour < 12 else "오후"
    h12 = now.hour % 12 or 12
    updated = f"{now.month}월 {now.day}일({WEEKDAY[now.weekday()]}) {ampm} {h12}시 {now.minute}분"
    with open(os.path.join(OUT_DIR, "data.json"), "w", encoding="utf-8") as f:
        json.dump({"updated": updated, "updated_kst": now.isoformat(), "usd_krw": fx,
                   "mover_pct": MOVER_PCT, "fx_hist": fx_hist, "picks": picks, "bt": bt, "long": long, "items": items},
                  f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(OUT_DIR, "status.json"), "w", encoding="utf-8") as f:
        json.dump({"updated_kst": now.isoformat(), "usd_krw": fx, "ok": ok, "total": len(items),
                   "failed": [it["code"] for it in items if it.get("error")], "items": status},
                  f, ensure_ascii=False, indent=1)
    save_tr({n["u"] for it in items for n in (it.get("news_en") or []) + (it.get("news") or [])})
    tr_ok = sum(1 for it in items for n in (it.get("news_en") or []) if n.get("tk"))
    tr_all = sum(len(it.get("news_en") or []) for it in items)
    print(f"해외 기사 번역: {tr_ok}/{tr_all}개 (새로 번역 {len(TR_NEW)}개)")
    open(os.path.join(OUT_DIR, ".nojekyll"), "w").close()
    print(f"\n완료: {ok}/{len(items)}개 종목, {updated}")


if __name__ == "__main__":
    build()
