# -*- coding: utf-8 -*-
"""
build_site.py  ―  아버님 휴대폰용 주가 페이지를 만듭니다.

- 종목목록.txt 에 적힌 종목의 주가를 야후 파이낸스에서 받아
- 큰 글씨 페이지(site/index.html)와 종목별 그래프 그림(site/charts/*.png)을 만듭니다.
- 휴대폰에서 종목마다 ☆ 를 눌러 즐겨찾기할 수 있습니다(그 휴대폰에만 저장).
- "한 달 뒤 예상"은 지난 5년 중 지금과 흐름이 비슷했던 날들이 한 달 뒤 어떻게 됐는지를
  세어 본 참고 숫자입니다. 앞날을 맞힌다는 보장은 없습니다.
- GitHub Actions 가 평일마다 이 파일을 실행하고, 결과를 GitHub Pages 에 올립니다.
"""

import html
import json
import os
import re
import shutil
import sys
import time
import logging
import warnings
from datetime import datetime
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
import yfinance as yf
import matplotlib

logging.getLogger("yfinance").setLevel(logging.CRITICAL)
warnings.filterwarnings("ignore")
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.dates as mdates
import matplotlib.ticker as mticker

HERE = os.path.dirname(os.path.abspath(__file__))
LIST_FILE = os.path.join(HERE, "종목목록.txt")
OUT_DIR = os.path.join(HERE, "site")
PERIOD = "5y"             # 예상 계산에 쓸 기간
CHART_MONTHS = 6          # 그래프에 보일 기간(개월)
HORIZON = 20              # 예상 기간: 거래일 20일 ≈ 한 달
MIN_SAME = 40             # 비슷한 날이 이보다 적으면 전체 날로 계산
MOVER_PCT = 3            # 하루에 이만큼(%) 넘게 움직이면 "많이 움직임" 표시
TEST_DAYS = 500           # 맞힌 비율을 따져 볼 기간: 거래일 500일 ≈ 2년
KST = ZoneInfo("Asia/Seoul")
WEEKDAY = "월화수목금토일"

UP_COLOR = "#d00000"      # 한국식: 오르면 빨강
DOWN_COLOR = "#0040d0"    # 내리면 파랑
FLAT_COLOR = "#444444"


# ------------------------------------------------------------
# 종목 목록 읽기
# ------------------------------------------------------------
def read_list():
    items = []
    with open(LIST_FILE, encoding="utf-8") as f:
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


def money(v, cur):
    if cur == "KRW":
        return f"{v:,.0f}원"
    if cur == "USD":
        return f"{v:,.2f}달러"
    return f"{v:,.2f} {cur}"


def money_round(v, cur):
    """예상 범위처럼 대략적인 값은 끝자리를 정리해서 보여 줍니다."""
    if cur == "KRW":
        step = 100 if v >= 10000 else 10
        return f"{round(v / step) * step:,.0f}원"
    if cur == "USD":
        return f"{v:,.0f}달러" if v >= 100 else f"{v:,.1f}달러"
    return money(v, cur)


def say_money(v, cur):
    """소리로 읽기 좋게: 쉼표 없는 숫자"""
    if cur == "KRW":
        return f"{round(v):d}원"
    if cur == "USD":
        return f"{v:.2f}달러"
    return f"{v:.2f} {cur}"


def won_approx(v):
    """달러를 원화로 바꾼 대략의 금액(백 원 단위)"""
    step = 100 if v >= 10000 else 10
    return round(v / step) * step


def day_label(d):
    return f"{d.month}월 {d.day}일({WEEKDAY[d.weekday()]})"


def tone(pct):
    """등락률에 맞는 (css 이름, 화살표)"""
    if pct is None or abs(pct) < 0.005:
        return "flat", ""
    return ("up", "▲") if pct > 0 else ("down", "▼")


# ------------------------------------------------------------
# 한 달 뒤 예상 (지난 5년 중 비슷한 흐름이었던 날 세기)
# ------------------------------------------------------------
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


# ------------------------------------------------------------
# 그래프
# ------------------------------------------------------------
def set_font():
    from matplotlib import font_manager
    names = {f.name for f in font_manager.fontManager.ttflist}
    for font in ("NanumGothic", "Malgun Gothic", "AppleGothic", "Noto Sans CJK KR", "WenQuanYi Zen Hei"):
        if font in names:
            plt.rcParams["font.family"] = font
            break
    plt.rcParams["axes.unicode_minus"] = False
    plt.rcParams["font.size"] = 22


