# -*- coding: utf-8 -*-
"""
predict.py  ―  예상·추천·모의 투자 계산 (build_site.py 가 불러 씁니다)

모든 숫자는 "지난 기록을 세어 본 참고 숫자"입니다. 앞날을 약속하지 않으며 투자 권유가 아닙니다.

1) 7일 뒤·한 달 뒤 예상
   - 오를 가능성: 지난 5년 중 지금과 흐름이 비슷했던 날(한 달·석 달 평균가 위아래, 지난 1주일 오르내림)이
     그 뒤 올랐는지 센 비율.
   - 가격 범위: 요즘 하루하루 흔들리는 크기(최근 60일 변동성)에 맞춰 범위를 정합니다.
     조용한 종목은 좁게, 많이 흔들리는 종목은 넓게 나옵니다.
     "좁은 범위"(비슷했던 과거 10번 중 5번, 50%)와 "넓은 범위"(10번 중 8번, 80%)를 내고,
     지난 2년 동안 실제로 그 범위 안에 들어온 비율도 같이 셉니다.
2) 크게 오를 가능성(성장 가능성)
   - 1년 흐름(최근 1달 뺀 12개월 수익률), 장기 추세(200일 평균 대비), 실적 성장(매출·이익 증가율),
     전문가 목표가(상승 여력)를 전체 종목 안에서 순위로 바꿔 평균 낸 점수.
3) 기간별 추천
   - 7일·30일: 위 1)의 오를 가능성이 높은 순. 같은 방법을 지난 2년에 적용해 본 결과를 함께 보여 줍니다.
   - 1년: 위 2)의 점수가 높은 순. 가격으로 만든 부분은 지난 기록으로 시험해 봅니다.
   - 10년·20년: 개별 종목 대신 지수(ETF)를 지난 수십 년 기록으로 봅니다.
4) 모의 투자: 날마다 7일·30일 추천을 그날 가격과 함께 적어 두고, 기간이 지나면 실제 가격과 비교합니다.
"""

import json
import os
from datetime import date, datetime, timedelta

import numpy as np
from datetime import timezone
import pandas as pd

MIN_SAME = 40          # 비슷한 날이 이보다 적으면 전체 날로 계산
TEST_DAYS = 500        # 지난 2년(거래일)으로 시험
VOL_DAYS = 60          # 요즘 흔들림을 잴 기간
HORIZONS = {"d7": 5, "d30": 20}   # 7일 ≈ 거래일 5일, 30일 ≈ 거래일 20일
BIG_UP = 0.10        # "크게 오름" 기준: 한 달에 10%
UPSIDE_MAX = 2.0      # 목표가가 +200% 넘게 높으면 점수에서 뺌
EV_KEYS = ("n", "mid", "lo50", "hi50", "hit", "always")  # 모의 투자에 함께 적는 근거
PICK_N = 5             # 기간별로 고를 종목 수
SEED_MONEY = 1_000_000 # 모의 투자 원금(원)


def _states(c):
    ma20, ma60 = c.rolling(20).mean(), c.rolling(60).mean()
    r5 = c / c.shift(5) - 1
    valid = ma60.notna() & r5.notna()
    s = ((c > ma20).astype(int) * 4 + (c > ma60).astype(int) * 2 + (r5 > 0).astype(int)).astype(float)
    return s.where(valid)


def state_words(code):
    return ", ".join([
        "최근 한 달 평균가보다 " + ("높고" if code & 4 else "낮고"),
        "석 달 평균가보다 " + ("높고" if code & 2 else "낮고"),
        "지난 1주일 동안 " + ("올랐던" if code & 1 else "내렸던"),
    ]) + " 때"


