"""
차란 앱 상품 삭제 매크로
Flutter 앱이라 uiautomator2로 내부 UI를 읽을 수 없으므로,
OpenCV 이미지 매칭으로 '직접 판매 관리' 버튼을 찾고,
나머지는 좌표 기반으로 터치합니다.
"""
import uiautomator2 as u2
import sys
import time
import json
import traceback
import cv2
import numpy as np
import os
import re
from ld_common import (
    tune_emulator_for_speed,
    scale_xy,
    safe_tap,
    safe_input_text,
    locate_exact_charan_card_with_scroll,
)
from charan_price_updater import navigate_to_direct_sale_manage

# Windows 콘솔/파이프 환경에서 한글 에러 로그가 깨지지 않도록 UTF-8 강제 설정
try:
    sys.stdin.reconfigure(encoding='utf-8')
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass

def resolve_template_path(filename="charan_direct_sale_template.png"):
    """
    개발 환경(.py 직접 실행)과 PyInstaller 패키징 환경(main.exe 실행 시 _MEIPASS 임시 폴더 및 상위 python 폴더)
    모두에서 템플릿 이미지를 안전하게 찾을 수 있도록 다중 경로를 탐색합니다.
    """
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

def save_image(path, img):
    """한글 경로에서도 저장 가능한 이미지 저장 함수"""
    ext = os.path.splitext(path)[1]
    result, encoded = cv2.imencode(ext, img)
    if result:
        encoded.tofile(path)
        return True
    return False

def load_image(path, grayscale=False):
    """한글 경로에서도 읽기 가능한 이미지 로드 함수"""
    img_array = np.fromfile(path, np.uint8)
    flag = cv2.IMREAD_GRAYSCALE if grayscale else cv2.IMREAD_COLOR
    return cv2.imdecode(img_array, flag)

def find_and_tap_template(d, template_path, threshold=0.88):
    """
    화면을 캡처하고 OpenCV 템플릿 매칭으로 '직접 판매 관리' 대상을 찾아 터치합니다.
    - 왜 threshold=0.88인가: '위탁 판매 관리'가 뒷글자(' 판매 관리')가 같아 약 0.81의 유사도가 나오므로,
      오터치를 원천 차단하고 실제 '직접 판매 관리'(유사도 ~0.998)만 정확히 매칭하기 위함입니다.
    """
    if not os.path.exists(template_path):
        print(f"[Python] 템플릿 이미지가 없습니다: {template_path}")
        return False

    # 디바이스에서 직접 스크린샷 (OpenCV 포맷)
    img = d.screenshot(format='opencv')
    gray_img = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    
    # 한글 경로 우회하여 템플릿 로드
    gray_template = load_image(template_path, grayscale=True)
    
    if gray_img is None or gray_template is None:
        print("[Python] 이미지를 불러오는 데 실패했습니다.")
        return False
    
    # 멀티스케일 매칭 (해상도 차이 대응)
    best_val = -1
    best_loc = None
    best_scale = 1.0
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
            best_scale = scale
            best_h, best_w = resized.shape
    
    print(f"[Python] 이미지 매칭 최고 정확도: {best_val:.4f} (스케일: {best_scale})")
    
    if best_val >= threshold and best_loc is not None:
        cx = best_loc[0] + best_w // 2
        cy = best_loc[1] + best_h // 2
        # 하단 탭바/플로팅 버튼 근처(y > 82%)에 걸친 반쪽짜리 항목은 아직 충분히 스크롤되지 않은 상태이므로 제외
        if cy > int(gray_img.shape[0] * 0.82):
            print(f"[Python] 매칭 위치({cx}, {cy})가 하단 안전 영역(82%) 아래에 있어 추가 스크롤이 필요합니다.")
            return False
        print(f"[Python] 매칭 성공! 터치 좌표: ({cx}, {cy})")
        d.shell(f"input tap {cx} {cy}")
        time.sleep(1.0)
        return True
    else:
        print(f"[Python] 매칭 실패 (임계값: {threshold})")
        return False

