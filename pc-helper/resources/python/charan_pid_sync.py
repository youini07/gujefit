import sys
import json
import time
import os
import uiautomator2 as u2
import re
from ld_common import tune_emulator_for_speed
from charan_price_updater import navigate_to_direct_sale_manage

def charan_pid_sync_init():
    try:
        print("[Python] 차란 PID 동기화 매크로 시작...")
        ld_port = int(sys.argv[1]) if len(sys.argv) > 1 else 5555
        d = u2.connect(f"127.0.0.1:{ld_port}")
        try:
            d.jsonrpc.setConfigurator({"waitForIdleTimeout": 0})
        except Exception:
            pass
        d.implicitly_wait(10.0)
        tune_emulator_for_speed(d, ld_port)
        w, h = d.window_size()

        # 왜 무작정 back 키를 누르던 기존 초기화를 navigate_to_direct_sale_manage로 교체했는가:
        # 오랜만에 실행 시 뜰 수 있는 Play 스토어 강제 업데이트 모달과 신규 이벤트 팝업을 안전하게 돌파하고,
        # 팝업이 없을 때 back 키로 앱이 종료되는 사고를 원천 차단하기 위함입니다.
        entered = navigate_to_direct_sale_manage(d, w, h, force_restart=True, ld_port=ld_port)
        if not entered:
            print("[Python] [WARN] '직접 판매 관리' 1차 진입 미확인 -> 재시도 수행")
            navigate_to_direct_sale_manage(d, w, h, force_restart=True, ld_port=ld_port)
        time.sleep(2.5)
        
        # 4. 등록 대기 / 판매중 목록 훑기
        pids_mapping = {}
        processed_titles = set()
        max_scroll = 5
        
        for scroll_idx in range(max_scroll):
            # "(No-" 가 포함된 상품명이 있는지 확인 (차란은 Flutter 앱이라 text 대신 description에 들어감)
            elements = d(descriptionContains="(No-")
            if not elements.exists:
                elements = d(textContains="(No-")
                
            if not elements.exists:
                # 더 이상 안 보이면 스크롤 (화면 중간에서 위로만 살짝 스크롤하여 하단 바 간섭 방지)
                d.swipe(int(w * 0.5), int(h * 0.6), int(w * 0.5), int(h * 0.3), 0.5)
                time.sleep(1.5)
                continue
                
            # elements는 여러 개일 수 있으므로 순회
            for i in range(len(elements)):
                el = elements[i]
                title_text = el.info.get('contentDescription') or el.get_text()
                
                if title_text in processed_titles:
                    continue
                    
                print(f"[Python] 상품 발견: {title_text}")
                
                # 클릭해서 상세 페이지 진입
                el.click()
                time.sleep(3.0)
                
                pid_value = None
                
                # 공유버튼 찾기 (보통 상품명 우측)
                share_btn = d(descriptionContains="공유")
                if not share_btn.exists:
                    share_btn = d(textContains="공유")
                    
                if share_btn.exists:
                    share_btn.click()
                else:
                    # 타이틀의 bounds를 구해서 우측 끝을 클릭
                    title_el = d(descriptionContains=title_text)
                    if not title_el.exists:
                        title_el = d(textContains=title_text)
                        
                    if title_el.exists:
                        bounds = title_el.info['bounds']
                        d.click(int(w * 0.9), int((bounds['top'] + bounds['bottom']) / 2))
                    else:
                        d.click(int(w * 0.9), int(h * 0.85)) # 폴백
                
                time.sleep(2.0)
                
                # 공유 팝업이 떴는지 확인 및 상품 ID 추출
                id_text_el = d(descriptionContains="상품 ID :")
                if not id_text_el.exists:
                    id_text_el = d(textContains="상품 ID :")
                    
                if id_text_el.exists:
                    id_text = id_text_el.info.get('contentDescription') or id_text_el.get_text()
                    id_match = re.search(r'상품\s*ID\s*:\s*(\d+)', id_text)
                    if id_match:
                        pid_value = id_match.group(1)
                        print(f"[Python] 추출된 숫자형 PID: {pid_value}")
                
                # 팝업에 "링크 복사하기" 버튼이 있음
                copy_btn = d(descriptionContains="링크 복사하기")
                if not copy_btn.exists:
                    copy_btn = d(textContains="링크 복사하기")
                    
                if copy_btn.exists:
                    copy_btn.click()
                    time.sleep(1.0)
                    try:
                        clip_text = d.clipboard
                    except Exception as e:
                        print(f"[Python] uiautomator2 클립보드 읽기 실패, PC 클립보드 동기화로 시도합니다: {str(e)}")
                        try:
                            import tkinter as tk
                            r = tk.Tk()
                            r.withdraw()
                            clip_text = r.clipboard_get()
                            r.destroy()
                        except Exception as ex:
                            print(f"[Python] PC 클립보드 읽기 실패: {str(ex)}")
                            clip_text = ""
                    print(f"[Python] 복사된 링크: {clip_text}")
                    
                    # 만약 숫자형 PID를 못 잡았다면 링크 전체를 저장
                    if not pid_value:
                        pid_value = clip_text
                else:
                    print(f"[Python] [WARN] '링크 복사하기' 버튼을 찾지 못했습니다.")
                    if d(descriptionContains="닫기").exists:
                        d(descriptionContains="닫기").click()
                    elif d(textContains="닫기").exists:
                        d(textContains="닫기").click()
                
                # (No-123) 또는 (No-MC9-0001) 에서 코드 추출 후 매핑 저장
                code_match = re.search(r'\(No-([^)]+)\)', title_text, re.IGNORECASE)
                if code_match:
                    prod_code = code_match.group(1).strip()
                    pids_mapping[prod_code] = pid_value or "등록됨"
                    print(f"[Python] DB 매핑 준비 완료 -> 상품코드: {prod_code}, PID: {pids_mapping[prod_code]}")
                
                # 상세 화면 빠져나오기
                d.press("back")
                time.sleep(2.0)
                processed_titles.add(title_text)
                
            # 한 화면 처리 완료 후 스크롤
            d.swipe(int(w * 0.5), int(h * 0.6), int(w * 0.5), int(h * 0.3), 0.5)
            time.sleep(1.5)
            
        print(f"[Python] 차란 PID 동기화 완료! 수집된 상품 수: {len(pids_mapping)}")
        return {"success": True, "pids": pids_mapping}

    except Exception as e:
        import traceback
        err_detail = traceback.format_exc()
        return {"success": False, "error": str(e), "detail": err_detail}

if __name__ == '__main__':
    sys.stdin.reconfigure(encoding='utf-8')
    sys.stdout.reconfigure(encoding='utf-8')
    try:
        result = charan_pid_sync_init()
        print("RESULT_JSON:" + json.dumps(result))
    except Exception as e:
        err_out = {"success": False, "error": f"Run failure: {str(e)}"}
        print("RESULT_JSON:" + json.dumps(err_out))