def draw_chart(df, cur, path, color, fc):
    start = df.index[-1] - pd.DateOffset(months=CHART_MONTHS)
    s = df.loc[df.index >= start, "Close"]
    lo_v, hi_v = s.min(), s.max()
    if fc:
        lo_v, hi_v = min(lo_v, fc["low"]), max(hi_v, fc["high"])
    pad = (hi_v - lo_v) * 0.08 or 1

    fig, ax = plt.subplots(figsize=(7.2, 4.6), dpi=150)
    ax.plot(s.index, s.values, color="#2e7d32", linewidth=4)
    ax.fill_between(s.index, s.values, lo_v - pad, color="#4caf50", alpha=0.12)

    x0, y0 = s.index[-1], s.values[-1]
    if fc:
        # 한 달 뒤 예상 범위(가운데 절반)를 옅은 부채꼴로
        x1 = x0 + pd.Timedelta(days=28)
        ax.fill([x0, x1, x1], [y0, fc["low"], fc["high"]], color="#d4a017", alpha=0.35, linewidth=0)
        ax.plot([x0, x1], [y0, fc["mid"]], color="#8a6100", linewidth=3, linestyle=(0, (4, 3)))
    ax.plot(x0, y0, "o", markersize=16, color=color, zorder=5)

    ax.xaxis.set_major_locator(mdates.MonthLocator())
    ax.xaxis.set_major_formatter(mticker.FuncFormatter(
        lambda x, _: f"{mdates.num2date(x).month}월"))
    if cur == "KRW":
        ax.yaxis.set_major_formatter(mticker.FuncFormatter(lambda v, _: f"{v:,.0f}"))
    ax.yaxis.set_major_locator(mticker.MaxNLocator(4))
    ax.tick_params(axis="both", labelsize=20, length=0)
    ax.yaxis.tick_right()
    ax.grid(axis="y", alpha=0.35, linewidth=1.2)
    for side in ("top", "left", "right"):
        ax.spines[side].set_visible(False)
    ax.spines["bottom"].set_linewidth(1.5)
    ax.set_ylim(lo_v - pad, hi_v + pad)
    ax.margins(x=0.02)
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)


# ------------------------------------------------------------
# 페이지 조각
# ------------------------------------------------------------
def change_since(c, days):
    if len(c) <= days:
        return None
    return (float(c.iloc[-1]) / float(c.iloc[-1 - days]) - 1) * 100


def period_box(label, pct):
    if pct is None:
        return f'<div class="box"><div class="bl">{label}</div><div class="bv flat">-</div></div>'
    cls, arrow = tone(pct)
    return (f'<div class="box"><div class="bl">{label}</div>'
            f'<div class="bv {cls}">{arrow}{abs(pct):.1f}%</div></div>')


def forecast_html(fc, cur):
    if not fc:
        return ('<div class="fc"><h3>한 달 뒤 예상</h3>'
                '<p class="small">주가 기록이 짧아서 아직 계산하지 못했어요.</p></div>')
    p = round(fc["p_up"] * 100)
    if p >= 55:
        cls, word = "up", "오른 적이 조금 더 많았어요"
    elif p <= 45:
        cls, word = "down", "내린 적이 조금 더 많았어요"
    else:
        cls, word = "flat", "오른 때와 내린 때가 비슷했어요"
    basis = ("비슷한 날이 적어서 지난 5년 전체" if fc["used_all"]
             else f"지난 5년 중 지금처럼 {fc['state_words']}")
    test = ""
    if fc["hit_rate"] is not None:
        hit = round(fc["hit_rate"] * 100)
        base = round(fc["always_up_rate"] * 100)
        test = (f'<p class="small">이 방법을 지난 2년 동안 날마다 써 봤다면 100번 중 {hit}번 맞혔어요. '
                f'(그냥 "오른다"고만 했다면 {base}번)</p>')
    return f"""<div class="fc">
  <h3>한 달 뒤 예상 <span class="tag">참고만 하세요</span></h3>
  <p class="fcp">오를 가능성 <b class="{cls}">{p}%</b></p>
  <div class="bar"><div class="barup" style="width:{p}%"></div></div>
  <p class="fcw {cls}">지금과 비슷했던 때는 한 달 뒤 {word}</p>
  <p class="fcr">예상 가격 범위<br><b>{money_round(fc['low'], cur)} ~ {money_round(fc['high'], cur)}</b></p>
  <p class="small">{basis}의 {fc['n']}번 가운데 {fc['n_up']}번이 한 달 뒤 올랐어요.
     가격 범위는 그때 한 달 뒤 가격의 가운데 절반이에요.</p>
  {test}
</div>"""


