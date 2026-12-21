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
import urllib.parse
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


KO_FILE = os.path.join(HERE, "기록", "미국한글이름.json")
# 이름을 옮기기 전에 떼어 낼 꼬리말(주식 종류 설명)
TAIL = re.compile(r"\s*(-\s*)?(Closed End Fund|Common Stock|Ordinary Shares?|Class [A-C]( Common Stock| Ordinary Shares?)?|"
                  r"American Depositary Shares?.*|ADS.*|Sponsored ADR.*|New|Common Shares?|Shares of Beneficial Interest)\s*$", re.I)
KO_TAIL = re.compile(r"\s*(주식회사|㈜|\(주\)|유한회사|코퍼레이션|인코포레이티드|주식|보통주|클래스 ?[A-C에이비씨]|Inc\.?|Corp\.?|plc|PLC|N\.V\.|S\.A\.|\(The\)|\([^()]*[A-Za-z][^()]*\)|회사|공사)\s*$")
KO_HEAD = re.compile(r"^\s*(주식회사|㈜|\(주\))\s*")


def clean_en(name):
    n = name.strip().rstrip(",").strip()
    for _ in range(3):
        n2 = TAIL.sub("", n).strip().rstrip(",").strip()
        if n2 == n:
            break
        n = n2
    return n or name


def gtrans_lines(lines):
    """여러 줄을 한 번에 한국어로 옮깁니다. 줄 수가 안 맞으면 None."""
    url = "https://translate.googleapis.com/translate_a/single"
    body = urllib.parse.urlencode({"client": "gtx", "sl": "en", "tl": "ko", "dt": "t", "q": "\n".join(lines)}).encode()
    for n in range(3):
        try:
            req = urllib.request.Request(url, data=body, headers={"User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded"})
            with urllib.request.urlopen(req, timeout=40) as r:
                data = json.loads(r.read().decode("utf-8"))
            out = "".join(seg[0] for seg in data[0] if seg and seg[0]).split("\n")
            return [o.strip() for o in out] if len(out) == len(lines) else None
        except Exception as e:
            print(f"  번역 다시 시도 ({n + 1}): {e}", flush=True)
            time.sleep(3 * (n + 1))
    return None


def tidy_ko(k):
    k = KO_HEAD.sub("", k or "")
    for _ in range(3):
        k2 = KO_TAIL.sub("", k).strip().rstrip(",").strip()
        if k2 == k:
            break
        k = k2
    return k


# 번역이 안 되거나 다르게 부르는 종목: 티커 → [화면 이름, 찾을 때 쓰는 다른 이름들]
KO_OVERRIDE = {
    "LAES": ["씰SQ", "실SQ 실스크 씰스크 씰에스큐 실에스큐 SEALSQ"],
}


def korean_names(us):
    """미국 주식 이름을 한국어로 옮겨(예: Plug Power → 플러그 파워) 한글로도 찾을 수 있게 합니다. 한 번 옮긴 이름은 저장해 둡니다."""
    cache = {}
    if os.path.exists(KO_FILE):
        with open(KO_FILE, encoding="utf-8") as f:
            cache = json.load(f)
    todo = []
    for r in us:
        if r[3] != "S":
            continue
        en = clean_en(r[1])
        if r[0] in cache and cache[r[0]][0] == en:
            continue
        todo.append((r[0], en))
    print(f"미국 주식 한글 이름: 저장된 것 {len(cache)}개, 새로 옮길 것 {len(todo)}개", flush=True)
    t0 = time.time()
    for i in range(0, len(todo), 60):
        if time.time() - t0 > 480:
            print("  시간이 오래 걸려 나머지는 다음에 옮겨요.", flush=True)
            break
        part = todo[i:i + 60]
        got = gtrans_lines([p[1] for p in part])
        if got is None:   # 줄 수가 어긋나면 하나씩
            got = []
            for p in part:
                g = gtrans_lines([p[1]])
                got.append(g[0] if g else "")
        for (code, en), ko in zip(part, got):
            ko = tidy_ko(ko)
            if ko and re.search("[가-힣]", ko):
                cache[code] = [en, ko]
        time.sleep(0.4)
    with open(KO_FILE, "w", encoding="utf-8") as f:
        json.dump(cache, f, ensure_ascii=False, separators=(",", ":"))
    n = 0
    for r in us:
        if r[0] in KO_OVERRIDE:
            r.extend(KO_OVERRIDE[r[0]])
            n += 1
            continue
        if r[0] in cache and r[3] == "S":
            k = tidy_ko(cache[r[0]][1])
            if k:
                r.append(k)
            n += 1
    print(f"한글 이름 붙인 미국 주식: {n}개", flush=True)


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
    us = [r[:4] for r in us]
    try:
        korean_names(us)
    except Exception as e:
        print(f"한글 이름을 못 붙였어요: {e}", flush=True)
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
