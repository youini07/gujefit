# -*- coding: utf-8 -*-
"""
[charan_price_updater.py]
왜 별도의 차란 가격 수정 모듈을 두는가:
테이블에서 판매가격을 수정하고 '마켓 즉시반영'을 체크했을 때,
차란(LDPlayer 앱)에 이미 등록된 상품을 삭제·재등록하지 않고
'마이차란 -> 직접 판매 관리 -> NO-{상품코드} 검색 -> 점3개(⋮) -> 상품 수정'으로 진입하여
기존 게시글을 유지한 채 판매가만 빠르게 변경하기 위함입니다.
또한 스크롤 시 상세설명 텍스트 입력창(EditText) 침범을 원천 차단하기 위해
모든 상하 스크롤을 화면 우측 끝 가장자리(97.5%, 720px 기준 x=702)에서 수행합니다.
"""
import uiautomator2 as u2
import sys
import time
import json
import re
import os
import traceback
import cv2
import numpy as np
from ld_common import (
    SnapshotUI,
    tune_emulator_for_speed,
    ensure_app_up_to_date,
    dismiss_known_popups,
    request_vision_assist,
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

EDGE_SCROLL_X_RATIO = 0.975


def resolve_template_path(filename="charan_direct_sale_template.png"):
    """개발 환경(.py)과 PyInstaller 패키징 환경(main.exe) 모두에서 템플릿 이미지를 탐색합니다."""
    candidates = []
    if hasattr(sys, "_MEIPASS") and sys._MEIPASS:
        candidates.append(os.path.join(sys._MEIPASS, filename))
    candidates.append(os.path.join(os.path.dirname(os.path.abspath(__file__)), filename))
    exe_dir = os.path.dirname(os.path.abspath(sys.executable))
    candidates.append(os.path.join(exe_dir, filename))
    candidates.append(os.path.join(os.path.dirname(exe_dir), filename))
    candidates.append(os.path.abspath(filename))

    for p in candidates:
        if p and os.path.exists(p):
            return p
    return candidates[0]


def load_image(path, grayscale=False):
    """한글 경로에서도 읽기 가능한 이미지 로드 함수"""
    img_array = np.fromfile(path, np.uint8)
    flag = cv2.IMREAD_GRAYSCALE if grayscale else cv2.IMREAD_COLOR
    return cv2.imdecode(img_array, flag)


def find_and_tap_template(d, template_path, threshold=0.88):
    """OpenCV 템플릿 매칭으로 마이차란의 '직접 판매 관리' 메뉴를 찾아 터치합니다."""
    if not os.path.exists(template_path):
        print(f"[CharanPrice] 템플릿 이미지가 없습니다: {template_path}")
        return False

    img = d.screenshot(format="opencv")
    gray_img = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    gray_template = load_image(template_path, grayscale=True)

    if gray_img is None or gray_template is None:
        return False

    best_val = -1
    best_loc = None
    best_h, best_w = gray_template.shape

    for scale in [1.0, 0.9, 1.1, 0.8, 1.2]:
        h_scaled = int(gray_template.shape[0] * scale)
        w_scaled = int(gray_template.shape[1] * scale)
        if h_scaled < 10 or w_scaled < 10:
            continue
        resized = cv2.resize(gray_template, (w_scaled, h_scaled))
        if resized.shape[0] > gray_img.shape[0] or resized.shape[1] > gray_img.shape[1]:
            continue
        res = cv2.matchTemplate(gray_img, resized, cv2.TM_CCOEFF_NORMED)
        _, max_val, _, max_loc = cv2.minMaxLoc(res)
        if max_val > best_val:
            best_val = max_val
            best_loc = max_loc
            best_h, best_w = resized.shape

    print(f"[CharanPrice] '직접 판매 관리' 이미지 매칭 정확도: {best_val:.4f}")
    if best_val >= threshold and best_loc is not None:
        cx = best_loc[0] + best_w // 2
        cy = best_loc[1] + best_h // 2
        if cy > int(gray_img.shape[0] * 0.82):
            return False
        d.shell(f"input tap {cx} {cy}")
        time.sleep(1.0)
        return True
    return False


def find_ui(d, keyword, exact=False):
    """차란(Flutter) 앱의 content-desc를 1순위로, text를 2순위로 탐색합니다."""
    if exact:
        el_desc = d(description=keyword)
        if el_desc.exists:
            return el_desc
        return d(text=keyword)
    el_desc = d(descriptionContains=keyword)
    if el_desc.exists:
        return el_desc
    return d(textContains=keyword)


def tap_element_center(d, el):
    bounds = el.info["bounds"]
    cx = (bounds["left"] + bounds["right"]) // 2
    cy = (bounds["top"] + bounds["bottom"]) // 2
    d.shell(f"input tap {cx} {cy}")
    return cx, cy


def safe_edge_swipe(d, w, h, start_y_ratio=0.80, end_y_ratio=0.22, duration=0.35):
    """
    왜 x 좌표를 97.5%(702px)로 고정하는가:
    차란 수정 화면의 상품명·상세설명·가격 EditText 내부 텍스트박스는 x=40~680 영역에 위치하므로,
    우측 여백 끝단(x=702)에서 드래그하면 텍스트 입력창 내부 스크롤이나 오터치가 절대 발생하지 않습니다.
    """
    x = int(w * EDGE_SCROLL_X_RATIO)
    sy = int(h * start_y_ratio)
    ey = int(h * end_y_ratio)
    d.swipe(x, sy, x, ey, duration=duration)


def is_in_direct_sale_manage(d, h):
    """현재 화면이 '직접 판매 관리' 목록 화면인지 확인합니다."""
    try:
        header = find_ui(d, "직접 판매 관리")
        if header.exists:
            hb = header.info["bounds"]
            if hb["bottom"] < int(h * 0.22):
                return True
        if find_ui(d, "상품관리").exists and find_ui(d, "판매관리").exists:
            return True
    except Exception:
        pass
    return False


def wait_for_charan_lobby_ready(d, timeout=22.0, ld_port=5555):
    """
    차란 앱 실행 직후 스플래시 대기 중 발생할 수 있는 'Play 스토어 앱 강제 업데이트',
    '신규 이벤트 팝업(Braze/통이미지 배너)', '시스템 권한 팝업'을 모두 자동으로 처리하며 홈 로비 진입을 보장합니다.
    """
    print("[CharanPrice] 차란 로비(홈 화면) 로딩 완료 및 업데이트/팝업 점검 중...")
    tune_emulator_for_speed(d, ld_port)
    deadline = time.time() + timeout
    lobby_detected = False
    vision_tried = False

    while time.time() < deadline:
        try:
            # 1) 오랜만에 실행하여 앱 강제 업데이트 모달이 떴거나 Play 스토어로 이동된 경우 자동 업데이트 수행
            if ensure_app_up_to_date(d, ld_port, "com.userapp.charan", "차란"):
                deadline = time.time() + 22.0
                continue

            snap = SnapshotUI.capture(d, ld_port)

            # 2) Braze 인앱 팝업 · 성별 선택 · 신규 이벤트 배너 등 알려진 돌발 모달 안전 닫기
            if dismiss_known_popups(d, ld_port, "com.userapp.charan", snap=snap):
                time.sleep(0.8)
                continue

            has_mycharan_tab = (
                snap.find_first("mycharan") is not None
                or snap.find_first("마이차란") is not None
            )
            has_lobby_header = (
                snap.find_first("homeHeaderSearchButton", exact=True) is not None
                or snap.find_first("HOME") is not None
                or snap.find_first("탭 5개 중") is not None
            )
            if has_mycharan_tab and has_lobby_header:
                lobby_detected = True
                break

            # 3) 대기 후반부에도 로비가 안 보이면 미지의 통이미지 팝업 가능성 -> Gemini Vision 자가 복구 1회 호출
            if not vision_tried and (deadline - time.time()) < 6.0:
                vision_tried = True
                v_res = request_vision_assist(d, ld_port, "com.userapp.charan", "차란", "차란 홈 로비 진입 중 가로막는 이벤트 팝업 닫기")
                if v_res.get("handled"):
                    deadline += 8.0
                    continue
        except RuntimeError:
            # PLAYSTORE_LOGIN_REQUIRED 등 명시적 중단 예외는 상위로 그대로 전파
            raise
        except Exception:
            pass
        time.sleep(0.65)

    # 로비 요소 감지 후 늦게 뜨는 인앱 팝업 1회 추가 방어
    time.sleep(1.2)
    dismiss_known_popups(d, ld_port, "com.userapp.charan")

    print(f"[CharanPrice] 차란 로비 로딩 확인 완료 (detected={lobby_detected})")
    return lobby_detected


def is_in_my_charan_tab(d):
    """현재 화면이 홈 로비가 아니라 '마이차란' 탭에 정상 진입했는지 검증합니다."""
    try:
        if d(description="homeHeaderSearchButton").exists or d(descriptionContains="HOME\n탭").exists:
            return False
        my_tab = d(descriptionContains="mycharan")
        if my_tab.exists and my_tab.info.get("selected") is True:
            return True
    except Exception:
        pass
    return False


def navigate_to_direct_sale_manage(d, w, h, force_restart=False, ld_port=5555):
    """차란 앱에서 로비 로딩 완료 확인 후 '마이차란 -> 직접 판매 관리' 화면으로 안전하게 진입합니다."""
    tune_emulator_for_speed(d, ld_port)
    if not force_restart and is_in_direct_sale_manage(d, h):
        print("[CharanPrice] 이미 '직접 판매 관리' 화면에 위치해 있습니다.")
        return True

    print("[CharanPrice] 차란 앱 재시작 및 로비 로딩 대기 시작...")
    d.app_stop("com.userapp.charan")
    time.sleep(1.2)
    d.app_start("com.userapp.charan")

    # 1단계: 로비 페이지가 완전히 로딩될 때까지 확실하게 대기 (업데이트/팝업 자동 처리 포함)
    wait_for_charan_lobby_ready(d, timeout=22.0, ld_port=ld_port)

    # 2단계: '마이차란' 탭 클릭 및 실제 탭 전환(selected=True & 홈 헤더 소멸) 검증
    entered_my_charan = False
    my_x, my_y = scale_xy(w, h, 635, 1224)
    for attempt in range(4):
        dismiss_known_popups(d, ld_port, "com.userapp.charan")
        my_charan = d(descriptionContains="mycharan")
        if not my_charan.exists:
            my_charan = find_ui(d, "마이차란")
        if my_charan.exists:
            cx, cy = tap_element_center(d, my_charan)
            print(f"[CharanPrice] '마이차란' 탭 터치 시도 ({attempt + 1}/4): ({cx}, {cy})")
        else:
            safe_tap(d, ld_port, my_x, my_y)
            print(f"[CharanPrice] '마이차란' 비율 좌표 터치 시도 ({attempt + 1}/4): ({my_x}, {my_y})")

        time.sleep(2.0)
        if is_in_my_charan_tab(d) or is_in_direct_sale_manage(d, h):
            entered_my_charan = True
            print("[CharanPrice] '마이차란' 탭 진입 확인 완료!")
            break
        print("[CharanPrice] 아직 로비 화면에 머물러 있음 -> '마이차란' 탭 재터치...")

    # 마이차란 내부 메뉴 렌더링 안정화 대기
    time.sleep(2.0)

    template_path = resolve_template_path("charan_direct_sale_template.png")

    def try_tap_direct_sale_ui():
        if is_in_direct_sale_manage(d, h):
            return True
        el = find_ui(d, "직접 판매 관리")
        if el.exists:
            try:
                b = el.info["bounds"]
                if int(h * 0.12) <= b["top"] and b["bottom"] <= int(h * 0.88):
                    tap_element_center(d, el)
                    time.sleep(1.5)
                    return True
            except Exception:
                pass
        return False

    found = try_tap_direct_sale_ui()
    if not found:
        safe_edge_swipe(d, w, h, 0.625, 0.39, duration=0.30)
        time.sleep(1.2)
        safe_edge_swipe(d, w, h, 0.625, 0.39, duration=0.30)
        time.sleep(1.8)
        if try_tap_direct_sale_ui():
            found = True
        elif find_and_tap_template(d, template_path, threshold=0.88):
            found = True

    if not found:
        safe_edge_swipe(d, w, h, 0.625, 0.39, duration=0.30)
        time.sleep(1.8)
        if try_tap_direct_sale_ui():
            found = True
        elif find_and_tap_template(d, template_path, threshold=0.88):
            found = True

    # 마이차란 탭 내부일 때만 상대 좌표 폴백 허용 (홈 로비 오터치 방지)
    if not found and entered_my_charan and d(description="판매").exists:
        fallback_x, fallback_y = int(w * 0.30), int(h * 0.625)
        d.shell(f"input tap {fallback_x} {fallback_y}")
        time.sleep(2.5)
        if is_in_direct_sale_manage(d, h):
            found = True

    if not found:
        return False

    time.sleep(2.5)
    return True


def update_charan_price(prod_code, new_price, ld_port=5555):
    clean_code = str(prod_code or "").strip()
    clean_price = re.sub(r"[^0-9]", "", str(new_price or ""))
    if not clean_code:
        return {"success": False, "error": "상품코드(prodCode)가 비어 있습니다."}
    if not clean_price or int(clean_price) <= 0:
        return {"success": False, "error": f"유효하지 않은 수정 가격입니다: {new_price}"}

    serial = f"127.0.0.1:{ld_port}"
    print(f"[CharanPrice] 디바이스 연결 시도: {serial} (상품 #{clean_code} -> {int(clean_price):,}원)")

    try:
        d = u2.connect(serial)
        tune_emulator_for_speed(d, ld_port)

        w, h = d.window_size()

        # 1. '직접 판매 관리' 화면 진입 (이미 진입해 있으면 즉시 활용, 아니면 앱 재시작 후 진입)
        if not navigate_to_direct_sale_manage(d, w, h, force_restart=False, ld_port=ld_port):
            if not navigate_to_direct_sale_manage(d, w, h, force_restart=True, ld_port=ld_port):
                return {"success": False, "error": "차란 '직접 판매 관리' 메뉴를 찾을 수 없습니다."}

        # 2. 검색창 터치 및 NO-{prod_code} 안전 검색 (한글/커스텀 코드 대응)
        search_el = None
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
                        if d(className="android.widget.EditText").exists:
                            search_el = d(className="android.widget.EditText")[0]
                        break
                except Exception:
                    continue

        if not search_tapped:
            sx, sy = scale_xy(w, h, 360, 335)
            safe_tap(d, ld_port, sx, sy)
            time.sleep(0.5)
            if d(className="android.widget.EditText").exists:
                search_el = d(className="android.widget.EditText")[0]
        time.sleep(0.5)

        search_term = f"NO-{clean_code}"
        print(f"[CharanPrice] 검색어 입력: {search_term}")
        safe_input_text(d, ld_port, search_el, search_term, clear_first=True)
        time.sleep(0.5)
        d.shell("input keyevent 66")
        time.sleep(2.5)

        if find_ui(d, "총 0개", exact=True).exists or find_ui(d, "검색 결과가 없").exists:
            return {
                "success": False,
                "error": f"차란 '직접 판매 관리'에서 {search_term} 상품을 찾을 수 없습니다 (검색 결과 0건).",
            }

        # 3. 정확한 '(No-상품코드)' 카드 확인 후 해당 카드의 우측 상단 점 3개(⋮) 버튼 터치
        # 왜 첫 번째 카드를 무조건 누르지 않는가:
        # 'NO-12' 검색 시 'NO-120' 등이 상단에 함께 노출되면 타 상품 가격이 바뀌는 사고가 나므로 정확한 코드 일치를 검증합니다.
        exact_card = locate_exact_charan_card_with_scroll(d, ld_port, clean_code, w, h, max_scrolls=2)
        if not exact_card.get("found"):
            return {
                "success": False,
                "error": f"차란 '직접 판매 관리' 검색 결과에서 정확한 상품코드 (No-{clean_code}) 카드를 찾지 못했습니다 (유사 번호 오수정 방지).",
            }

        dx, dy = exact_card["dotsXY"]
        print(f"[CharanPrice] 정확히 일치하는 카드 확인 ({exact_card.get('label')}) -> 점3개 터치 ({dx}, {dy})")
        safe_tap(d, ld_port, dx, dy)
        time.sleep(1.5)

        # 4. 바텀시트에서 '상품 수정' 터치
        edit_menu = find_ui(d, "상품 수정")
        if edit_menu.exists:
            tap_element_center(d, edit_menu)
        else:
            ex, ey = scale_xy(w, h, 360, 914)
            safe_tap(d, ld_port, ex, ey)
        time.sleep(2.0)

        # 5. '상품 수정' 화면에서 우측 끝 가장자리(97.5%, x=702)로 스크롤하며 가격(₩) 입력창을 화면 중앙부로 이동
        price_edit_bounds = None
        current_price_digits = ""

        for scroll_idx in range(5):
            # 먼저 가격(₩) 기호가 하단 고정바(y >= 82%)에 가려지지 않고 중앙 영역에 온전히 노출되었는지 확인
            won_view = find_ui(d, "₩", exact=True)
            won_cy = None
            if won_view.exists:
                try:
                    wb = won_view.info["bounds"]
                    if int(h * 0.14) <= wb["top"] and wb["bottom"] < int(h * 0.82):
                        won_cy = (wb["top"] + wb["bottom"]) // 2
                except Exception:
                    won_cy = None

            if won_cy is not None:
                edits = d(className="android.widget.EditText")
                if edits.exists:
                    for i in range(len(edits)):
                        try:
                            info = edits[i].info
                            eb = info.get("bounds", {})
                            top, bottom = eb.get("top", 0), eb.get("bottom", 0)
                            height = bottom - top
                            txt = str(info.get("text") or "").strip()
                            if height < 40 or bottom >= int(h * 0.82) or top < int(h * 0.14):
                                continue
                            ecy = (top + bottom) // 2
                            if abs(ecy - won_cy) < 70:
                                price_edit_bounds = eb
                                if txt and re.match(r"^[0-9,]+$", txt):
                                    current_price_digits = re.sub(r"[^0-9]", "", txt)
                                    break
                        except Exception:
                            continue

            if price_edit_bounds is not None:
                break

            safe_edge_swipe(d, w, h, 0.80, 0.24, duration=0.35)
            time.sleep(1.3)

        if price_edit_bounds is None:
            return {"success": False, "error": "차란 상품 수정 화면에서 가격(₩) 입력창을 찾을 수 없습니다."}

        # 이미 동일한 가격이 입력되어 있는 경우 불필요한 재입력 없이 닫고 성공 반환
        close_x, close_y = scale_xy(w, h, 660, 112)
        submit_fb_x, submit_fb_y = scale_xy(w, h, 460, 1216)
        if current_price_digits == clean_price:
            print(f"[CharanPrice] 이미 목표 가격({int(clean_price):,}원)으로 설정되어 있습니다.")
            safe_tap(d, ld_port, close_x, close_y)
            time.sleep(0.8)
            return {"success": True, "prodCode": clean_code, "price": int(clean_price)}

        # 6. 가격 입력창 우측 영역 터치 -> 기존 숫자 전체 삭제 -> 새 가격 입력
        tap_x = max(price_edit_bounds["left"] + 60, price_edit_bounds["right"] - 40)
        tap_y = (price_edit_bounds["top"] + price_edit_bounds["bottom"]) // 2
        safe_tap(d, ld_port, tap_x, tap_y)
        time.sleep(0.4)
        d.shell("input keyevent 123")
        d.shell("input keyevent " + " ".join(["67"] * 16))
        time.sleep(0.25)
        d.shell(f"input text {clean_price}")
        time.sleep(0.6)

        # 7. 하단 '수정 완료' 버튼 터치
        submit_btn = find_ui(d, "수정 완료")
        if submit_btn.exists:
            try:
                s_info = submit_btn.info
                if not s_info.get("enabled", True):
                    safe_tap(d, ld_port, close_x, close_y)
                    time.sleep(0.8)
                    return {"success": True, "prodCode": clean_code, "price": int(clean_price)}
                tap_element_center(d, submit_btn)
            except Exception:
                safe_tap(d, ld_port, submit_fb_x, submit_fb_y)
        else:
            safe_tap(d, ld_port, submit_fb_x, submit_fb_y)

        time.sleep(2.2)

        # 확인 모달이 추가로 뜰 경우 처리
        confirm_btn = d(className="android.widget.Button", description="확인")
        if not confirm_btn.exists:
            confirm_btn = find_ui(d, "확인", exact=True)
        if confirm_btn.exists:
            try:
                tap_element_center(d, confirm_btn)
                time.sleep(1.5)
            except Exception:
                pass

        print(f"[CharanPrice] ✅ 상품 #{clean_code} 차란 가격 수정 완료 ({int(clean_price):,}원)")
        return {"success": True, "prodCode": clean_code, "price": int(clean_price)}

    except Exception as e:
        print(traceback.format_exc())
        return {"success": False, "error": str(e)}


if __name__ == "__main__":
    if len(sys.argv) < 3:
        print("###RESULT_START###")
        print(json.dumps({"success": False, "error": "인자가 부족합니다. (prod_code, new_price)"}, ensure_ascii=False))
        print("###RESULT_END###")
        sys.exit(1)

    target_code = sys.argv[1]
    target_price = sys.argv[2]
    target_port = int(sys.argv[3]) if len(sys.argv) > 3 else 5555
    res = update_charan_price(target_code, target_price, target_port)
    print("###RESULT_START###")
    print(json.dumps(res, ensure_ascii=False))
    print("###RESULT_END###")
