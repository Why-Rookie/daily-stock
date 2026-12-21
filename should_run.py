# -*- coding: utf-8 -*-
"""
should_run.py  ―  예약 실행이 이번 장 마감 가격을 이미 받았는지 봅니다.

GitHub 예약 실행은 몇 시간씩 늦어지거나 빠지는 일이 있어서, 장 마감 뒤에 30분마다 예약을 여러 번 걸어 두고,
이미 그 장 가격을 받았으면 이 파일이 "건너뛰기"를 알려 줍니다. 손으로 돌리거나 파일을 바꿔 돌 때는 늘 실행합니다.
  - 국내: 평일 오후 4시 10분(한국 시간) 뒤에는 그날 4시 이후에 만든 페이지가 있어야 함
  - 미국: 화~토 오전 6시 40분 뒤에는 그날 6시 이후에 만든 페이지가 있어야 함
결과는 GITHUB_OUTPUT 에 run=true/false 로 적습니다.
"""
import json
import os
import subprocess
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

KST = ZoneInfo("Asia/Seoul")


def last_built():
    try:
        subprocess.run(["git", "fetch", "-q", "--depth", "1", "origin", "gh-pages"], check=True)
        raw = subprocess.run(["git", "show", "FETCH_HEAD:status.json"], check=True, capture_output=True).stdout
        return datetime.fromisoformat(json.loads(raw)["updated_kst"])
    except Exception as e:
        print("지난 페이지 시각을 못 읽음:", e)
        return None


def need(now, built):
    if built is None:
        return True, "지난 기록 없음"
    today = now.replace(hour=0, minute=0, second=0, microsecond=0)
    wd = now.weekday()  # 월=0
    if wd <= 4 and now >= today + timedelta(hours=16, minutes=10):
        mark = today + timedelta(hours=16)
        return built < mark, "국내 장 마감 가격"
    if 1 <= wd <= 5 and now >= today + timedelta(hours=6, minutes=40):
        mark = today + timedelta(hours=6)
        return built < mark, "미국 장 마감 가격"
    return False, "받을 장 마감 가격이 없는 시간"


def main():
    now = datetime.now(KST)
    event = os.environ.get("EVENT", "")
    if event != "schedule":
        run, why = True, f"{event} 실행"
    else:
        built = last_built()
        run, why = need(now, built)
        print(f"지금 {now:%m-%d %H:%M}, 마지막 페이지 {built:%m-%d %H:%M}" if built else f"지금 {now:%m-%d %H:%M}")
    print(("실행" if run else "건너뜀") + ": " + why)
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a") as f:
            f.write(f"run={'true' if run else 'false'}\n")


if __name__ == "__main__":
    main()