def _horizon(c, s, sig, H):
    """한 기간(H 거래일)의 예상과, 날마다 그날까지만 보고 낸 '오를 가능성'(시험용) 줄."""
    arr = c.to_numpy(float)
    n = len(arr)
    lr = np.full(n, np.nan)
    if n > H:
        lr[: n - H] = np.log(arr[H:] / arr[: n - H])
    sh = sig * np.sqrt(H)
    z = lr / sh
    s_arr = s.to_numpy()

    cnt = np.zeros(8); upc = np.zeros(8); sumr = np.zeros(8)
    tot = up_tot = 0
    zl = [[] for _ in range(8)]; zall = []
    p_ser = np.full(n, np.nan)
    hits = tries = always = 0
    c50 = c80 = ctries = 0
    start = max(0, n - H - TEST_DAYS)
    for i in range(n):
        j = i - H
        if j >= 0 and not np.isnan(s_arr[j]) and not np.isnan(lr[j]):
            k = int(s_arr[j]); up = lr[j] > 0
            cnt[k] += 1; upc[k] += up; sumr[k] += lr[j]; tot += 1; up_tot += up
            if not np.isnan(z[j]):
                zl[k].append(z[j]); zall.append(z[j])
        if np.isnan(s_arr[i]) or tot < 120:
            continue
        k = int(s_arr[i])
        p = upc[k] / cnt[k] if cnt[k] >= MIN_SAME else up_tot / tot
        p_ser[i] = p
        if i < start or np.isnan(lr[i]):
            continue
        went = lr[i] > 0
        hits += (p >= 0.5) == went; always += went; tries += 1
        if (i - start) % 3 == 0 and not np.isnan(sh[i]) and len(zall) >= 120:
            zz = zl[k] if len(zl[k]) >= MIN_SAME else zall
            q = np.quantile(zz, [0.1, 0.25, 0.75, 0.9])
            v = lr[i] / sh[i]
            c50 += q[1] <= v <= q[2]; c80 += q[0] <= v <= q[3]; ctries += 1

    if np.isnan(s_arr[-1]) or tot < 120 or np.isnan(sh[-1]):
        return None, p_ser, lr
    k = int(s_arr[-1])
    known = ~np.isnan(s_arr) & ~np.isnan(lr)
    same = known & (s_arr == k)
    used_all = int(same.sum()) < MIN_SAME
    pool = known if used_all else same
    pr = lr[pool]
    zz = np.array(zl[k] if len(zl[k]) >= MIN_SAME else zall)
    q10, q25, q50, q75, q90 = np.quantile(zz, [0.1, 0.25, 0.5, 0.75, 0.9])
    last = arr[-1]
    f = lambda qq: float(last * np.exp(qq * sh[-1]))
    out = {
        "p_up": float((pr > 0).mean()), "n": int(pool.sum()), "n_up": int((pr > 0).sum()), "used_all": bool(used_all),
        "mid": f(q50), "lo50": f(q25), "hi50": f(q75), "lo80": f(q10), "hi80": f(q90),
        "cov50": (c50 / ctries) if ctries else None, "cov80": (c80 / ctries) if ctries else None,
        "hit_rate": (hits / tries) if tries else None, "always_up_rate": (always / tries) if tries else None,
        "tries": int(tries),
    }
    if H >= 20:
        big = np.log(1 + BIG_UP)
        out["p_big"] = float((pr > big).mean())
        out["base_big"] = float((lr[known] > big).mean())
    return out, p_ser, lr


def forecast(df):
    """종목 하나의 7일·30일 예상. (화면용 dict, 시험용 줄들)"""
    c = df["Close"].astype(float)
    if len(c) < 200:
        return None, None
    s = _states(c)
    sig = np.log(c).diff().rolling(VOL_DAYS).std().to_numpy()
    res, series = {}, {}
    for key, H in HORIZONS.items():
        o, p_ser, lr = _horizon(c, s, sig, H)
        series[key] = (pd.Series(p_ser, index=c.index), pd.Series(np.exp(lr) - 1, index=c.index))
        if o:
            res[key] = o
    if not res:
        return None, series
    res["state_words"] = state_words(int(s.iloc[-1])) if not np.isnan(s.iloc[-1]) else ""
    return res, series


# ------------------------------------------------------------
# 크게 오를 가능성(성장) 재료
# ------------------------------------------------------------
def price_factors(c):
    """가격으로 만든 재료: 1년 흐름(최근 1달 뺌), 200일 평균 대비, 1년 흔들림, 1년 최대 낙폭"""
    c = c.astype(float)
    out = {"mom": None, "ma200": None, "vol": None, "mdd": None}
    if len(c) >= 253:
        out["mom"] = float(c.iloc[-22] / c.iloc[-253] - 1)
    if len(c) >= 200:
        out["ma200"] = float(c.iloc[-1] / c.tail(200).mean() - 1)
    y = c.tail(252)
    if len(y) > 60:
        out["vol"] = float(np.log(y).diff().std() * np.sqrt(252))
        out["mdd"] = float((y / y.cummax() - 1).min())
    return out