# ------------------------------------------------------------
# 페이지
# ------------------------------------------------------------
def build():
    set_font()
    if os.path.isdir(OUT_DIR):
        shutil.rmtree(OUT_DIR)
    os.makedirs(os.path.join(OUT_DIR, "charts"))
    for f in os.listdir(os.path.join(HERE, "assets")):
        shutil.copy(os.path.join(HERE, "assets", f), OUT_DIR)

    stocks = read_list()
    # 달러-원 환율 (미국 주식을 원화로도 보여 주려고)
    fx = None
    fx_df, _ = download("KRW=X")
    if not fx_df.empty:
        fx = float(fx_df["Close"].iloc[-1])
    print(f"달러 환율: {fx}")

    rows, sections, movers, ok = [], [], [], 0
    dash = []  # 대시보드(dashboard.html)가 읽을 자료
    status = []  # 점검용: 종목별로 어느 날까지 받았는지
    stamp = int(time.time())
    for i, (code, name, fav) in enumerate(stocks, start=1):
        print(f"[{code}] 받는 중...", end=" ", flush=True)
        symbol, df, meta = resolve(code)
        if not name:
            name = meta.get("shortName") or meta.get("longName") or code
        name_h = html.escape(name)
        key = html.escape(code)
        dfav = ' data-default-fav="1"' if fav else ""
        star = (f'<button class="star" data-key="{key}" aria-pressed="false">'
                f'<span class="si">☆</span><span class="st">즐겨찾기</span></button>')
        if symbol is None or len(df) < 2:
            print("못 받음")
            rows.append(f'<a class="row" data-key="{key}"{dfav} href="#s{i}"><span class="n">'
                        f'<span class="rs">★</span>{name_h}</span><span class="c flat">정보 없음</span></a>')
            sections.append(f'<section id="s{i}" data-key="{key}"{dfav} data-say="{name_h}. 오늘은 가격을 받아 오지 못했어요.">'
                            f'<div class="head"><h2>{name_h}</h2>{star}</div>'
                            f'<p class="small">오늘은 이 종목 가격을 받아 오지 못했어요.</p></section>')
            dash.append({"code": code, "name": name, "fav": fav, "error": True})
            continue

        cur = currency_of(symbol, meta)
        rate = fx if (cur == "USD" and fx) else None
        c = df["Close"].astype(float)
        last, prev = float(c.iloc[-1]), float(c.iloc[-2])
        diff, pct = last - prev, (last / prev - 1) * 100
        cls, arrow = tone(pct)
        color = {"up": UP_COLOR, "down": DOWN_COLOR}.get(cls, FLAT_COLOR)
        updown = "올랐어요" if cls == "up" else "내렸어요"
        if cls == "flat":
            words = "어제와 같아요"
        else:
            won_diff = f"(약 {won_approx(abs(diff) * rate):,.0f}원)" if rate else ""
            words = f"어제보다 {money(abs(diff), cur)}{won_diff} {updown}"
        won_line = (f'<p class="won">우리 돈으로 약 <b>{won_approx(last * rate):,.0f}원</b>'
                    f' <span class="small nw">(1달러 = {fx:,.0f}원)</span></p>') if rate else ""
        big = abs(pct) >= MOVER_PCT
        if big:
            movers.append(f'<a href="#s{i}" class="{cls}">{name_h} {arrow}{abs(pct):.1f}%</a>')

        fc = forecast(df)
        year = c.tail(252)
        chart = f"charts/{symbol.replace('.', '_')}.png"
        draw_chart(df, cur, os.path.join(OUT_DIR, chart), color, fc)
        when = day_label(df.index[-1])
        ok += 1
        print(f"완료 ({symbol}, {when}, {pct:+.2f}%, 예상 {round(fc['p_up'], 3) if fc else '-'})")

        # 소리로 읽을 글
        say = f"{name}. 지금 {say_money(last, cur)}"
        if rate:
            say += f", 우리 돈으로 약 {won_approx(last * rate):d}원"
        say += ". "
        if cls == "flat":
            say += "어제와 같아요. "
        else:
            say += f"어제보다 {say_money(abs(diff), cur)}, {abs(pct):.1f}퍼센트 {updown}. "
        if big:
            say += "오늘 많이 움직였어요. "
        if fc:
            say += f"지금과 비슷했던 때 한 달 뒤 오른 경우는 {round(fc['p_up'] * 100)}퍼센트였어요. "

        rmt = to_datetime(meta.get("regularMarketTime"), "Asia/Seoul")
        status.append({"code": code, "symbol": symbol, "last_day": str(df.index[-1].date()),
                       "last_close": last, "market_price": meta.get("regularMarketPrice"),
                       "market_time_kst": rmt.isoformat() if rmt else None, "usd_krw": rate,
                       "forecast": ({k: (round(v, 4) if isinstance(v, float) else v)
                                     for k, v in fc.items()} if fc else None)})

        tail = c.tail(260)
        r = (lambda v: round(float(v), 2 if cur == "USD" else 0)) if cur in ("USD", "KRW") else (lambda v: round(float(v), 4))
        ma20, ma60 = c.rolling(20).mean().iloc[-1], c.rolling(60).mean().iloc[-1]
        dash.append({
            "code": code, "name": name, "fav": fav, "symbol": symbol, "cur": cur, "fx": rate,
            "last": last, "prev": prev, "pct": round(pct, 3), "day": str(df.index[-1].date()), "when": when,
            "w": change_since(c, 5), "m": change_since(c, 21), "m3": change_since(c, 63),
            "y": change_since(c, 252), "hi": float(year.max()), "lo": float(year.min()),
            "ma20": None if pd.isna(ma20) else float(ma20), "ma60": None if pd.isna(ma60) else float(ma60),
            "big": big, "dates": [str(d.date()) for d in tail.index], "closes": [r(v) for v in tail],
            "fc": ({k: (round(v, 4) if isinstance(v, float) else v) for k, v in fc.items()} if fc else None),
        })

        mover_row = '<span class="mv">많이 움직임</span>' if big else ""
        rows.append(
            f'<a class="row{" big" if big else ""}" data-key="{key}"{dfav} href="#s{i}">'
            f'<span class="n"><span class="rs">★</span>{name_h}{mover_row}</span>'
            f'<span class="c {cls}">{arrow} {abs(pct):.1f}%</span></a>')
        badge = f'<p class="badge {cls}">오늘 많이 움직였어요</p>' if big else ""
        buy_unit = "달러" if cur == "USD" else ("원" if cur == "KRW" else cur)
        sections.append(f"""
<section id="s{i}" data-key="{key}"{dfav} data-price="{last}" data-cur="{cur}" data-fx="{rate or ''}" data-say="{html.escape(say)}">
  <div class="head"><h2>{name_h}</h2>{star}</div>
  {badge}
  <p class="price">{money(last, cur)}</p>
  {won_line}
  <p class="chg {cls}">{arrow} {words} <span class="pct">({pct:+.1f}%)</span></p>
  <p class="small">{when} 마감 가격이에요</p>
  <button class="say">🔊 소리로 듣기</button>
  <div class="mine"></div>
  <div class="boxes">
    {period_box("1주 전보다", change_since(c, 5))}
    {period_box("1달 전보다", change_since(c, 21))}
    {period_box("1년 전보다", change_since(c, 252))}
  </div>
  <img src="{chart}?v={stamp}" alt="{name_h} 최근 {CHART_MONTHS}개월 그래프" width="1080" height="690" loading="lazy">
  <p class="small">최근 {CHART_MONTHS}개월 그래프예요. 맨 오른쪽 점이 지금 가격이고, 노란 부분이 한 달 뒤 예상 범위예요.</p>
  <p class="yr">1년 중 가장 비쌀 때 <b>{money(float(year.max()), cur)}</b><br>1년 중 가장 쌀 때 <b>{money(float(year.min()), cur)}</b></p>
  {forecast_html(fc, cur)}
  <details class="buy">
    <summary>내가 산 가격 넣기</summary>
    <label>산 가격 ({buy_unit})<input class="bp" type="text" inputmode="decimal" autocomplete="off" placeholder="예) {round(last * 0.9, 2 if cur == 'USD' else 0):g}"></label>
    <label>몇 주 (몰라도 돼요)<input class="bq" type="text" inputmode="numeric" autocomplete="off" placeholder="예) 10"></label>
    <div class="bbtn"><button class="bsave">저장</button><button class="bdel">지우기</button></div>
    <p class="small">이 휴대폰에만 저장돼요. 다른 사람은 볼 수 없어요.</p>
  </details>
  <a class="top" href="#top">▲ 맨 위로</a>
</section>""")

    if ok == 0:
        print("받은 종목이 하나도 없어서 페이지를 바꾸지 않아요.")
        sys.exit(1)

    now = datetime.now(KST)
    ampm = "오전" if now.hour < 12 else "오후"
    h12 = now.hour % 12 or 12
    updated = f"{now.month}월 {now.day}일({WEEKDAY[now.weekday()]}) {ampm} {h12}시 {now.minute}분"
    mover_box = (f'<div class="movers"><b>오늘 많이 움직인 종목</b> <span class="small">(하루 {MOVER_PCT:g}% 넘게)</span><br>'
                 + " · ".join(movers) + "</div>") if movers else ""

    page = PAGE.format(updated=updated, rows="".join(rows), sections="".join(sections), movers=mover_box,
                       up=UP_COLOR, down=DOWN_COLOR, flat=FLAT_COLOR)
    with open(os.path.join(OUT_DIR, "index.html"), "w", encoding="utf-8") as f:
        f.write(page)
    with open(os.path.join(OUT_DIR, "status.json"), "w", encoding="utf-8") as f:
        json.dump({"updated_kst": now.isoformat(), "usd_krw": fx, "items": status},
                  f, ensure_ascii=False, indent=1)
    with open(os.path.join(OUT_DIR, "data.json"), "w", encoding="utf-8") as f:
        json.dump({"updated": updated, "updated_kst": now.isoformat(), "usd_krw": fx,
                   "horizon": HORIZON, "mover_pct": MOVER_PCT, "items": dash},
                  f, ensure_ascii=False, separators=(",", ":"))
    # GitHub Pages 가 파일을 그대로 쓰도록
    open(os.path.join(OUT_DIR, ".nojekyll"), "w").close()
    print(f"\n완료: {ok}개 종목, {updated}")