def find_ui(d, keyword, exact=False, timeout=0):
    """
    차란(Flutter) 앱의 content-desc(description)를 1순위로 탐색하고,
    없을 경우 text 속성을 2순위로 탐색하는 헬퍼 함수 (타임아웃 폴링 지원)
    """
    end_time = time.time() + max(0, timeout)
    while True:
        if exact:
            el_desc = d(description=keyword)
            if el_desc.exists:
                return el_desc
            el_text = d(text=keyword)
            if el_text.exists:
                return el_text
        else:
            el_desc = d(descriptionContains=keyword)
            if el_desc.exists:
                return el_desc
            el_text = d(textContains=keyword)
            if el_text.exists:
                return el_text
        if time.time() >= end_time:
            return d(description=keyword) if exact else d(descriptionContains=keyword)
        time.sleep(0.4)

def tap_element_center(d, el):
    """요소의 bounds 중심 좌표를 계산하여 안전하게 터치"""
    bounds = el.info['bounds']
    cx = (bounds['left'] + bounds['right']) // 2
    cy = (bounds['top'] + bounds['bottom']) // 2
    d.shell(f"input tap {cx} {cy}")
    return cx, cy

def delete_product(prod_code, ld_port=5555):
    try:
        clean_code = re.sub(r"^c_", "", str(prod_code or "").strip(), flags=re.IGNORECASE).strip()
        if not clean_code:
            return {"success": False, "error": "상품코드(prod_code)가 비어 있습니다."}

        print(f"[Python] 차란 삭제 매크로 시작 (상품코드: {clean_code}, 포트: {ld_port})")
        d = u2.connect(f"127.0.0.1:{ld_port}")
        try:
            d.jsonrpc.setConfigurator({"waitForIdleTimeout": 0})
        except Exception:
            pass

        tune_emulator_for_speed(d, ld_port)
        w, h = d.window_size()
        print(f"[Python] 디바이스 해상도: {w}x{h}")

        # ===== 1~2단계: '직접 판매 관리' 진입 =====
        # 왜 navigate_to_direct_sale_manage를 공통 사용하는가:
        # 이미 '직접 판매 관리' 화면에 있으면 앱 재시작 시간을 절약해 즉시 다음 상품 삭제를 이어가고,
        # 처음 실행하거나 앱 업데이트/신규 이벤트 팝업이 뜬 경우에는 Play 스토어 자동 업데이트 및 Gemini Vision 팝업 닫기까지
        # 완벽히 처리한 뒤 진입하기 위함입니다.
        entered = navigate_to_direct_sale_manage(d, w, h, force_restart=False, ld_port=ld_port)
        if not entered:
            entered = navigate_to_direct_sale_manage(d, w, h, force_restart=True, ld_port=ld_port)
        if not entered:
            raise Exception("'직접 판매 관리' 화면에 진입할 수 없습니다 (앱 업데이트/팝업 또는 로그인 상태를 확인해주세요).")

        time.sleep(1.5)

        # ===== 3단계: 검색창 터치 + 상품코드 입력 =====
        search_tapped = False
        for search_cand in [
            d(className="android.widget.EditText", clickable=True),
            d(className="android.widget.EditText"),
            find_ui(d, "검색하세요"),
            find_ui(d, "상품명")
        ]:
            if search_cand.exists:
                try:
                    sb = search_cand.info['bounds']
                    if sb['bottom'] < int(h * 0.48):
                        cx, cy = tap_element_center(d, search_cand)
                        print(f"[Python] 검색창(논리적 UI) 탭 완료 ({cx}, {cy})")
                        search_tapped = True
                        break
                except Exception:
                    continue

        # [2순위: 해상도 비례 좌표 폴백] (720x1280 기준 360, 335)
        if not search_tapped:
            search_x, search_y = scale_xy(w, h, 360, 335)
            print(f"[Python] 검색창(비례 좌표 폴백) 탭 시도 ({search_x}, {search_y})")
            safe_tap(d, ld_port, search_x, search_y)
        time.sleep(0.8)

        search_term = f"NO-{clean_code}"
        print(f"[Python] 검색어 입력: {search_term}")
        safe_input_text(d, ld_port, search_term, clear_first=True)
        time.sleep(0.6)

        d.shell("input keyevent 66")  # 엔터
        print("[Python] 검색 결과 로딩 대기중 (2.8초)...")
        time.sleep(2.8)

        # 검색 결과가 '총 0개'인지 검증 (가짜 삭제 성공 방지)
        if find_ui(d, "총 0개", exact=True).exists or find_ui(d, "검색 결과가 없").exists:
            raise Exception(f"'직접 판매 관리'에서 {search_term} 상품을 찾을 수 없습니다 (검색 결과 0건 — 제목에 코드가 없거나 이미 삭제됨).")

        # ===== 4단계: 정확한 '(No-상품코드)' 카드 확인 및 해당 카드의 점 3개(⋮) 메뉴 터치 =====
        # 왜 무조건 첫 번째 카드를 터치하지 않는가:
        # 'NO-12' 검색 시 'NO-120', 'NO-125' 같은 접두사 유사 상품이 상단에 함께 노출될 수 있으므로,
        # 반드시 정확한 상품코드가 적힌 카드 노드를 찾아 그 카드의 우측 메뉴만 터치해 타 상품 오삭제를 원천 방지합니다.
        exact_card = locate_exact_charan_card_with_scroll(d, ld_port, clean_code, w, h, max_scrolls=2)
        if not exact_card.get("found"):
            raise Exception(
                f"'직접 판매 관리' 검색 결과에서 정확한 상품코드 (No-{clean_code}) 카드를 찾지 못했습니다 (유사 번호 오삭제 방지)."
            )

        dots_x, dots_y = exact_card["dotsXY"]
        print(f"[Python] 정확히 일치하는 카드 확인 ({exact_card.get('label')}) -> 점3개 메뉴 터치 ({dots_x}, {dots_y})")
        safe_tap(d, ld_port, dots_x, dots_y)
        time.sleep(1.8)

        # ===== 5단계: '상품 삭제' 버튼 터치 =====
        delete_btn = find_ui(d, "상품 삭제")
        if not delete_btn.exists:
            delete_btn = find_ui(d, "삭제", exact=True)
        if delete_btn.exists:
            cx, cy = tap_element_center(d, delete_btn)
            print(f"[Python] '상품 삭제' 메뉴(논리적 UI) 터치 ({cx}, {cy})")
        else:
            # [2순위: 해상도 비례 좌표 폴백] (720x1280 기준 90, 1180)
            delete_x, delete_y = scale_xy(w, h, 90, 1180)
            print(f"[Python] '상품 삭제' 메뉴(비례 좌표 폴백) 터치 ({delete_x}, {delete_y})")
            safe_tap(d, ld_port, delete_x, delete_y)
        time.sleep(1.8)

        # ===== 6단계: '확인' 버튼 터치 =====
        confirm_btn = d(className="android.widget.Button", description="확인")
        if not confirm_btn.exists:
            confirm_btn = find_ui(d, "확인", exact=True)
        if not confirm_btn.exists:
            confirm_btn = d(className="android.widget.Button", descriptionContains="확인")

        if confirm_btn.exists:
            cx, cy = tap_element_center(d, confirm_btn)
            print(f"[Python] '확인' 버튼(논리적 UI) 터치 ({cx}, {cy})")
        else:
            # [2순위: 해상도 비례 좌표 폴백] (720x1280 기준 510, 750)
            confirm_x, confirm_y = scale_xy(w, h, 510, 750)
            print(f"[Python] '확인' 버튼(비례 좌표 폴백) 터치 ({confirm_x}, {confirm_y})")
            safe_tap(d, ld_port, confirm_x, confirm_y)
        time.sleep(2.5)

        return {"success": True, "pid": prod_code}

    except Exception as e:
        print(traceback.format_exc())
        return {"success": False, "error": str(e)}

if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: python charan_deleter.py <prod_code> [ld_port]")
        sys.exit(1)
        
    prod_code = sys.argv[1]
    ld_port = int(sys.argv[2]) if len(sys.argv) > 2 else 5555
    result = delete_product(prod_code, ld_port)
    
    print("###RESULT_START###")
    print(json.dumps(result, ensure_ascii=False))
    print("###RESULT_END###")