REC_KO = {"strong_buy": "적극 매수", "buy": "매수", "hold": "보유", "underperform": "비중 축소",
          "sell": "매도", "strong_sell": "적극 매도", "none": ""}


def info_factors(info, last):
    """야후 파이낸스 기업 정보: 매출·이익 증가율, 전문가 목표가"""
    def num(k):
        v = info.get(k)
        try:
            v = float(v)
            return v if np.isfinite(v) else None
        except Exception:
            return None
    out = {"rev_g": num("revenueGrowth"), "earn_g": num("earningsGrowth"),
           "target": num("targetMeanPrice"), "n_an": int(num("numberOfAnalystOpinions") or 0),
           "rec": REC_KO.get(str(info.get("recommendationKey") or "none").lower(), ""),
           "t_hi": num("targetHighPrice"), "t_lo": num("targetLowPrice")}
    mrq = num("mostRecentQuarter")
    out["mrq"] = datetime.fromtimestamp(mrq, timezone.utc).strftime("%Y-%m-%d") if mrq else None
    out["upside"] = (out["target"] / last - 1) if (out["target"] and last and out["n_an"] >= 3) else None
    if out["upside"] is None:
        out["target"] = out["t_hi"] = out["t_lo"] = None
    # 목표가가 지금 가격의 3배를 넘으면 오래된 값이거나 소수 의견일 수 있어 점수에서 뺍니다(화면에는 보여 줌)
    out["upside_out"] = bool(out["upside"] is not None and out["upside"] > UPSIDE_MAX)
    return out


def _rank(values):
    """값 목록 → 0~1 순위(높을수록 1). None 은 None."""
    idx = [i for i, v in enumerate(values) if v is not None and np.isfinite(v)]
    out = [None] * len(values)
    if len(idx) < 3:
        return out
    order = pd.Series([values[i] for i in idx]).rank(pct=True, method="average").tolist()
    for i, r in zip(idx, order):
        out[i] = float(r)
    return out


def growth_scores(items):
    """items 마다 it['g'] (재료)를 보고 점수(0~100)와 순위를 붙입니다."""
    ok = [it for it in items if not it.get("error") and it.get("g")]
    g = [it["g"] for it in ok]
    r_mom = _rank([x.get("mom") for x in g])
    r_ma = _rank([x.get("ma200") for x in g])
    r_rev = _rank([x.get("rev_g") for x in g])
    r_earn = _rank([x.get("earn_g") for x in g])
    r_up = _rank([None if x.get("upside_out") else x.get("upside") for x in g])
    raw = []
    for i, x in enumerate(g):
        fin = [v for v in (r_rev[i], r_earn[i]) if v is not None]
        parts = {"mom": r_mom[i], "ma200": r_ma[i], "fin": (sum(fin) / len(fin)) if fin else None, "upside": r_up[i]}
        x["ranks"] = {k: (round(v, 3) if v is not None else None) for k, v in parts.items()}
        have = [v for v in parts.values() if v is not None]
        raw.append(sum(have) / len(have) if len(have) >= 2 else None)
    final = _rank(raw)
    n = sum(1 for v in final if v is not None)
    order = sorted([i for i, v in enumerate(raw) if v is not None], key=lambda i: -raw[i])
    pos = {i: p + 1 for p, i in enumerate(order)}
    for i, x in enumerate(g):
        if final[i] is None:
            x["score"] = None
            continue
        x["score"] = round(final[i] * 100)
        x["rank"] = pos[i]
        x["of"] = n
        x["grade"] = "높은 편" if final[i] >= 2 / 3 else ("보통" if final[i] >= 1 / 3 else "낮은 편")


# ------------------------------------------------------------
# 지난 기록으로 시험하기 (전체 종목을 날짜별로 나란히 놓고)
# ------------------------------------------------------------
LEVERAGED = ("3배", "2배")