PAGE = """<!DOCTYPE html>
<html lang="ko"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>오늘의 주가</title>
<meta name="theme-color" content="#2e7d32">
<meta name="apple-mobile-web-app-title" content="주가">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<link rel="apple-touch-icon" href="icon-180.png">
<link rel="icon" href="icon-192.png">
<link rel="manifest" href="manifest.webmanifest">
<script>
try {{
  var q = location.search;
  if (/[?&]view=dad/.test(q)) localStorage.setItem("view", "dad");
  else if (localStorage.getItem("view") === "me") location.replace("dashboard.html");
}} catch (e) {{}}
</script>
<style>
  * {{ box-sizing: border-box; }}
  html {{ font-size: 22px; }}
  html.big {{ font-size: 27px; }}
  body {{ margin: 0; padding: 0 0.6rem 2rem; background: #f4fbf4; color: #0f2a12;
         font-family: -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", sans-serif;
         font-size: 1rem; line-height: 1.45; -webkit-text-size-adjust: 100%; }}
  .band {{ background: #388e3c; color: #fff; margin: 0 -0.6rem 0.7rem; padding: 0.7rem 0.8rem 0.6rem;
          border-radius: 0 0 1rem 1rem; }}
  h1 {{ font-size: 1.55rem; margin: 0; }}
  .upd {{ font-size: 0.9rem; color: #e3f4e4; margin: 0.1rem 0 0; }}
  .ctrl {{ display: flex; gap: 0.4rem; margin: 0 0 0.6rem; }}
  .ctrl button {{ flex: 1; font-size: 0.95rem; font-weight: 700; padding: 0.6rem 0.3rem;
                 border: 3px solid #4caf50; border-radius: 0.7rem; background: #fff; color: #2e7d32; }}
  .ctrl button[aria-pressed="true"] {{ background: #388e3c; color: #fff; }}
  [hidden] {{ display: none !important; }}
  .list {{ border: 3px solid #4caf50; border-radius: 0.8rem; overflow: hidden; margin-bottom: 0.3rem; background: #fff; }}
  .row {{ display: flex; justify-content: space-between; align-items: center; gap: 0.4rem;
          padding: 0.7rem 0.6rem; color: #0f2a12; text-decoration: none; border-top: 2px solid #dcefdd;
          font-size: 1.15rem; font-weight: 700; }}
  .row:first-child {{ border-top: 0; }}
  .row.fav {{ background: #fffbe6; }}
  .row .c {{ white-space: nowrap; }}
  .rs {{ color: #e0a000; display: none; margin-right: 0.2rem; }}
  .row.fav .rs {{ display: inline; }}
  .hint {{ font-size: 0.82rem; color: #2f5233; margin: 0 0 0.8rem; }}
  .empty {{ display: none; font-size: 1rem; border: 3px dashed #66a86a; background: #fff; border-radius: 0.8rem; padding: 0.8rem; }}
  body.only .empty.show {{ display: block; }}
  body.only .row:not(.fav), body.only section:not(.fav) {{ display: none; }}
  section {{ background: #fff; border: 3px solid #4caf50; border-top-width: 0.5rem; border-radius: 0.9rem;
            padding: 0.7rem 0.7rem 0.9rem; margin: 0 0 0.9rem; }}
  .head {{ display: flex; justify-content: space-between; align-items: center; gap: 0.4rem; }}
  h2 {{ font-size: 1.45rem; margin: 0; color: #2e7d32; }}
  .star {{ flex: none; font-size: 0.8rem; font-weight: 700; padding: 0.3rem 0.5rem; border: 3px solid #4caf50;
           border-radius: 0.7rem; background: #fff; color: #2e7d32; display: flex; flex-direction: column;
           align-items: center; line-height: 1.1; }}
  .star .si {{ font-size: 1.5rem; }}
  .star[aria-pressed="true"] {{ background: #fff4cc; border-color: #c08a00; color: #6b4b00; }}
  .star[aria-pressed="true"] .si {{ color: #e0a000; }}
  .price {{ font-size: 1.85rem; font-weight: 800; margin: 0.2rem 0 0; }}
  .chg {{ font-size: 1.2rem; font-weight: 800; margin: 0.1rem 0 0.2rem; }}
  .pct {{ font-size: 1rem; }}
  .up {{ color: {up}; }} .down {{ color: {down}; }} .flat {{ color: {flat}; }}
  .small {{ font-size: 0.85rem; color: #2f5233; margin: 0.3rem 0; }}
  .boxes {{ display: flex; gap: 0.3rem; margin: 0.5rem 0; }}
  .box {{ flex: 1; border: 2px solid #a5d6a7; background: #f3faf3; border-radius: 0.6rem; padding: 0.35rem 0.2rem; text-align: center; }}
  .bl {{ font-size: 0.78rem; color: #2f5233; }}
  .bv {{ font-size: 1.1rem; font-weight: 800; }}
  img {{ width: 100%; height: auto; display: block; margin: 0.5rem 0 0.2rem; }}
  .yr {{ font-size: 0.95rem; margin: 0.5rem 0; }}
  .fc {{ background: #fff8e6; border: 3px solid #c08a00; border-radius: 0.8rem; padding: 0.6rem 0.7rem; margin: 0.7rem 0 0.3rem; }}
  .fc h3 {{ font-size: 1.15rem; margin: 0 0 0.3rem; }}
  .tag {{ font-size: 0.75rem; font-weight: 700; background: #6b4b00; color: #fff; border-radius: 0.4rem;
          padding: 0.1rem 0.35rem; vertical-align: middle; }}
  .fcp {{ font-size: 1.15rem; margin: 0; }}
  .fcp b {{ font-size: 2rem; }}
  .bar {{ height: 0.7rem; background: {down}; border-radius: 0.35rem; overflow: hidden; opacity: 0.8; margin: 0.2rem 0; }}
  .barup {{ height: 100%; background: {up}; }}
  .fcw {{ font-size: 1rem; font-weight: 700; margin: 0.2rem 0; }}
  .fcr {{ font-size: 0.95rem; margin: 0.4rem 0; }}
  .fcr b {{ font-size: 1.15rem; }}
  .top {{ display: inline-block; font-size: 0.95rem; color: #2e7d32; font-weight: 700; margin-top: 0.4rem; padding: 0.3rem 0; }}
  .btn {{ display: block; width: 100%; margin: 1rem 0 0.5rem; padding: 0.8rem; font-size: 1.05rem; font-weight: 700;
          border: 0; border-radius: 0.8rem; background: #388e3c; color: #fff; }}
  .foot {{ font-size: 0.8rem; color: #3d5c40; }}
  .won {{ font-size: 1.1rem; margin: 0.1rem 0 0; }}
  .nw {{ white-space: nowrap; }}
  .swap {{ display: block; text-align: center; margin: 1.2rem 0 0.4rem; color: #2e7d32; font-size: 0.95rem; }}
  .listen {{ display: block; width: 100%; margin: 0 0 0.7rem; padding: 0.65rem; font-size: 1rem; font-weight: 700;
             border: 0; border-radius: 0.8rem; background: #388e3c; color: #fff; }}
  .say {{ font-size: 0.95rem; font-weight: 700; padding: 0.45rem 0.8rem; margin: 0.3rem 0;
          border: 3px solid #4caf50; border-radius: 0.7rem; background: #e8f5e9; color: #2e7d32; }}
  .say.on, .listen.on {{ background: #1b5e20; color: #fff; border-color: #1b5e20; }}
  .movers {{ border: 3px solid #c08a00; background: #fff8e6; border-radius: 0.8rem; padding: 0.5rem 0.6rem;
             margin: 0 0 0.7rem; font-size: 1rem; }}
  .movers a {{ font-weight: 800; text-decoration: none; white-space: nowrap; }}
  .mv {{ font-size: 0.7rem; font-weight: 700; background: #c08a00; color: #fff; border-radius: 0.4rem;
         padding: 0.05rem 0.3rem; margin-left: 0.3rem; vertical-align: middle; white-space: nowrap; }}
  .badge {{ display: inline-block; font-size: 0.9rem; font-weight: 800; border: 2px solid currentColor;
            border-radius: 0.5rem; padding: 0.1rem 0.4rem; margin: 0.3rem 0 0; background: #fff8e6; }}
  .mine {{ display: none; border: 3px solid #4caf50; border-radius: 0.8rem; padding: 0.5rem 0.6rem; margin: 0.5rem 0;
           font-size: 1rem; background: #e8f5e9; }}
  .mine.show {{ display: block; }}
  .mine b {{ font-size: 1.25rem; }}
  .buy {{ border: 2px solid #66a86a; background: #f3faf3; border-radius: 0.8rem; padding: 0.4rem 0.6rem; margin: 0.7rem 0 0.3rem; }}
  .buy summary {{ font-size: 1rem; font-weight: 700; padding: 0.2rem 0; color: #2e7d32; }}
  .buy label {{ display: block; font-size: 0.95rem; margin: 0.4rem 0; }}
  .buy input {{ display: block; width: 100%; font-size: 1.2rem; padding: 0.4rem; margin-top: 0.15rem; background: #fff;
               border: 2px solid #4caf50; border-radius: 0.5rem; }}
  .bbtn {{ display: flex; gap: 0.4rem; }}
  .bbtn button {{ flex: 1; font-size: 1rem; font-weight: 700; padding: 0.5rem; border: 3px solid #4caf50;
                 border-radius: 0.7rem; background: #fff; color: #2e7d32; }}
  .bbtn .bsave {{ background: #388e3c; color: #fff; }}
</style></head>
<body id="top">
<div class="band"><h1>오늘의 주가</h1>
<p class="upd">{updated}에 새로 받았어요</p></div>
<div class="ctrl">
  <button id="onlyBtn" aria-pressed="false">★ 즐겨찾기만</button>
  <button id="bigBtn" aria-pressed="false">가 글씨 크게</button>
</div>
<button class="listen" id="listenBtn">🔊 오늘 소식 소리로 듣기</button>
<button class="listen" id="installBtn" hidden>📲 휴대폰에 앱으로 설치하기</button>
{movers}
<p class="empty" id="empty">아직 즐겨찾기한 종목이 없어요. "즐겨찾기만"을 한 번 더 눌러 전체를 보신 뒤, 종목 이름 옆 ☆ 버튼을 누르세요.</p>
<div class="list" id="list">{rows}</div>
<p class="hint">종목 이름을 누르면 자세히 볼 수 있어요. ☆ 를 누르면 즐겨찾기가 되어 맨 위로 올라와요. "소리로 듣기"는 즐겨찾기한 종목을 읽어 드려요(없으면 전부).</p>
<div id="secs">{sections}</div>
<button class="btn" onclick="location.reload()">다시 불러오기</button>
<a class="swap" href="dashboard.html?view=me">📊 자세한 화면(대시보드)으로 바꾸기</a>
<p class="foot">평일 아침·저녁에 자동으로 새로 받아요. "한 달 뒤 예상"은 지난 가격 기록으로 계산한 참고 숫자일 뿐, 실제 주가는 뉴스나 경제 사정에 따라 얼마든지 다르게 움직여요. 사고팔 때는 이 숫자만 보고 정하지 마세요. 자료: 야후 파이낸스</p>
<script>
(function () {{
  var KEY_ADD = "favAdded", KEY_DEL = "favRemoved", KEY_ONLY = "favOnly", KEY_BIG = "bigText", KEY_BUY = "buy";
  function load(k, d) {{ try {{ var v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); }} catch (e) {{ return d; }} }}
  function save(k, v) {{ try {{ localStorage.setItem(k, JSON.stringify(v)); }} catch (e) {{}} }}
  // 예전 즐겨찾기(favStocks)를 새 방식으로 옮깁니다
  var added = load(KEY_ADD, null);
  if (added === null) {{ added = load("favStocks", []); save(KEY_ADD, added); }}
  var removed = load(KEY_DEL, []);
  var list = document.getElementById("list"), secs = document.getElementById("secs");
  var rows = Array.prototype.slice.call(list.querySelectorAll(".row"));
  var sections = Array.prototype.slice.call(secs.querySelectorAll("section"));
  var defaults = {{}};
  sections.forEach(function (s) {{ if (s.getAttribute("data-default-fav")) defaults[s.getAttribute("data-key")] = true; }});
  function isFavKey(k) {{ return added.indexOf(k) >= 0 || (!!defaults[k] && removed.indexOf(k) < 0); }}
  function isFav(el) {{ return isFavKey(el.getAttribute("data-key")); }}

  function apply() {{
    // 즐겨찾기를 맨 위로, 나머지는 원래 순서대로
    [[rows, list], [sections, secs]].forEach(function (pair) {{
      var items = pair[0], box = pair[1];
      items.filter(isFav).concat(items.filter(function (e) {{ return !isFav(e); }}))
           .forEach(function (e) {{ e.classList.toggle("fav", isFav(e)); box.appendChild(e); }});
    }});
    document.querySelectorAll(".star").forEach(function (b) {{
      var on = isFavKey(b.getAttribute("data-key"));
      b.setAttribute("aria-pressed", on ? "true" : "false");
      b.querySelector(".si").textContent = on ? "★" : "☆";
      b.querySelector(".st").textContent = on ? "즐겨찾기 됨" : "즐겨찾기";
    }});
    var only = load(KEY_ONLY, false);
    document.body.classList.toggle("only", only);
    document.getElementById("onlyBtn").setAttribute("aria-pressed", only ? "true" : "false");
    document.getElementById("empty").classList.toggle("show", !sections.some(isFav));
    var big = load(KEY_BIG, false);
    document.documentElement.classList.toggle("big", big);
    document.getElementById("bigBtn").setAttribute("aria-pressed", big ? "true" : "false");
    document.getElementById("bigBtn").textContent = big ? "가 글씨 보통" : "가 글씨 크게";
  }}

  document.querySelectorAll(".star").forEach(function (b) {{
    b.addEventListener("click", function () {{
      var k = b.getAttribute("data-key");
      if (isFavKey(k)) {{
        added = added.filter(function (x) {{ return x !== k; }});
        if (defaults[k] && removed.indexOf(k) < 0) removed.push(k);
      }} else {{
        removed = removed.filter(function (x) {{ return x !== k; }});
        if (!defaults[k] && added.indexOf(k) < 0) added.push(k);
      }}
      save(KEY_ADD, added); save(KEY_DEL, removed); apply();
      b.scrollIntoView({{ block: "center" }});
    }});
  }});
  document.getElementById("onlyBtn").addEventListener("click", function () {{ save(KEY_ONLY, !load(KEY_ONLY, false)); apply(); }});
  document.getElementById("bigBtn").addEventListener("click", function () {{ save(KEY_BIG, !load(KEY_BIG, false)); apply(); }});

  // 산 가격과 수익률
  function fmt(v, cur) {{
    if (cur === "USD") return v.toLocaleString("ko-KR", {{ minimumFractionDigits: 2, maximumFractionDigits: 2 }}) + "달러";
    return Math.round(v).toLocaleString("ko-KR") + "원";
  }}
  function sayNum(v, cur) {{ return cur === "USD" ? v.toFixed(2) + "달러" : Math.round(v) + "원"; }}
  function wonOf(v, fx) {{ var w = Math.abs(v) * fx; return Math.round(w / (w >= 10000 ? 100 : 10)) * (w >= 10000 ? 100 : 10); }}
  var buys = load(KEY_BUY, {{}});
  function mine(s) {{
    var b = buys[s.getAttribute("data-key")], price = parseFloat(s.getAttribute("data-price"));
    if (!b || !(b.p > 0) || !(price > 0)) return null;
    var cur = s.getAttribute("data-cur"), fx = parseFloat(s.getAttribute("data-fx")) || 0;
    var pct = (price / b.p - 1) * 100, per = price - b.p, up = per >= 0;
    var word = Math.abs(pct) < 0.05 ? "산 가격과 같아요" : (up ? "올랐어요" : "내렸어요");
    var cls = Math.abs(pct) < 0.05 ? "flat" : (up ? "up" : "down");
    var h = "산 가격 " + fmt(b.p, cur) + "보다<br><b class='" + cls + "'>" + (up ? "▲ " : "▼ ") + Math.abs(pct).toFixed(1) + "% " + word + "</b>";
    var t = "산 가격보다 " + Math.abs(pct).toFixed(1) + "퍼센트 " + word + ". ";
    h += "<br>한 주에 " + (up ? "+" : "-") + fmt(Math.abs(per), cur);
    if (fx) h += " (약 " + wonOf(per, fx).toLocaleString("ko-KR") + "원)";
    if (b.q > 0) {{
      var tot = per * b.q;
      h += "<br>" + b.q + "주 모두 합치면 <b class='" + cls + "'>" + (up ? "+" : "-") + fmt(Math.abs(tot), cur) + "</b>";
      if (fx) h += " (약 " + wonOf(tot, fx).toLocaleString("ko-KR") + "원)";
      t += b.q + "주 모두 합치면 " + sayNum(Math.abs(tot), cur) + (up ? " 벌었어요. " : " 손해예요. ");
    }}
    return {{ html: h, text: t }};
  }}
  function showMine() {{
    sections.forEach(function (s) {{
      var box = s.querySelector(".mine"); if (!box) return;
      var m = mine(s);
      box.innerHTML = m ? m.html : "";
      box.classList.toggle("show", !!m);
    }});
  }}
  sections.forEach(function (s) {{
    var bp = s.querySelector(".bp"), bq = s.querySelector(".bq"); if (!bp) return;
    var k = s.getAttribute("data-key"), b = buys[k];
    if (b) {{ bp.value = b.p || ""; bq.value = b.q || ""; }}
    s.querySelector(".bsave").addEventListener("click", function () {{
      var p = parseFloat(String(bp.value).replace(/,/g, "")), q = parseInt(String(bq.value).replace(/,/g, ""), 10);
      if (!(p > 0)) {{ alert("산 가격을 숫자로 넣어 주세요."); bp.focus(); return; }}
      buys[k] = {{ p: p, q: q > 0 ? q : 0 }}; save(KEY_BUY, buys); showMine();
      s.querySelector(".buy").open = false; s.querySelector(".mine").scrollIntoView({{ block: "center" }});
    }});
    s.querySelector(".bdel").addEventListener("click", function () {{
      delete buys[k]; save(KEY_BUY, buys); bp.value = ""; bq.value = ""; showMine();
    }});
  }});

  // 소리로 읽어 주기
  var synth = window.speechSynthesis, speakingBtn = null;
  function koVoice() {{
    var vs = synth ? synth.getVoices() : [];
    for (var i = 0; i < vs.length; i++) if (/^ko/i.test(vs[i].lang)) return vs[i];
    return null;
  }}
  function stop() {{
    if (synth) synth.cancel();
    if (speakingBtn) speakingBtn.classList.remove("on");
    document.getElementById("listenBtn").textContent = "🔊 오늘 소식 소리로 듣기";
    document.querySelectorAll(".say").forEach(function (b) {{ b.textContent = "🔊 소리로 듣기"; }});
    speakingBtn = null;
  }}
  function textOf(s) {{ var m = mine(s); return s.getAttribute("data-say") + (m ? " " + m.text : ""); }}
  function speak(texts, btn) {{
    if (!synth || !window.SpeechSynthesisUtterance) {{ alert("이 휴대폰에서는 소리로 읽기가 안 돼요."); return; }}
    var again = speakingBtn === btn; stop(); if (again) return;
    speakingBtn = btn; btn.classList.add("on"); btn.textContent = "■ 그만 듣기";
    var v = koVoice();
    texts.forEach(function (t, i) {{
      var u = new SpeechSynthesisUtterance(t);
      u.lang = "ko-KR"; u.rate = 0.9; if (v) u.voice = v;
      if (i === texts.length - 1) u.onend = function () {{ if (speakingBtn === btn) stop(); }};
      synth.speak(u);
    }});
  }}
  if (synth && synth.onvoiceschanged !== undefined) synth.onvoiceschanged = function () {{}};
  document.querySelectorAll(".say").forEach(function (b) {{
    b.addEventListener("click", function () {{ speak([textOf(b.closest("section"))], b); }});
  }});
  document.getElementById("listenBtn").addEventListener("click", function () {{
    var pick = sections.filter(isFav); if (!pick.length) pick = sections;
    // 화면에 보이는 순서대로
    pick.sort(function (a, b) {{ return a.compareDocumentPosition(b) & 4 ? -1 : 1; }});
    var heads = pick.length === sections.length ? "오늘 소식이에요." : "즐겨찾기한 종목 소식이에요.";
    speak([heads].concat(pick.map(textOf)), document.getElementById("listenBtn"));
  }});

  apply();
  showMine();

  // 앱으로 설치되게 합니다(삼성 인터넷, 크롬)
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(function () {{}});
  var installAsk = null, ib = document.getElementById("installBtn");
  window.addEventListener("beforeinstallprompt", function (e) {{
    e.preventDefault(); installAsk = e; ib.hidden = false;
  }});
  ib.addEventListener("click", function () {{
    if (!installAsk) return;
    installAsk.prompt();
    installAsk.userChoice.then(function () {{ installAsk = null; ib.hidden = true; }});
  }});
  window.addEventListener("appinstalled", function () {{ ib.hidden = true; }});

  // 홈 화면 아이콘으로 다시 열었을 때 오래된 화면이면 새로 불러옵니다
  var loaded = Date.now();
  document.addEventListener("visibilitychange", function () {{
    if (document.visibilityState === "visible" && Date.now() - loaded > 30 * 60 * 1000) location.reload();
  }});
}})();
</script>
</body></html>"""


if __name__ == "__main__":
    build()
