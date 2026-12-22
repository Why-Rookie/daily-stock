# -*- coding: utf-8 -*-
"""
should_run.py  ―  예약 실행이 이번 장 마감 가격을 이미 받았는지 봅니다.

GitHub 예약 실행은 몇 시간씩 늦어지거나 빠지는 일이 있어서, 장 마감 뒤에 30분마다 예약을 여러 번 걸어 두고,
이미 그 장 가격을 받았으면 이 파일이 "건너뛰기"를 알려 줍니다. 손으로 돌리거나 파일을 바꿔 돌 때는 늘 실행합니다.
  - 국내: 평일 오후 4시 마감. 4시 10분부터 받을 수 있음
  - 미국: 화~토 오전 6시 마감(겨울 기준). 6시 40분부터 받을 수 있음
시장마다 가장 최근 마감 뒤에 받은 적이 있는지 보므로, 예약이 자정을 넘겨 늦게 돌아도 밀린 가격을 받습니다.
시장마다 받은 시각은 prices_all.py 가 px/meta.json 의 "got" 에 적습니다.
결과는 GITHUB_OUTPUT 에 run=true/false 로 적습니다.
"""
import json
import os
import subprocess
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

KST = ZoneInfo("Asia/Seoul")


# 시장: (마감 요일들(월=0), 마감 시각, 마감 뒤 몇 분부터 받을지)
CLOSES = {"kr": ((0, 1, 2, 3, 4), 16, 10), "us": ((1, 2, 3, 4, 5), 6, 40)}
NAMES = {"kr": "국내", "us": "미국"}


def last_close(market, now):
    """지금 받을 수 있는 가장 최근 장 마감 시각"""
    days, hour, wait = CLOSES[market]
    for back in range(8):
        t = (now - timedelta(days=back)).replace(hour=hour, minute=0, second=0, microsecond=0)
        if t.weekday() in days and now >= t + timedelta(minutes=wait):
            return t


def stale(now, got):
    """마지막 장 마감 가격을 아직 못 받은 시장들. got: {"kr": 받은 시각, "us": ...}"""
    return [m for m in CLOSES if got.get(m) is None or got[m] < last_close(m, now)]


def read_got(meta):
    """px/meta.json 내용 → 시장마다 받은 시각"""
    out = {}
    for m, v in (meta.get("got") or {}).items():
        try:
            out[m] = datetime.fromisoformat(v)
        except (TypeError, ValueError):
            pass
    return out


def last_got():
    try:
        subprocess.run(["git", "fetch", "-q", "--depth", "1", "origin", "gh-pages"], check=True)
        raw = subprocess.run(["git", "show", "FETCH_HEAD:px/meta.json"], check=True, capture_output=True).stdout
        return read_got(json.loads(raw))
    except Exception as e:
        print("지난번 받은 시각을 못 읽음:", e)
        return {}


def main():
    now = datetime.now(KST)
    event = os.environ.get("EVENT", "")
    if event != "schedule":
        run, why = True, f"{event} 실행"
    else:
        got = last_got()
        late = stale(now, got)
        run = bool(late)
        why = ", ".join(NAMES[m] for m in late) + " 장 마감 가격" if late else "마지막 장 마감 가격을 이미 받음"
        print(f"지금 {now:%m-%d %H:%M}, 마지막으로 받은 때 " + ", ".join(f"{NAMES[m]} {t:%m-%d %H:%M}" for m, t in got.items()))
    print(("실행" if run else "건너뜀") + ": " + why)
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a") as f:
            f.write(f"run={'true' if run else 'false'}\n")


if __name__ == "__main__":
    main()
