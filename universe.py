# -*- coding: utf-8 -*-
"""
universe.py  ―  지금 상장된 전체 종목 목록(기록/전체종목.json)을 만듭니다.

- 국내: 한국거래소 상장법인 목록(코스피·코스닥)과 네이버 금융 ETF 목록
- 미국: 나스닥 트레이더 종목 목록(나스닥·뉴욕증권거래소 등, 보통주와 ETF)
  워런트·유닛·권리·우선주·시험용 종목은 뺍니다.
- GitHub Actions 가 매주 한 번 실행해서 저장소에 다시 올립니다.
- 한쪽 출처를 못 받으면 그쪽은 지난번 목록을 그대로 씁니다.

결과 한 줄: [코드, 이름, 시장, 종류]
  시장: KS(코스피) KQ(코스닥) US(미국)   종류: S(주식) E(ETF)
"""

import json
import os
import re
import sys
import time
import urllib.request
from datetime import datetime
from zoneinfo import ZoneInfo

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "기록", "전체종목.json")
UA = "Mozilla/5.0 (compatible; daily-stock-page/1.0)"
KST = ZoneInfo("Asia/Seoul")


def get(url, enc="utf-8", tries=3):
    for n in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read().decode(enc, "replace")
        except Exception as e:
            print(f"  다시 시도 ({n + 1}) {url}: {e}", flush=True)
            time.sleep(5 * (n + 1))
    return None


def strip(s):
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", s or "")).strip()


def korea():
    out = []
    for mtype, mk in (("stockMkt", "KS"), ("kosdaqMkt", "KQ")):
        html = get("https://kind.krx.co.kr/corpgeneral/corpList.do?method=download&marketType=" + mtype, "euc-kr")
        if not html:
            return None
        n0 = len(out)
        for row in re.findall(r"<tr[^>]*>(.*?)</tr>", html, re.S):
            cells = [strip(c) for c in re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)]
            if len(cells) < 3:
                continue
            code = next((c for c in cells[1:4] if re.fullmatch(r"\d{6}", c)), None)
            if code and cells[0]:
                out.append([code, cells[0], mk, "S"])
        print(f"국내 {mk}: {len(out) - n0}개", flush=True)
        if len(out) == n0:
            return None
    raw = get("https://finance.naver.com/api/sise/etfItemList.nhn", "euc-kr")
    try:
        etfs = json.loads(raw)["result"]["etfItemList"]
        n0 = len(out)
        for e in etfs:
            code, name = str(e.get("itemcode", "")), (e.get("itemname") or "").strip()
            if re.fullmatch(r"\d{6}", code) and name:
                out.append([code, name, "KS", "E"])
        print(f"국내 ETF: {len(out) - n0}개", flush=True)
    except Exception as e:
        print(f"국내 ETF 목록 못 받음: {e}", flush=True)
    return out


BAD_NAME = re.compile(r"\b(warrants?|units?|rights?|preferred|depositary shares? representing|notes due|debentures?|% )", re.I)


def usa():
    out, seen = [], set()
    srcs = (("nasdaqlisted.txt", "Symbol", "ETF", "Test Issue"),
            ("otherlisted.txt", "ACT Symbol", "ETF", "Test Issue"))
    for fname, symcol, etfcol, testcol in srcs:
        txt = get("https://www.nasdaqtrader.com/dynamic/SymDir/" + fname)
        if not txt:
            return None
        lines = [l for l in txt.splitlines() if l and not l.startswith("File Creation Time")]
        head = lines[0].split("|")
        ix = {h: i for i, h in enumerate(head)}
        n0 = len(out)
        for l in lines[1:]:
            p = l.split("|")
            if len(p) < len(head):
                continue
            sym, name = p[ix[symcol]].strip(), p[ix["Security Name"]].strip()
            if p[ix[testcol]].strip() == "Y" or not sym or not name:
                continue
            if not re.fullmatch(r"[A-Z]{1,5}(\.[A-Z])?", sym):
                continue  # 우선주($), 워런트 등 특수 기호
            etf = p[ix[etfcol]].strip() == "Y"
            if not etf and BAD_NAME.search(name):
                continue
            sym = sym.replace(".", "-")  # 야후 기호: BRK.B -> BRK-B
            if sym in seen:
                continue
            seen.add(sym)
            name = re.sub(r"\s+-\s+(Class [A-Z] )?(Common Stock|Ordinary Shares?|Common Shares?|American Depositary Shares?).*$", "", name, flags=re.I)
            name = re.sub(r"\s+(Common Stock|Ordinary Shares?)$", "", name, flags=re.I).strip()
            out.append([sym, name[:60], "US", "E" if etf else "S"])
        print(f"미국 {fname}: {len(out) - n0}개", flush=True)
        if len(out) == n0:
            return None
    return out


def main():
    old = {}
    if os.path.exists(OUT):
        with open(OUT, encoding="utf-8") as f:
            old = json.load(f)
    rows_old = old.get("rows", [])
    kr, us = korea(), usa()
    if kr is None:
        print("국내 목록을 못 받아 지난번 것을 씁니다.")
        kr = [r for r in rows_old if r[2] in ("KS", "KQ")]
    if us is None:
        print("미국 목록을 못 받아 지난번 것을 씁니다.")
        us = [r for r in rows_old if r[2] == "US"]
    rows = kr + us
    if len(rows) < 1000:
        print(f"종목이 {len(rows)}개뿐이라 저장하지 않아요.")
        sys.exit(1)
    now = datetime.now(KST)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump({"updated": now.strftime("%Y-%m-%d"), "rows": rows}, f, ensure_ascii=False, separators=(",", ":"))
    print(f"완료: 국내 {len(kr)}개, 미국 {len(us)}개, 모두 {len(rows)}개")


if __name__ == "__main__":
    main()