def _eligible(it):
    return not it.get("error") and not any(w in it["name"] for w in LEVERAGED)


def backtest_short(series_by_code, items, key, H):
    """지난 2년, H 거래일마다 '오를 가능성' 높은 5종목을 골라 H일 들고 있었다면"""
    codes = [it["code"] for it in items if _eligible(it) and it["code"] in series_by_code
             and series_by_code[it["code"]].get(key) is not None]
    if len(codes) < 10:
        return None
    P = pd.DataFrame({c: series_by_code[c][key][0] for c in codes})
    F = pd.DataFrame({c: series_by_code[c][key][1] for c in codes})
    P = P.sort_index().ffill(limit=3)
    F = F.sort_index().ffill(limit=3)
    dates = P.index[-(TEST_DAYS + H):-H] if len(P.index) > TEST_DAYS + H else P.index[:-H]
    dates = dates[::H]
    rows = []
    for d in dates:
        p, f = P.loc[d], F.loc[d]
        ok = p.notna() & f.notna()
        if ok.sum() < 10:
            continue
        pk = p[ok].sort_values(ascending=False, kind="mergesort").index[:PICK_N]
        rows.append((d, float(f[pk].mean()), float(f[ok].mean()), float((f[pk] > 0).mean())))
    return _bt_summary(rows, H)


def backtest_year(closes_by_code, items):
    """지난 기록에서 매달, 가격 점수(1년 흐름+200일 추세) 상위 5종목을 1년 들고 있었다면"""
    codes = [it["code"] for it in items if _eligible(it) and it.get("kind") == "주식" and it["code"] in closes_by_code]
    if len(codes) < 10:
        return None
    C = pd.DataFrame({c: closes_by_code[c] for c in codes}).sort_index().ffill(limit=3)
    mom = C.shift(21) / C.shift(252) - 1
    ma = C / C.rolling(200, min_periods=200).mean() - 1
    fwd = C.shift(-252) / C - 1
    rows = []
    for d in C.index[252::21]:
        m, a, f = mom.loc[d], ma.loc[d], fwd.loc[d]
        ok = m.notna() & a.notna() & f.notna()
        if ok.sum() < 10:
            continue
        sc = (m[ok].rank(pct=True) + a[ok].rank(pct=True)) / 2
        pk = sc.sort_values(ascending=False, kind="mergesort").index[:PICK_N]
        rows.append((d, float(f[pk].mean()), float(f[ok].mean()), float((f[pk] > 0).mean())))
    s = _bt_summary(rows, 252, compound=False)
    return s


def _bt_summary(rows, H, compound=True):
    if len(rows) < 6:
        return None
    pick = np.array([r[1] for r in rows]); univ = np.array([r[2] for r in rows])
    out = {
        "periods": len(rows), "from": str(rows[0][0].date()), "to": str(rows[-1][0].date()),
        "avg_pick": float(pick.mean()), "avg_univ": float(univ.mean()),
        "win": float((pick > univ).mean()), "up": float((pick > 0).mean()), "up_univ": float((univ > 0).mean()),
        "stock_up": float(np.mean([r[3] for r in rows])),
    }
    if compound:
        out["money_pick"] = float(SEED_MONEY * np.prod(1 + pick))
        out["money_univ"] = float(SEED_MONEY * np.prod(1 + univ))
    return {k: (round(v, 4) if isinstance(v, float) and abs(v) < 100 else (round(v) if isinstance(v, float) else v)) for k, v in out.items()}


# ------------------------------------------------------------
# 기간별 추천
# ------------------------------------------------------------
def short_picks(items, key):
    cands = [it for it in items if _eligible(it) and it.get("fc") and it["fc"].get(key)]
    cands.sort(key=lambda it: (-it["fc"][key]["p_up"], -(it["fc"][key]["mid"] / it["last"] - 1) if it["last"] else 0))
    out = []
    for it in cands[:PICK_N]:
        f = it["fc"][key]
        out.append({"code": it["code"], "p_up": f["p_up"], "n": f["n"], "mid": f["mid"],
                    "lo50": f["lo50"], "hi50": f["hi50"], "hit": f["hit_rate"], "always": f["always_up_rate"]})
    return out


