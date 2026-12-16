# -*- coding: utf-8 -*-
"""
build_site.py  ―  아버님 휴대폰용 주가 페이지를 만듭니다.

- 종목목록.txt 에 적힌 종목의 주가를 야후 파이낸스에서 받아
- 큰 글씨 페이지(site/index.html)와 종목별 그래프 그림(site/charts/*.png)을 만듭니다.
- GitHub Actions 가 평일마다 이 파일을 실행하고, 결과를 GitHub Pages 에 올립니다.

지난 주가를 보여 줄 뿐, 앞으로의 주가를 예측하지 않습니다.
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
CHART_MONTHS = 6          # 그래프에 보일 기간(개월)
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
            parts = line.split(None, 1)
            code = parts[0].strip().upper()
            name = parts[1].strip() if len(parts) > 1 else ""
            items.append((code, name))
    return items


# ------------------------------------------------------------
# 주가 받기
# ------------------------------------------------------------
def download(symbol, tries=3):
    """일별 주가와 부가 정보를 받습니다. 못 받으면 (빈 표, {})"""
    for n in range(tries):
        try:
            t = yf.Ticker(symbol)
            df = t.history(period="1y", interval="1d", auto_adjust=False)
            meta = getattr(t, "history_metadata", None) or {}
            if df is not None and not df.empty:
                df = df[["Close", "Volume"]].dropna(subset=["Close"])
                tzname = meta.get("exchangeTimezoneName") or "UTC"
                df.index = df.index.tz_convert(tzname).tz_localize(None).normalize()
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
        best = (None, pd.DataFrame(), {})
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


def day_label(d):
    return f"{d.month}월 {d.day}일({WEEKDAY[d.weekday()]})"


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


def draw_chart(df, cur, path, color):
    start = df.index[-1] - pd.DateOffset(months=CHART_MONTHS)
    s = df.loc[df.index >= start, "Close"]

    fig, ax = plt.subplots(figsize=(7.2, 4.6), dpi=150)
    ax.plot(s.index, s.values, color="#111111", linewidth=4)
    ax.fill_between(s.index, s.values, s.min() - (s.max() - s.min()) * 0.08,
                    color="#111111", alpha=0.06)
    # 오른쪽 끝(마지막 가격)에 큰 점
    ax.plot(s.index[-1], s.values[-1], "o", markersize=16, color=color, zorder=5)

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
    lo = s.min() - (s.max() - s.min()) * 0.08
    ax.set_ylim(lo, s.max() + (s.max() - s.min()) * 0.08)
    ax.margins(x=0.02)
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)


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

    rows, sections, ok = [], [], 0
    status = []  # 점검용: 종목별로 어느 날까지 받았는지
    for i, (code, name) in enumerate(read_list(), start=1):
        print(f"[{code}] 받는 중...", end=" ", flush=True)
        symbol, df, meta = resolve(code)
        if not name:
            name = meta.get("shortName") or meta.get("longName") or code
        name_h = html.escape(name)
        if symbol is None or len(df) < 2:
            print("못 받음")
            rows.append(f'<a class="row" href="#s{i}"><span class="n">{name_h}</span>'
                        f'<span class="c flat">정보 없음</span></a>')
            sections.append(f'<section id="s{i}"><h2>{name_h}</h2>'
                            f'<p class="sub">오늘은 이 종목 가격을 받아 오지 못했어요.</p></section>')
            continue

        cur = currency_of(symbol, meta)
        rmt = to_datetime(meta.get("regularMarketTime"), "Asia/Seoul")
        status.append({"code": code, "symbol": symbol, "last_day": str(df.index[-1].date()),
                       "last_close": float(df["Close"].iloc[-1]),
                       "market_price": meta.get("regularMarketPrice"),
                       "market_time_kst": rmt.isoformat() if rmt else None})
        last, prev = float(df["Close"].iloc[-1]), float(df["Close"].iloc[-2])
        diff, pct = last - prev, (last / prev - 1) * 100
        if abs(pct) < 0.005:
            cls, color, arrow, words = "flat", FLAT_COLOR, "", "어제와 같아요"
        elif diff > 0:
            cls, color, arrow, words = "up", UP_COLOR, "▲", f"{money(abs(diff), cur)} 올랐어요"
        else:
            cls, color, arrow, words = "down", DOWN_COLOR, "▼", f"{money(abs(diff), cur)} 내렸어요"

        chart = f"charts/{symbol.replace('.', '_')}.png"
        draw_chart(df, cur, os.path.join(OUT_DIR, chart), color)
        when = day_label(df.index[-1])
        stamp = int(time.time())
        ok += 1
        print(f"완료 ({symbol}, {when}, {pct:+.2f}%)")

        rows.append(
            f'<a class="row" href="#s{i}"><span class="n">{name_h}</span>'
            f'<span class="c {cls}">{arrow} {abs(pct):.1f}%</span></a>')
        sections.append(f"""
