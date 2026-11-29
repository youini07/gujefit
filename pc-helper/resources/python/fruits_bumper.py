# coding: utf-8
"""
[fruits_bumper.py]
후르츠패밀리(LDPlayer 모바일 앱) 상품 상단업(UP) 자동화 스크립트
- 사업자 웹 모드(베타)에서는 상단업을 지원하지 않으므로 사업자/일반 계정 모두 앱 모드로 실행됩니다.
- 오랜만에 실행 시 앱 강제 업데이트 및 돌발 이벤트 팝업을 ld_common으로 자동 해결한 뒤 상단업합니다.
"""
import uiautomator2 as u2
import sys
import time
import json
from ld_common import (
    open_fruits_product_detail_reliably,
    dismiss_known_popups,
)


def bump_product(pid):
    try:
        real_pid = pid[2:].strip() if pid.startswith("f_") else pid.strip()
        if "dummy" in real_pid:
            return {"success": False, "error": "더미 PID는 상단업할 수 없습니다."}

        ld_port = int(sys.argv[2]) if len(sys.argv) > 2 else 5555
        d = u2.connect(f"127.0.0.1:{ld_port}")

        # 1. 앱 강제 업데이트·돌발 팝업·크롬 브릿지 변수를 모두 돌파하며 상세 페이지 진입
        nav = open_fruits_product_detail_reliably(d, ld_port, real_pid)
        if not nav.get("loaded"):
            return {"success": False, "error": nav.get("error") or "후르츠 상품 상세 페이지 진입 실패"}

        time.sleep(0.8)
        dismiss_known_popups(d, ld_port, "com.fruitsfamily")

        # 이미 판매완료된 상품인지 확인
        if d(text="판매완료").exists and not d(text="상단업").exists:
            return {"success": False, "error": "이미 판매 완료된 상품이거나 상단업 버튼이 없습니다."}

        # 2. 하단 '상단업' 버튼 클릭
        print("[FruitsBump] 하단 '상단업' 버튼 클릭...")
        bump_btns = d(text="상단업")
        if len(bump_btns) > 0:
            bump_btns[0].click()
            time.sleep(1.5)
        elif d(description="상단업").exists:
            d(description="상단업").click()
            time.sleep(1.5)
        else:
            return {"success": False, "error": "상단업 버튼을 찾을 수 없습니다 (본인 판매 상품 여부 확인 필요)."}

        # 3. 상단업 확인 팝업 또는 일일 한도 초과 팝업 판별
        print("[FruitsBump] 상단업 확인 팝업 대기...")
        if d(textContains="초과").exists(timeout=1.5) or d(textContains="소진").exists or d(textContains="한도").exists:
            print("[FruitsBump] 일일 상단업 한도 초과 감지!")
            if d(text="확인").exists:
                d(text="확인").click()
            return {"success": False, "limitReached": True, "error": "후르츠패밀리 일일 상단업 한도(10회)를 초과했습니다."}

        if (
            d(textContains="하루에 최대").exists(timeout=2.5)
            or d(textContains="상단업을 하시겠습니까").exists
            or d(textContains="상단업").exists
        ):
            confirm_btns = d(text="상단업")
            if len(confirm_btns) > 1:
                confirm_btns[len(confirm_btns) - 1].click()
            elif len(confirm_btns) == 1:
                confirm_btns[0].click()
            elif d(text="확인").exists:
                d(text="확인").click()

            time.sleep(1.5)
            # 확인 클릭 직후 한도 초과 안내가 늦게 뜬 경우까지 2차 검증
            if d(textContains="초과").exists or d(textContains="소진").exists:
                if d(text="확인").exists:
                    d(text="확인").click()
                return {"success": False, "limitReached": True, "error": "후르츠패밀리 일일 상단업 한도(10회)를 초과했습니다."}

            return {"success": True, "pid": pid}

        return {"success": False, "error": "상단업 확인 팝업창을 찾을 수 없습니다."}

    except Exception as e:
        import traceback
        return {"success": False, "error": str(e), "detail": traceback.format_exc()}


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    if len(sys.argv) < 2:
        print(json.dumps({"success": False, "error": "PID 인자가 필요합니다."}, ensure_ascii=False))
        sys.exit(1)

    pid_arg = sys.argv[1]
    result = bump_product(pid_arg)
    print("###RESULT_START###")
    print(json.dumps(result, ensure_ascii=False))
    print("###RESULT_END###")