def year_picks(items):
    cands = [it for it in items if _eligible(it) and it.get("kind") == "주식" and it.get("g") and it["g"].get("score") is not None]
    cands.sort(key=lambda it: -it["g"]["score"])
    return [{"code": it["code"], "score": it["g"]["score"]} for it in cands[:PICK_N]]


# ------------------------------------------------------------
# 10년·20년: 지수의 긴 기록
# ------------------------------------------------------------
LONG_GROUPS = [
    # (무엇, 긴 기록에 쓸 야후 기호, 배당 포함 여부, 살 수 있는 종목 코드들)
    ("미국 대표 500개 기업(S&P500)", "^GSPC", False, ["VOO", "SPY", "360750"]),
    ("미국 나스닥 100개 기업", "^NDX", False, ["QQQ", "133690"]),
    ("미국 배당 많이 주는 기업", "SCHD", True, ["SCHD"]),
    ("한국 코스피", "^KS11", False, ["069500"]),
    ("미국 반도체 기업", "^SOX", False, ["SOXX"]),
    ("금", "GC=F", False, ["GLD"]),
    ("미국 장기 국채", "TLT", True, ["TLT"]),
]


def long_stats(monthly, years):
    """월말 가격 줄 → 아무 달에 사서 years 년 들고 있었다면"""
    m = monthly.dropna()
    k = years * 12
    if len(m) <= k + 12:
        return None
    tot = (m.shift(-k) / m - 1).dropna()
    cagr = (1 + tot) ** (1 / years) - 1
    return {"windows": int(len(cagr)), "since": int(m.index[0].year),
            "med": round(float(cagr.median()), 4), "worst": round(float(cagr.min()), 4), "best": round(float(cagr.max()), 4),
            "loss": round(float((tot < 0).mean()), 4),
            "med_money": round(float(SEED_MONEY * (1 + tot.median()))), "worst_money": round(float(SEED_MONEY * (1 + tot.min())))}


def long_term(download_monthly, items_by_code):
    out = []
    for label, sym, divs, codes in LONG_GROUPS:
        buy = [c for c in codes if c in items_by_code and not items_by_code[c].get("error")]
        if not buy:
            continue
        try:
            m = download_monthly(sym)
        except Exception:
            m = None
        if m is None or len(m) < 150:
            continue
        g = {"label": label, "symbol": sym, "divs": divs, "codes": buy,
             "y10": long_stats(m, 10), "y20": long_stats(m, 20)}
        if g["y10"]:
            out.append(g)
    for k in ("y10", "y20"):
        ranked = sorted([g for g in out if g[k] and g[k]["windows"] >= 24], key=lambda g: -g[k]["med"])
        for i, g in enumerate(ranked):
            g[k]["rank"] = i + 1
    return out


# ------------------------------------------------------------
# 모의 투자 기록
# ------------------------------------------------------------
def _price_on_or_after(it, day):
    """day(날짜) 당일이나 그 뒤 첫 거래일 종가. 아직 없으면 None"""
    want = int(day.strftime("%y%m%d"))
    for d, v in zip(it.get("dates") or [], it.get("closes") or []):
        if d >= want and v is not None:
            return v, d
    return None, None