<section id="s{i}">
  <h2>{name_h}</h2>
  <p class="price">{money(last, cur)}</p>
  <p class="chg {cls}">{arrow} {words}<br><span class="pct">({pct:+.1f}%)</span></p>
  <p class="sub">{when} 마감 가격, 그 전날과 비교</p>
  <img src="{chart}?v={stamp}" alt="{name_h} 최근 {CHART_MONTHS}개월 그래프" width="1080" height="690">
  <p class="sub">최근 {CHART_MONTHS}개월 그래프예요. 맨 오른쪽 점이 지금 가격이에요.</p>
  <a class="top" href="#top">맨 위로</a>
</section>""")

    if ok == 0:
        print("받은 종목이 하나도 없어서 페이지를 바꾸지 않아요.")
        sys.exit(1)

    now = datetime.now(KST)
    ampm = "오전" if now.hour < 12 else "오후"
    h12 = now.hour % 12 or 12
    updated = f"{now.month}월 {now.day}일({WEEKDAY[now.weekday()]}) {ampm} {h12}시 {now.minute}분"

    page = f"""<!DOCTYPE html>
<html lang="ko"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>오늘의 주가</title>
<meta name="theme-color" content="#c00000">
<meta name="apple-mobile-web-app-title" content="주가">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<link rel="apple-touch-icon" href="icon-180.png">
<link rel="icon" href="icon-192.png">
<link rel="manifest" href="manifest.webmanifest">
<style>
  * {{ box-sizing: border-box; }}
  body {{ margin: 0; padding: 16px 16px 40px; background: #fff; color: #000;
         font-family: -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", sans-serif;
         font-size: 22px; line-height: 1.45; -webkit-text-size-adjust: 100%; }}
  h1 {{ font-size: 34px; margin: 4px 0 2px; }}
  .upd {{ font-size: 20px; color: #333; margin: 0 0 14px; }}
  .list {{ border: 3px solid #000; border-radius: 14px; overflow: hidden; margin-bottom: 8px; }}
  .row {{ display: flex; justify-content: space-between; align-items: center; gap: 10px;
          padding: 16px 14px; color: #000; text-decoration: none; border-top: 2px solid #ccc;
          font-size: 25px; font-weight: 700; }}
  .row:first-child {{ border-top: 0; }}
  .row .c {{ white-space: nowrap; }}
  .hint {{ font-size: 18px; color: #444; margin: 0 0 18px; }}
  section {{ border-top: 6px solid #000; padding: 18px 0 26px; }}
  h2 {{ font-size: 32px; margin: 0 0 6px; }}
  .price {{ font-size: 40px; font-weight: 800; margin: 0; }}
  .chg {{ font-size: 30px; font-weight: 800; margin: 4px 0 6px; }}
  .pct {{ font-size: 26px; }}
  .up {{ color: {UP_COLOR}; }} .down {{ color: {DOWN_COLOR}; }} .flat {{ color: {FLAT_COLOR}; }}
  .sub {{ font-size: 19px; color: #333; margin: 6px 0; }}
  img {{ width: 100%; height: auto; display: block; margin: 10px 0 4px; }}
  .top {{ display: inline-block; font-size: 20px; color: #000; margin-top: 6px; }}
  .btn {{ display: block; width: 100%; margin: 24px 0 10px; padding: 18px; font-size: 24px; font-weight: 700;
          border: 3px solid #000; border-radius: 14px; background: #f3f3f3; color: #000; }}
  .foot {{ font-size: 17px; color: #555; }}
</style></head>
<body id="top">
<h1>오늘의 주가</h1>
<p class="upd">{updated}에 새로 받았어요</p>
<div class="list">{''.join(rows)}</div>
<p class="hint">종목 이름을 누르면 자세히 볼 수 있어요.</p>
{''.join(sections)}
<button class="btn" onclick="location.reload()">다시 불러오기</button>
<p class="foot">평일 아침·저녁에 자동으로 새로 받아요. 지난 가격을 보여 줄 뿐, 앞으로를 예측하지 않아요. 자료: 야후 파이낸스</p>
<script>
  // 홈 화면 아이콘으로 다시 열었을 때 오래된 화면이면 새로 불러옵니다
  var loaded = Date.now();
  document.addEventListener("visibilitychange", function () {{
    if (document.visibilityState === "visible" && Date.now() - loaded > 30 * 60 * 1000) location.reload();
  }});
</script>
</body></html>"""

    with open(os.path.join(OUT_DIR, "index.html"), "w", encoding="utf-8") as f:
        f.write(page)
    with open(os.path.join(OUT_DIR, "status.json"), "w", encoding="utf-8") as f:
        json.dump({"updated_kst": now.isoformat(), "items": status}, f, ensure_ascii=False, indent=1)
    # GitHub Pages 가 파일을 그대로 쓰도록
    open(os.path.join(OUT_DIR, ".nojekyll"), "w").close()
    print(f"\n완료: {ok}개 종목, {updated}")


if __name__ == "__main__":
    build()
