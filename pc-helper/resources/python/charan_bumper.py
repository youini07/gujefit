# -*- coding: utf-8 -*-
"""
[charan_bumper.py]
왜 별도의 차란 끌어올리기(상단업) 모듈을 두는가:
오픈마켓 업로드 화면의 [UP(상단업)] 버튼 실행 시 번개장터·중고나라·후르츠패밀리와 함께
차란(LDPlayer 앱)에 등록된 상품도 '마이차란 -> 직접 판매 관리 -> NO-{상품코드} 검색 -> 끌어올리기'를 통해
현재 가격 그대로 최상단으로 끌어올릴 수 있도록 자동화하기 위함입니다.
"""
import uiautomator2 as u2
import sys
import time
import json
import re
import traceback
from charan_price_updater import (
    find_ui,
    tap_element_center,
    navigate_to_direct_sale_manage,
)
from ld_common import (
    tune_emulator_for_speed,
    scale_xy,
    safe_tap,
    safe_input_text,
    locate_exact_charan_card_with_scroll,
)

try:
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass


def bump_charan_product(prod_code, ld_port=5555):
    clean_code = re.sub(r"^c_", "", str(prod_code or "").strip(), flags=re.IGNORECASE).strip()
    if not clean_code:
        return {"success": False, "error": "상품코드(prodCode)가 비어 있습니다."}

    serial = f"127.0.0.1:{ld_port}"
    print(f"[CharanBump] 디바이스 연결 시도: {serial} (상품 #{clean_code} 끌어올리기)")

    try:
        d = u2.connect(serial)
        try:
            d.jsonrpc.setConfigurator({"waitForIdleTimeout": 0})
        except Exception:
            pass

        w, h = d.window_size()
        tune_emulator_for_speed(d, ld_port)

        # 1. '직접 판매 관리' 화면 진입 (앱 강제 업데이트·돌발 팝업 자동 돌파 포함)
        if not navigate_to_direct_sale_manage(d, w, h, force_restart=False, ld_port=ld_port):
            if not navigate_to_direct_sale_manage(d, w, h, force_restart=True, ld_port=ld_port):
                return {"success": False, "error": "차란 '직접 판매 관리' 메뉴를 찾을 수 없습니다."}

        # 2. 검색창 터치 및 NO-{prod_code} 검색
        search_tapped = False
        for search_cand in [
            d(className="android.widget.EditText", clickable=True),
            d(className="android.widget.EditText"),
            find_ui(d, "검색하세요"),
            find_ui(d, "상품명"),
        ]:
            if search_cand.exists:
                try:
                    sb = search_cand.info["bounds"]
                    if sb["bottom"] < int(h * 0.48):
                        tap_element_center(d, search_cand)
                        search_tapped = True
                        break
                except Exception:
                    continue

        if not search_tapped:
            sx, sy = scale_xy(w, h, 360, 335)
            safe_tap(d, ld_port, sx, sy)
        time.sleep(0.8)

        search_term = f"NO-{clean_code}"
        print(f"[CharanBump] 검색어 입력: {search_term}")
        safe_input_text(d, ld_port, search_term, clear_first=True)
        time.sleep(0.6)
        d.shell("input keyevent 66")
        time.sleep(2.8)

        if find_ui(d, "총 0개", exact=True).exists or find_ui(d, "검색 결과가 없").exists:
            return {
                "success": False,
                "error": f"차란 '직접 판매 관리'에서 {search_term} 상품을 찾을 수 없습니다 (검색 결과 0건).",
            }

        # 3. 정확한 '(No-상품코드)' 카드 확인 후 해당 카드 하단 '끌어올리기' 버튼 터치
        # 왜 무조건 첫 번째 '끌어올리기' 버튼을 누르지 않는가:
        # 'NO-12' 검색 시 'NO-120' 카드가 상단에 있으면 엉뚱한 상품이 상단업되므로 정확한 코드 카드를 먼저 특정합니다.
        exact_card = locate_exact_charan_card_with_scroll(d, ld_port, clean_code, w, h, max_scrolls=2)
        if not exact_card.get("found"):
            return {
                "success": False,
                "error": f"차란 '직접 판매 관리' 검색 결과에서 정확한 상품코드 (No-{clean_code}) 카드를 찾지 못했습니다.",
            }

        bx, by = exact_card["bumpXY"]
        print(f"[CharanBump] 정확히 일치하는 카드 확인 ({exact_card.get('label')}) -> 끌어올리기 터치 ({bx}, {by})")
        safe_tap(d, ld_port, bx, by)
        time.sleep(2.0)

        # 4. '끌어올리기' 상세 화면 진입 후 쿨타임(3일에 1회 제한) 여부 확인
        if (
            find_ui(d, "다시 시도해주세요").exists
            or find_ui(d, "3일에 한번").exists
            or find_ui(d, "상품 수정하기").exists
        ):
            print(f"[CharanBump] ⏳ 상품 #{clean_code} 끌어올리기 쿨타임 중 (3일에 1회 가능) -> 목록 복귀")
            back_btn = d(description="titleHeaderBackButton")
            if back_btn.exists:
                tap_element_center(d, back_btn)
            else:
                d.press("back")
            time.sleep(1.2)
            return {
                "success": False,
                "cooldown": True,
                "error": "상품당 3일에 한 번 끌어올릴 수 있습니다 (쿨타임 중)",
            }

        # 5. '현재 가격' 유지 상태에서 하단 보라색 '끌어올리기' 최종 실행 버튼 터치
        bottom_bump_clicked = False
        btns = d(className="android.widget.Button", description="끌어올리기")
        if btns.exists:
            for i in range(len(btns) - 1, -1, -1):
                try:
                    bb = btns[i].info["bounds"]
                    if bb["top"] >= int(h * 0.75):
                        tap_element_center(d, btns[i])
                        bottom_bump_clicked = True
                        break
                except Exception:
                    continue

        if not bottom_bump_clicked:
            # 하단 보라색 '끌어올리기' 버튼 해상도 비례 좌표 폴백 (720x1280 기준 360, 1216)
            bbx, bby = scale_xy(w, h, 360, 1216)
            safe_tap(d, ld_port, bbx, bby)

        time.sleep(2.2)

        # 만약 확인 팝업이 뜰 경우 확인 터치
        confirm_btn = d(className="android.widget.Button", description="확인")
        if not confirm_btn.exists:
            confirm_btn = find_ui(d, "확인", exact=True)
        if confirm_btn.exists:
            try:
                tap_element_center(d, confirm_btn)
                time.sleep(1.2)
            except Exception:
                pass

        print(f"[CharanBump] ✅ 상품 #{clean_code} 차란 끌어올리기 완료!")
        return {"success": True, "prodCode": clean_code}

    except Exception as e:
        print(traceback.format_exc())
        return {"success": False, "error": str(e)}


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("###RESULT_START###")
        print(json.dumps({"success": False, "error": "인자가 부족합니다. (prod_code)"}, ensure_ascii=False))
        print("###RESULT_END###")
        sys.exit(1)

    target_code = sys.argv[1]
    target_port = int(sys.argv[2]) if len(sys.argv) > 2 else 5555
    res = bump_charan_product(target_code, target_port)
    print("###RESULT_START###")
    print(json.dumps(res, ensure_ascii=False))
    print("###RESULT_END###")
