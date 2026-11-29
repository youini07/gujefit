# coding: utf-8
"""
[fruits_deleter.py]
후르츠패밀리(LDPlayer 모바일 앱) 기등록 상품 자동 삭제 스크립트
- 사업자 웹 업로드 상품(5~6자리 슬러그)과 일반 앱 업로드 상품(8자리 해시) 모두 지원합니다.
- 오랜만에 실행했을 때 발생하는 앱 강제 업데이트 및 돌발 이벤트 팝업을 ld_common으로 자동 해결한 뒤 삭제합니다.
"""
import uiautomator2 as u2
import sys
import time
import json
from ld_common import (
    open_fruits_product_detail_reliably,
    dismiss_known_popups,
    get_display_size,
    safe_tap,
)


def delete_product(pid):
    try:
        real_pid = pid[2:].strip() if pid.startswith("f_") else pid.strip()
        if "dummy" in real_pid:
            return {"success": False, "error": "더미 PID는 삭제할 수 없습니다."}

        ld_port = int(sys.argv[2]) if len(sys.argv) > 2 else 5555
        d = u2.connect(f"127.0.0.1:{ld_port}")

        # 1. 앱 강제 업데이트·돌발 팝업·크롬 브릿지 변수를 모두 돌파하며 상세 페이지 진입
        nav = open_fruits_product_detail_reliably(d, ld_port, real_pid)
        if nav.get("alreadyDeleted"):
            print(f"[FruitsDelete] 이미 마켓에서 삭제된 상품({pid})으로 확인되어 삭제 완료 처리합니다.")
            return {"success": True, "pid": pid, "alreadyDeleted": True}
        if not nav.get("loaded"):
            return {"success": False, "error": nav.get("error") or "후르츠 상품 상세 페이지 진입 실패"}

        time.sleep(0.8)
        dismiss_known_popups(d, ld_port, "com.fruitsfamily")

        # 2. 하단 '수정' 버튼 클릭
        print("[FruitsDelete] '수정' 버튼 클릭...")
        if d(text="수정").exists(timeout=2):
            d(text="수정").click()
        elif d(description="수정").exists(timeout=1):
            d(description="수정").click()
        else:
            return {"success": False, "error": "상세 화면에서 '수정' 버튼을 찾을 수 없습니다 (본인 판매 상품 여부 확인 필요)."}

        time.sleep(1.2)

        # 3. 바텀시트에서 '삭제' 버튼 클릭
        print("[FruitsDelete] 바텀시트 '삭제' 버튼 클릭...")
        if d(text="삭제").exists(timeout=3):
            d(text="삭제").click()
        elif d(description="삭제").exists(timeout=1):
            d(description="삭제").click()
        else:
            return {"success": False, "error": "바텀시트의 '삭제' 메뉴를 찾을 수 없습니다."}

        time.sleep(1.0)

        # 4. '상품을 삭제하시겠습니까?' 확인 모달에서 '삭제' 클릭
        print("[FruitsDelete] 삭제 확인 팝업 대기 중...")
        if d(textContains="삭제하시겠습니까").exists(timeout=3) or d(text="삭제").exists(timeout=2):
            delete_btns = d(text="삭제")
            if len(delete_btns) > 1:
                delete_btns[len(delete_btns) - 1].click()
            elif len(delete_btns) == 1:
                delete_btns[0].click()
            else:
                w, h = get_display_size(d)
                safe_tap(d, ld_port, int(w * 0.75), int(h * 0.60))
        else:
            return {"success": False, "error": "삭제 확인 팝업이 나타나지 않았습니다."}

        print("[FruitsDelete] 상품 삭제 완료!")
        time.sleep(1.5)
        return {"success": True, "pid": pid}

    except Exception as e:
        import traceback
        return {"success": False, "error": str(e), "detail": traceback.format_exc()}


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    if len(sys.argv) < 2:
        print(json.dumps({"success": False, "error": "PID 인자가 필요합니다."}, ensure_ascii=False))
        sys.exit(1)

    pid_arg = sys.argv[1]
    result = delete_product(pid_arg)
    print("###RESULT_START###")
    print(json.dumps(result, ensure_ascii=False))
    print("###RESULT_END###")