def update_sim(path, items, picks, today):
    """오늘 추천을 적고(하루 한 번), 기간이 지난 추천은 실제 가격으로 채점합니다."""
    try:
        with open(path, encoding="utf-8") as f:
            log = json.load(f)
        if not isinstance(log.get("entries"), list):
            raise ValueError
    except Exception:
        log = {"started": today.isoformat(), "entries": []}
    by = {it["code"]: it for it in items if not it.get("error")}
    ids = {e["id"] for e in log["entries"]}

    def evidence(it, p):
        """추천한 그날의 근거를 함께 적어 둡니다(나중에 화면에서 보여 줌)."""
        ev = {k: p[k] for k in EV_KEYS if p.get(k) is not None}
        g = it.get("g") or {}
        if g.get("score") is not None:
            ev["score"] = g["score"]; ev["grade"] = g.get("grade")
        if g.get("p_big") is not None:
            ev["p_big"] = g["p_big"]; ev["base_big"] = g.get("base_big")
        return {k: (round(v, 4) if isinstance(v, float) else v) for k, v in ev.items()}

    # 오늘 이미 적은 추천에 근거가 빠져 있으면 채움(근거 기록을 시작하기 전 기록)
    for e in log["entries"]:
        if e.get("date") == today.isoformat():
            src = {p["code"]: p for p in picks.get(e["h"]) or []}
            for p in e["picks"]:
                q = src.get(p["code"])
                if "n" not in p and q and p["code"] in by and abs(q["p_up"] - p.get("p_up", -1)) < 0.002:
                    p.update(evidence(by[p["code"]], q))
    for key, days in (("d7", 7), ("d30", 30)):
        eid = f"{today.isoformat()}-{key}"
        if eid in ids or not picks.get(key):
            continue
        ps = []
        for p in picks[key]:
            it = by.get(p["code"])
            if it and it.get("last"):
                ps.append({"code": it["code"], "name": it["name"], "cur": it["cur"], "price": it["last"],
                           "day": int(it["dates"][-1]) if it.get("dates") else None, "p_up": round(p["p_up"], 3),
                           **evidence(it, p)})
        if not ps:
            continue
        univ = {c: it["last"] for c, it in by.items() if it.get("last") and _eligible(it)}
        log["entries"].append({"id": eid, "date": today.isoformat(), "h": key, "days": days,
                               "due": (today + timedelta(days=days)).isoformat(),
                               "picks": ps, "univ": univ, "done": False})
    # 채점
    for e in log["entries"]:
        if e.get("done"):
            continue
        due = date.fromisoformat(e["due"])
        rets, now_rets = [], []
        for p in e["picks"]:
            it = by.get(p["code"])
            if not it:
                continue
            ex, exd = _price_on_or_after(it, due) if today >= due else (None, None)
            p["now"] = it["last"]
            p["ret_now"] = round(it["last"] / p["price"] - 1, 4)
            if ex is not None:
                p["exit"] = ex; p["exit_day"] = exd; p["ret"] = round(ex / p["price"] - 1, 4)
                rets.append(p["ret"])
            now_rets.append(p["ret_now"])
        e["ret_now"] = round(float(np.mean(now_rets)), 4) if now_rets else None
        # 종목이 목록에서 빠져 값을 못 받는 경우, 2주가 더 지나면 남은 종목만으로 채점
        late = today >= due + timedelta(days=14)
        if today >= due and rets and (len(rets) == len(e["picks"]) or late):
            u = []
            for c, px in e.get("univ", {}).items():
                it = by.get(c)
                if it:
                    ex, _ = _price_on_or_after(it, due)
                    if ex is not None and px:
                        u.append(ex / px - 1)
            e["ret"] = round(float(np.mean(rets)), 4)
            e["ret_univ"] = round(float(np.mean(u)), 4) if u else None
            e["done"] = True
    log["entries"] = log["entries"][-400:]
    with open(path, "w", encoding="utf-8") as f:
        json.dump(log, f, ensure_ascii=False, indent=0)
    return log


def sim_for_page(log):
    """화면에 보낼 모의 투자 요약(전체 가격표는 빼고)."""
    out = {"started": log.get("started"), "seed": SEED_MONEY, "entries": [], "sum": {}}
    for e in reversed(log["entries"]):
        out["entries"].append({k: v for k, v in e.items() if k != "univ"})
    for key in ("d7", "d30"):
        done = [e for e in log["entries"] if e["h"] == key and e.get("done")]
        if not done:
            out["sum"][key] = {"done": 0, "open": sum(1 for e in log["entries"] if e["h"] == key)}
            continue
        r = np.array([e["ret"] for e in done]); u = np.array([e["ret_univ"] if e.get("ret_univ") is not None else np.nan for e in done])
        out["sum"][key] = {"done": len(done), "open": sum(1 for e in log["entries"] if e["h"] == key and not e.get("done")),
                           "avg": float(r.mean()), "avg_univ": float(np.nanmean(u)) if np.isfinite(u).any() else None,
                           "up": float((r > 0).mean()), "win": float(np.nanmean(r > u)) if np.isfinite(u).any() else None,
                           "money": round(float(SEED_MONEY * (1 + r).mean()))}
    return out
