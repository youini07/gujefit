# coding: utf-8
"""
[fruits_price_updater.py]
후르츠패밀리(LDPlayer 모바일 앱) 기등록 상품 가격 자동 수정 스크립트
- 후르츠패밀리 사업자 웹(베타)은 신규 업로드만 지원하고 가격 수정은 앱에서만 가능하므로,
  웹 업로드 PID(Base36 슬러그)와 앱 업로드 PID(OneLink 해시) 모두 딥링크로 진입해 가격을 수정합니다.
- ld_common을 통해 앱 강제 업데이트 · 돌발 팝업 방어 · 해상도 비례 좌표 · 비례 스크롤을 적용합니다.
"""
import uiautomator2 as u2
import sys
import time
import json
from ld_common import (
    SnapshotUI,
    open_fruits_product_detail_reliably,
    dismiss_known_popups,
    get_display_size,
    scale_xy,
    safe_tap,
    safe_drag_scroll,
    safe_input_text,
    proportional_scroll_to_safe_zone,
)


def update_product_price(pid, new_price):
    try:
        real_pid = pid[2:].strip() if pid.startswith("f_") else pid.strip()
        if "dummy" in real_pid:
            return {"success": False, "error": "더미 PID는 가격을 수정할 수 없습니다."}

        clean_price = int(str(new_price).replace(",", "").strip() or "0")
        if clean_price < 1000:
            return {"success": False, "error": f"유효하지 않은 수정 가격입니다 ({new_price})"}

        ld_port = int(sys.argv[3]) if len(sys.argv) > 3 else 5555
        d = u2.connect(f"127.0.0.1:{ld_port}")

        # 1. 앱 업데이트·돌발 팝업·크롬 브릿지 변수를 모두 돌파하며 상세 페이지 진입
        nav = open_fruits_product_detail_reliably(d, ld_port, real_pid)
        if not nav.get("loaded"):
            return {"success": False, "error": nav.get("error") or "상품 상세 페이지 진입 실패"}

        time.sleep(0.8)
        dismiss_known_popups(d, ld_port, "com.fruitsfamily")

        # 2. 상세 페이지 하단 '수정' 버튼 클릭 (바텀시트 호출)
        print("[FruitsPrice] 상세페이지 하단 '수정' 버튼 클릭...")
        if d(text="수정").exists(timeout=2):
            d(text="수정").click()
        elif d(description="수정").exists(timeout=1):
            d(description="수정").click()
        else:
            return {"success": False, "error": "상세페이지에서 '수정' 버튼을 찾을 수 없습니다."}

        time.sleep(1.4)

        # 3. 바텀시트에서 '게시글 수정' 클릭하여 수정 폼 진입
        print("[FruitsPrice] 바텀시트 '게시글 수정' 메뉴 클릭...")
        snap_sheet = SnapshotUI.capture(d, ld_port)
        sheet_node = snap_sheet.find_any(["게시글 수정", "상품 수정", "수정하기"], exact=True) or snap_sheet.find_any(
            ["게시글 수정", "상품 수정"]
        )
        if sheet_node and sheet_node.bounds:
            safe_tap(d, ld_port, sheet_node.bounds["cx"], sheet_node.bounds["cy"])
        else:
            return {"success": False, "error": "바텀시트에서 '게시글 수정' 메뉴를 찾을 수 없습니다."}

        time.sleep(2.0)

        # 4. '상품 수정하기' 화면에서 스냅샷 비례 스크롤로 '가격' 항목 찾기
        w, h = get_display_size(d)
        price_node = None
        for _ in range(6):
            snap_form = SnapshotUI.capture(d, ld_port)
            cand = snap_form.find_first("가격", exact=True)
            if cand and cand.bounds:
                proportional_scroll_to_safe_zone(
                    d, ld_port, cand.bounds, w, h, safe_bottom_ratio=0.72, target_y_ratio=0.50, edge_x_ratio=0.12
                )
                snap_form = SnapshotUI.capture(d, ld_port)
                price_node = snap_form.find_first("가격", exact=True) or cand
                break
            safe_drag_scroll(d, ld_port, int(w * 0.12), int(h * 0.78), int(w * 0.12), int(h * 0.25), duration=0.45)
            time.sleep(0.55)

        if not price_node or not price_node.bounds:
            return {"success": False, "error": "상품 수정 화면에서 '가격' 항목을 찾을 수 없습니다."}

        print(f"[FruitsPrice] '가격' 항목 진입 -> 새 가격({clean_price}원) 입력...")
        safe_tap(d, ld_port, price_node.bounds["cx"], price_node.bounds["cy"])
        time.sleep(1.0)

        if d(className="android.widget.EditText").exists(timeout=3):
            price_edit = d(className="android.widget.EditText")[0]
            price_edit.click()
            time.sleep(0.25)
            safe_input_text(d, ld_port, price_edit, str(clean_price), clear_first=True)
            time.sleep(0.35)
            d.press("enter")
            time.sleep(0.35)
        else:
            return {"success": False, "error": "가격 입력창(EditText)을 찾을 수 없습니다."}

        # 가격 설정 화면 하단 '완료' 버튼 클릭 (해상도 비례 폴백 적용)
        done_x, done_y = scale_xy(w, h, 360, 1192)
        snap_price = SnapshotUI.capture(d, ld_port)
        done_node = snap_price.find_first("완료", exact=True)
        if done_node and done_node.bounds:
            safe_tap(d, ld_port, done_node.bounds["cx"], done_node.bounds["cy"])
        else:
            safe_tap(d, ld_port, done_x, done_y)

        time.sleep(1.5)
        if d(description="완료").exists or d(text="완료").exists:
            safe_tap(d, ld_port, done_x, done_y)
            time.sleep(1.2)

        # 5. '상품 수정하기' 화면 우측 하단 '상품 수정' 버튼 클릭
        print("[FruitsPrice] 최종 '상품 수정' 버튼 클릭...")
        snap_submit = SnapshotUI.capture(d, ld_port)
        submit_node = snap_submit.find_any(["상품 수정", "수정 완료", "수정하기"], exact=True)
        if not submit_node:
            safe_drag_scroll(d, ld_port, int(w * 0.12), int(h * 0.78), int(w * 0.12), int(h * 0.25), duration=0.45)
            time.sleep(0.6)
            snap_submit = SnapshotUI.capture(d, ld_port)
            submit_node = snap_submit.find_any(["상품 수정", "수정 완료", "수정하기"], exact=True)

        if submit_node and submit_node.bounds:
            safe_tap(d, ld_port, submit_node.bounds["cx"], submit_node.bounds["cy"])
        else:
            sub_x, sub_y = scale_xy(w, h, 528, 1162)
            print(f"[FruitsPrice] 우측 하단 '상품 수정' 비율 좌표({sub_x}, {sub_y}) 탭 시도...")
            safe_tap(d, ld_port, sub_x, sub_y)

        time.sleep(2.2)
        print(f"[FruitsPrice] 후르츠패밀리 가격 수정 완료! ({pid} -> {clean_price}원)")
        return {"success": True, "pid": pid, "price": clean_price}

    except Exception as e:
        import traceback
        return {"success": False, "error": str(e), "detail": traceback.format_exc()}


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    if len(sys.argv) < 3:
        print("###RESULT_START###")
        print(json.dumps({"success": False, "error": "PID 및 새 가격 인자가 필요합니다."}, ensure_ascii=False))
        print("###RESULT_END###")
        sys.exit(1)

    pid_arg = sys.argv[1]
    price_arg = sys.argv[2]
    result = update_product_price(pid_arg, price_arg)

    print("###RESULT_START###")
    print(json.dumps(result, ensure_ascii=False))
    print("###RESULT_END###")
