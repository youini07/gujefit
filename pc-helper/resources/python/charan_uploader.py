import sys
import json
import time
import os
import re
import uiautomator2 as u2
from ld_common import (
    SnapshotUI,
    tune_emulator_for_speed,
    ensure_app_up_to_date,
    dismiss_known_popups,
    request_vision_assist,
    proportional_scroll_to_safe_zone,
    safe_input_text,
    scale_xy,
    matches_exact_prod_code_text,
)

class _DummyShellResponse:
    def __init__(self, output="", exit_code=-1):
        self.output = output
        self.exit_code = exit_code


def safe_shell(d_obj, ld_port, cmd, timeout=10.0, retries=1, ignore_error=False):
    """
    왜 safe_shell이 필요한가: LDPlayer 콜드 부팅 직후 MediaProvider 바인더/SQLite 경합이나
    일시적인 ADB 소켓 지연이 발생할 때 기본 60초 블로킹(AdbShellError: adb read timeout)으로
    전체 업로드가 중단되는 문제를 방지하기 위해 짧은 타임아웃, u2 재연결, 에러 무시 옵션을 제공합니다.
    """
    last_err = None
    cur_d = d_obj
    for attempt in range(retries + 1):
        try:
            return cur_d.shell(cmd, timeout=timeout)
        except Exception as e:
            last_err = e
            print(f"[Python] [WARN] shell 명령 타임아웃/예외 (시도 {attempt + 1}/{retries + 1}): {cmd[:80]} -> {e}")
            if attempt < retries:
                try:
                    time.sleep(0.5)
                    cur_d = u2.connect(f"127.0.0.1:{ld_port}")
                    cur_d.implicitly_wait(10.0)
                    if hasattr(d_obj, "__dict__") and hasattr(cur_d, "__dict__"):
                        d_obj.__dict__.update(cur_d.__dict__)
                except Exception as conn_err:
                    print(f"[Python] [WARN] u2 재연결 실패: {conn_err}")
    if ignore_error:
        return _DummyShellResponse(output="", exit_code=-1)
    raise last_err


def configure_u2_fast_idle(d_obj):
    """
    왜 waitForIdleTimeout을 0으로 설정하는가:
    차란(Flutter) 앱의 로딩 스피너나 AI 아이콘 애니메이션이 재생 중일 때 UIAutomator 기본
    waitForIdle()이 'QueryController: Could not detect idle state' 경고를 내며 지연되거나
    접근성 노드를 놓치는 현상을 방지하기 위해 유휴 대기 타임아웃을 비활성화합니다.
    """
    try:
        d_obj.settings['wait_for_idle_timeout'] = 0
    except Exception:
        pass
    try:
        d_obj.jsonrpc.setConfigurator({"waitForIdleTimeout": 0, "waitForSelectorTimeout": 0})
    except Exception:
        pass


def reconnect_u2(d_obj, ld_port):
    """
    UIAutomator2 접근성 바인더(UiAutomationService)가 끊어져 SecurityException(INJECT_EVENTS)이나
    DeadObjectException이 발생했을 때 연결을 재수립합니다.
    """
    try:
        time.sleep(0.4)
        new_d = u2.connect(f"127.0.0.1:{ld_port}")
        new_d.implicitly_wait(10.0)
        configure_u2_fast_idle(new_d)
        if hasattr(d_obj, "__dict__") and hasattr(new_d, "__dict__"):
            d_obj.__dict__.update(new_d.__dict__)
        return new_d
    except Exception as conn_err:
        print(f"[Python] [WARN] u2 재연결 실패: {conn_err}")
        return d_obj


def _set_pc_clipboard_text(text):
    """
    LDPlayer 호스트-게스트 클립보드 양방향 동기화로 인해 이전 PC 클립보드 URL이 안드로이드로 역전파되는 것을 막기 위해
    PC 클립보드도 동일 텍스트로 맞춥니다.
    """
    try:
        import tkinter as tk
        r = tk.Tk()
        r.withdraw()
        r.clipboard_clear()
        if text:
            r.clipboard_append(text)
        r.update()
        r.destroy()
        return True
    except Exception as ex:
        print(f"[Python] PC 클립보드 동기화 경고: {str(ex)}")
        return False


def _clear_charan_stale_clipboard(d_obj):
    """
    사진 직접 등록 모드 진입 전 안드로이드 클립보드와 PC 클립보드 내 번개장터 잔여 링크를 모두 비웁니다.
    """
    try:
        d_obj.set_clipboard("")
        print("[Python] 사진 직접 등록 모드 — 이전 클립보드 링크 잔여물 초기화 완료")
    except Exception:
        pass
    try:
        import tkinter as tk
        r = tk.Tk()
        r.withdraw()
        try:
            cur = str(r.clipboard_get() or "")
        except Exception:
            cur = ""
        if "bunjang.co.kr" in cur:
            r.clipboard_clear()
            r.update()
        r.destroy()
    except Exception:
        pass


def _sync_charan_bunjang_clipboard(d_obj, ld_port, bunjang_url, bunjang_pid):
    """
    왜 안드로이드(uiautomator2) 클립보드 복사가 실패했을 때 PC 클립보드 성공만 믿고 통과하면 안 되는가:
    LDPlayer 클립보드 공유가 꺼져 있거나 지연된 상태에서 u2.set_clipboard가 실패하면,
    안드로이드 내부 클립보드에는 직전 상품의 번개장터 URL이 그대로 남아 타 상품 사진이 오등록되기 때문입니다.
    """
    _set_pc_clipboard_text(bunjang_url)
    u2_clip_ok = False
    last_u2_err = None

    for attempt in range(2):
        try:
            d_obj.set_clipboard(bunjang_url)
            u2_clip_ok = True
            print(f"[Python] 클립보드 복사 완료 (uiautomator2): {bunjang_url}")
            break
        except Exception as e:
            last_u2_err = e
            print(f"[Python] uiautomator2 클립보드 복사 실패 (시도 {attempt + 1}/2): {str(e)}")
            if attempt == 0:
                d_obj = reconnect_u2(d_obj, ld_port)

    verified_android_readback = False
    try:
        read_back = d_obj.clipboard
        if isinstance(read_back, str) and read_back.strip():
            if bunjang_pid in read_back:
                verified_android_readback = True
            else:
                print(f"[Python] [WARN] 클립보드 읽기값 불일치 감지 ({read_back}) -> 재복사 시도")
                d_obj.set_clipboard(bunjang_url)
                u2_clip_ok = True
                time.sleep(0.2)
                read_back_retry = d_obj.clipboard
                if isinstance(read_back_retry, str) and read_back_retry.strip():
                    if bunjang_pid not in read_back_retry:
                        raise Exception(
                            f"차란 클립보드 링크 무결성 오류: 기대 PID={bunjang_pid}, 실제 클립보드='{read_back_retry}' — "
                            f"타 상품 이미지 오등록 방지를 위해 중단합니다."
                        )
                    verified_android_readback = True
    except Exception as verify_err:
        if "무결성 오류" in str(verify_err):
            raise
        # Android 10+ 백그라운드 포커스 제한으로 읽기만 거부된 경우는 u2_clip_ok 여부로 판정

    if not u2_clip_ok and not verified_android_readback:
        raise Exception(
            f"차란 안드로이드 클립보드 복사 실패 (PID: {bunjang_pid}, 원인: {last_u2_err}) — "
            f"이전 상품 URL 오등록 방지를 위해 업로드를 안전 중단합니다."
        )


def charan_upload_init(data):
    try:
        # 0. 연결 및 기본 설정
        print("[Python] 차란(Charan) 업로더 초기화 시작...")
        ld_port = data.get('ldPort', 5555)
        d = u2.connect(f"127.0.0.1:{ld_port}")
        d.implicitly_wait(10.0)
        configure_u2_fast_idle(d)
        tune_emulator_for_speed(d, ld_port)
        
        remote_dir = "/sdcard/DCIM/Camera"
        
        # 왜 prod_code를 상단에서 초기화하고 bunjang_pid를 숫자 여부(isdigit)로 검증하는가:
        # 1) 사진 직접 등록 모드(9.2 상품명 입력)에서 prod_code 미정의(NameError)가 발생하지 않도록 보장하고,
        # 2) 삭제된 번개장터 PID('d443226419', '삭제됨', '미등록' 등)가 넘어오더라도 절대 링크 모드로 오작동하지 않게 하기 위함입니다.
        prod_code = str(data.get('prodCode', '')).strip()
        raw_bunjang_pid = str(data.get('bunjangPid', '')).strip()
        bunjang_pid = raw_bunjang_pid if raw_bunjang_pid.isdigit() else ""
        
        if bunjang_pid:
            print(f"[Python] 번개장터 링크 모드로 시작합니다 (PID: {bunjang_pid})")
            
            # 클립보드에 번개장터 링크 복사 및 무결성 검증 (실패 시 즉시 예외 발생으로 이전 상품 오등록 차단)
            bunjang_url = f"https://m.bunjang.co.kr/products/{bunjang_pid}"
            _sync_charan_bunjang_clipboard(d, ld_port, bunjang_url, bunjang_pid)
            
            # 앱만 재시작 (캐시 초기화 생략)
            package_name = "com.userapp.charan"
            d.app_stop(package_name)
        else:
            # 왜 사진 직접 등록 모드에서 클립보드를 비우는가:
            # 이전 작업에서 복사해 둔 번개장터 링크(이미 삭제된 상품 URL 등)가 안드로이드/PC 클립보드에 남아있으면,
            # 차란 앱의 '+ 판매' 화면 진입 시 앱이 자동으로 클립보드의 URL을 감지해 링크 입력란에 붙여넣기 때문입니다.
            _clear_charan_stale_clipboard(d)
            # 1. 기존 캐시 초기화 (후르츠패밀리 공용 폴더 /sdcard/Pictures/Fruits 잔여물까지 함께 비워 교차 오염 차단)
            safe_shell(d, ld_port, f"rm -rf {remote_dir} /sdcard/Pictures/Fruits", timeout=10.0, retries=1)
            safe_shell(d, ld_port, f"mkdir -p {remote_dir} /sdcard/Pictures/Fruits", timeout=10.0, retries=1)
            
            # 2. 앱 무조건 강제 종료 (이전 작업 잔여물 초기화)
            package_name = "com.userapp.charan"
            d.app_stop(package_name)
        
        # 3. 로컬 이미지 경로 로드 (Node.js 측에서 스캔하여 넘겨준 배열)
        image_paths = data.get('imagePaths', [])
        
        if not bunjang_pid:
            if not image_paths:
                raise Exception("차란 사진 직접 등록 모드 실패: 업로드할 이미지 파일 목록(imagePaths)이 비어 있습니다.")
            else:
                print(f"[Python] 앱플레이어로 이미지 {len(image_paths)}장 전송 중...")
                
                # 왜 com.android.providers.media 강제 종료를 제거했는가:
                # 안드로이드 코어 MediaProvider 프로세스를 강제 종료한 직후 content delete/insert와
                # MEDIA_SCANNER_SCAN_FILE 브로드캐스트를 동시에 호출하면 콜드 부팅 직후 바인더/SQLite 데드락이 발생하여
                # 60초 adb read timeout이 유발되므로 갤러리 UI 앱만 종료합니다.
                d.app_stop("com.sec.android.gallery3d")
                
                # 미디어 DB 캐시 초기화 (갤러리에 우리 이미지만 보이게 함)
                print("[Python] 미디어 DB 캐시 초기화...")
                safe_shell(d, ld_port, "timeout 8 content delete --uri content://media/external/images/media", timeout=10.0, retries=1, ignore_error=True)
                
                # 왜 1초 간격 타임스탬프와 업로드별 고유 batch_tag 파일명을 사용하는가:
                # 연속 업로드 시 -len*10초 과거 타임스탬프로 인해 직전 상품 사진이 더 최신으로 정렬되는 역전 현상을 막고,
                # 고정 파일명(img_00.jpg) 재사용에 따른 앱 내 이미지 썸네일 캐시 오염을 차단하기 위함입니다.
                image_paths_to_push = list(reversed(image_paths))
                uploaded_remote_paths = []
                batch_tag = f"ba{int(time.time() * 1000)}"
                base_timestamp = int(time.time()) - len(image_paths_to_push) + 1
                
                for idx, local_path in enumerate(image_paths_to_push):
                    ext = os.path.splitext(local_path)[1] or ".jpg"
                    target_name = f"{batch_tag}_{idx:02d}{ext}"
                    remote_path = f"{remote_dir}/{target_name}"
                    
                    d.push(local_path, remote_path)
                    uploaded_remote_paths.append(remote_path)
                    
                    file_timestamp = base_timestamp + idx
                    touch_time = time.strftime('%Y%m%d%H%M.%S', time.localtime(file_timestamp))

                    ls_out = safe_shell(d, ld_port, f"ls -l {remote_path} && touch -t {touch_time} {remote_path}", timeout=10.0, retries=1).output
                    if "No such file" in ls_out or ls_out.strip() == "":
                        raise Exception(f"이미지 전송 실패: 기기에 {remote_path} 파일이 없습니다. (PC 경로: {local_path})")

                    media_reg_cmd = (
                        f"timeout 5 content insert --uri content://media/external/images/media "
                        f"--bind _data:s:{remote_path} --bind date_added:l:{file_timestamp} --bind date_modified:l:{file_timestamp} >/dev/null 2>&1; "
                        f"timeout 5 am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file://{remote_path} >/dev/null 2>&1"
                    )
                    safe_shell(d, ld_port, media_reg_cmd, timeout=10.0, retries=0, ignore_error=True)
                    time.sleep(0.2)

                # 백그라운드 미디어 스캐너가 재등록했을 수 있는 이전 배치(타 상품) 레코드를 한 번 더 정밀 제거
                safe_shell(
                    d,
                    ld_port,
                    f"timeout 6 content delete --uri content://media/external/images/media --where \"_data NOT LIKE '%{batch_tag}%'\" >/dev/null 2>&1",
                    timeout=10.0,
                    retries=0,
                    ignore_error=True
                )

                media_out = safe_shell(
                    d,
                    ld_port,
                    "timeout 5 content query --uri content://media/external/images/media --projection _data --sort date_added\\ DESC",
                    timeout=10.0,
                    retries=0,
                    ignore_error=True
                ).output
                registered = sum(1 for line in media_out.splitlines() if batch_tag in line)
                print(f"[Python] 미디어 DB 등록 확인: {registered}/{len(image_paths_to_push)}장 (batch={batch_tag})")
                if registered < len(image_paths_to_push):
                    print("[Python] [WARN] 일부 이미지가 미디어 DB에 없습니다. 재삽입 시도...")
                    for re_idx, remote_path in enumerate(uploaded_remote_paths):
                        if f"/{os.path.basename(remote_path)}" not in media_out:
                            re_timestamp = base_timestamp + re_idx
                            safe_shell(
                                d,
                                ld_port,
                                f"timeout 5 content insert --uri content://media/external/images/media --bind _data:s:{remote_path} --bind date_added:l:{re_timestamp} --bind date_modified:l:{re_timestamp} >/dev/null 2>&1",
                                timeout=10.0,
                                retries=0,
                                ignore_error=True
                            )
                            time.sleep(0.2)
                    time.sleep(1.5)

                # 최종 무결성 검증:
                # 이전 배치 레코드 삭제 실패 + 현재 배치 일부 누락 시 상위 썸네일 슬롯에 타 상품 사진이 끼어 클릭되는 현상 원천 차단
                final_media_out = safe_shell(
                    d,
                    ld_port,
                    "timeout 5 content query --uri content://media/external/images/media --projection _data --sort date_added\\ DESC",
                    timeout=10.0,
                    retries=0,
                    ignore_error=True
                ).output
                data_lines = [ln.strip() for ln in final_media_out.splitlines() if "_data=" in ln]
                if any(batch_tag not in ln for ln in data_lines):
                    safe_shell(
                        d,
                        ld_port,
                        f"timeout 6 content delete --uri content://media/external/images/media --where \"_data NOT LIKE '%{batch_tag}%'\" >/dev/null 2>&1",
                        timeout=10.0,
                        retries=0,
                        ignore_error=True
                    )
                    time.sleep(0.8)
                    final_media_out = safe_shell(
                        d,
                        ld_port,
                        "timeout 5 content query --uri content://media/external/images/media --projection _data --sort date_added\\ DESC",
                        timeout=10.0,
                        retries=0,
                        ignore_error=True
                    ).output
                    data_lines = [ln.strip() for ln in final_media_out.splitlines() if "_data=" in ln]

                expected_count = len(image_paths_to_push)
                registered_final = sum(1 for ln in data_lines if batch_tag in ln)
                top_slice = data_lines[:expected_count]
                foreign_in_top = [ln for ln in top_slice if batch_tag not in ln]
                if foreign_in_top or (registered_final < expected_count and len(data_lines) > registered_final):
                    raise Exception(
                        f"갤러리 미디어 DB 무결성 오류: 타 상품 잔존 이미지 감지로 업로드를 안전 중단합니다 "
                        f"(현재배치 {registered_final}/{expected_count}장, 상위슬롯 외부파일 {len(foreign_in_top)}건)"
                    )
                if data_lines and registered_final < expected_count:
                    raise Exception(
                        f"갤러리 미디어 DB 등록 미완료: {registered_final}/{expected_count}장만 등록되어 업로드를 중단합니다."
                    )

                print("[Python] 이미지 전송 완료 및 미디어 스캐닝 무결성 검증 완료")

        # 4. 차란 앱 실행 (이전 상태 찌꺼기 방지를 위해 강제 종료 후 시작)
        print("[Python] 차란 앱 초기화 중...")
        d.app_stop(package_name)
        time.sleep(2.0)
        d.app_start(package_name)
        time.sleep(5.0)
        
        def safe_click(x, y):
            """
            왜 safe_click이 필요한가: uiautomator2의 d.click()이 간헐적인 UiAutomation 바인더 끊김으로
            SecurityException(INJECT_EVENTS)을 던지더라도 커널 레벨 adb input tap으로 즉시 폴백하고
            세션을 복구하여 업로드 중단을 방지합니다.
            """
            ix, iy = int(x), int(y)
            try:
                d.click(ix, iy)
            except Exception as e:
                print(f"[Python] [WARN] d.click({ix}, {iy}) 예외 발생 -> adb input tap 폴백 실행: {e}")
                safe_shell(d, ld_port, f"input tap {ix} {iy}", timeout=8.0, retries=1, ignore_error=True)
                reconnect_u2(d, ld_port)

        def safe_swipe(x1, y1, x2, y2, duration=0.4):
            """
            왜 safe_swipe가 필요한가: 스크롤 도중 SecurityException(INJECT_EVENTS) 발생 시
            프로세스가 크래시나는 문제를 막기 위해 adb input swipe 폴백 및 u2 재연결을 수행합니다.
            """
            ix1, iy1, ix2, iy2 = int(x1), int(y1), int(x2), int(y2)
            dur_ms = max(150, int(float(duration) * 1000))
            try:
                d.swipe(ix1, iy1, ix2, iy2, duration)
            except Exception as e:
                print(f"[Python] [WARN] d.swipe 예외 발생 -> adb input swipe 폴백 실행: {e}")
                safe_shell(d, ld_port, f"input swipe {ix1} {iy1} {ix2} {iy2} {dur_ms}", timeout=8.0, retries=1, ignore_error=True)
                reconnect_u2(d, ld_port)

        def safe_el_click(el, fallback_xy=None):
            """
            UI 요소의 bounds 중심점을 미리 확보한 뒤 .click()을 시도하고,
            예외 발생 시 중심 좌표(또는 fallback_xy)에 대해 safe_click을 수행합니다.
            """
            cx, cy = fallback_xy if fallback_xy else (None, None)
            try:
                b = el.info.get('bounds')
                if b:
                    cx = (b['left'] + b['right']) // 2
                    cy = (b['top'] + b['bottom']) // 2
            except Exception:
                pass
            try:
                el.click()
                return (cx, cy)
            except Exception as e:
                print(f"[Python] [WARN] el.click() 예외 발생 -> 좌표 클릭 폴백: {e}")
                if cx is not None and cy is not None:
                    safe_click(cx, cy)
                else:
                    reconnect_u2(d, ld_port)
                return (cx, cy)

        # [헬퍼] 차란(Flutter) 앱의 content-desc 우선 탐색 및 text 폴백 함수 (타임아웃 폴링 지원)
        def find_ui(keyword, exact=False, timeout=0):
            """
            차란 앱은 Flutter 기반이므로 모든 텍스트 정보가 text가 아닌 content-desc(description)에 주로 렌더링됩니다.
            1순위로 description을 탐색하고, 없을 경우 2순위로 text를 탐색합니다.
            timeout > 0 인 경우 지정된 시간 동안 description과 text를 모두 폴링하여 탐색합니다.
            """
            end_time = time.time() + max(0, timeout)
            while True:
                try:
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
                except Exception as e:
                    print(f"[Python] [WARN] find_ui('{keyword}') 탐색 중 예외 발생, u2 재연결: {e}")
                    reconnect_u2(d, ld_port)
                if time.time() >= end_time:
                    # 존재하지 않을 때에도 Flutter 기본 속성인 description 셀렉터를 반환
                    return d(description=keyword) if exact else d(descriptionContains=keyword)
                time.sleep(0.4)

        # 왜 최우측 가장자리(w * 0.975, 720px 기준 X=702px)를 사용하는가:
        # 차란 앱의 입력창(상품명, 자세한 설명, 가격 등 EditText)은 가로 bounds가 [40, y1][680, y2](화면의 5.5%~94.4%)를 차지합니다.
        # 기존 80~90%(576~648px) 지점에서 드래그하면 텍스트 입력창 내부를 건드려 화면 전체 대신 텍스트 박스 내부 스크롤이 헛돌게 되므로,
        # 모든 EditText의 우측 끝(680px) 바깥쪽인 최우측 여백 가장자리(97.5% = 702px)를 사용해 간섭을 원천 차단합니다.
        EDGE_SCROLL_X_RATIO = 0.975

        def scroll_label_into_safe_view(label_el, safe_bottom_ratio=0.62):
            """
            Flutter ScrollView 특성상 라벨이 화면 하단(예: h * 0.62 아래)에 걸쳐 있으면
            그 아래에 위치한 입력창(EditText)이나 버튼(Button)이 접근성 트리(Accessibility Tree)에
            아직 마운트되지 않거나 클리핑됩니다.
            비례 드래그 스크롤(proportional_scroll_to_safe_zone)을 사용해 최우측 가장자리(97.5%)에서
            남은 픽셀 거리만큼만 관성 없이 끌어올려 오버스크롤과 입력창 침범을 동시에 방지합니다.
            """
            try:
                if label_el and label_el.exists:
                    b = label_el.info['bounds']
                    if b['bottom'] > int(h * safe_bottom_ratio):
                        # 왜 인자 순서가 (d, ld_port, b, w, h, ...)인가:
                        # ld_common.proportional_scroll_to_safe_zone의 정식 시그니처에 맞춰 node_bounds(b)를 먼저 전달해야
                        # TypeError 없이 실제 비례 드래그 스크롤이 수행되어 하단 입력창이 접근성 트리에 마운트됩니다.
                        moved = proportional_scroll_to_safe_zone(
                            d,
                            ld_port,
                            b,
                            w,
                            h,
                            safe_bottom_ratio=safe_bottom_ratio,
                            target_y_ratio=0.34,
                            edge_x_ratio=EDGE_SCROLL_X_RATIO,
                        )
                        if not moved:
                            edge_x = int(w * EDGE_SCROLL_X_RATIO)
                            safe_swipe(edge_x, int(h * 0.68), edge_x, int(h * 0.35), 0.45)
                        time.sleep(0.55)
                        return True
            except Exception:
                pass
            return False

        def find_clickable_edittext_below(label_bounds, max_dist=380):
            """
            차란 앱의 입력 필드는 외부 EditText(clickable=False) 안에 내부 EditText(clickable=True)가
            중첩된 구조를 가집니다. 또한 uiautomator2의 .down()은 라벨과 가로 좌표(left~right)가
            겹치지 않으면 탐색에 실패할 수 있으므로, Y좌표 기준으로 가장 가까운 실제 입력 가능 EditText를 찾습니다.
            """
            candidates = []
            for clickable_only in [True, False]:
                ets = d(className="android.widget.EditText", clickable=clickable_only) if clickable_only else d(className="android.widget.EditText")
                if not ets.exists:
                    continue
                for i in range(len(ets)):
                    try:
                        et = ets[i]
                        eb = et.info['bounds']
                        dist = eb['top'] - label_bounds['bottom']
                        if -20 <= dist <= max_dist:
                            candidates.append((dist, et))
                    except Exception:
                        continue
                if candidates:
                    candidates.sort(key=lambda x: x[0])
                    return candidates[0][1]
            return None

        def find_desc_section_label():
            """
            '자세한 설명' 섹션 라벨(View)을 정확히 탐색합니다.
            주의: 사이즈 팝업에서 "'자세한 설명'에 작성"을 선택한 경우, 메인 화면 사이즈 영역에
            Button(content-desc="'자세한 설명'에 작성")이 생성되므로 단순 descriptionContains("자세한 설명")를
            사용하면 사이즈 칩 버튼을 설명 라벨로 오인하는 버그가 발생합니다.
            따라서 정확히 일치하는 View(description="자세한 설명")를 1순위로 찾고,
            폴백 시에도 Button 클래스나 '작성' 문구가 포함된 요소는 제외합니다.
            """
            exact_view = d(className="android.view.View", description="자세한 설명")
            if exact_view.exists:
                return exact_view
            exact_el = find_ui("자세한 설명", exact=True)
            if exact_el.exists:
                return exact_el
            candidates = d(descriptionContains="자세한 설명")
            if candidates.exists:
                for i in range(len(candidates)):
                    try:
                        cand = candidates[i]
                        info_c = cand.info
                        cd = info_c.get('contentDescription') or ''
                        cls = info_c.get('className') or ''
                        if '작성' not in cd and cls != 'android.widget.Button':
                            return cand
                    except Exception:
                        continue
            return d(description="자세한 설명")

        def find_price_section_label():
            """
            '가격' 섹션 라벨(View)을 정확히 탐색합니다.
            주의: 상세 설명 EditText 내부에 '가격'이라는 단어가 포함된 경우 find_ui("가격")가
            상세 설명 EditText를 가격 라벨로 오인할 수 있으므로, 반드시 View 클래스이면서
            '가격' 또는 '가격 *'으로 시작하는 라벨만 타겟팅합니다.
            """
            exact_view = d(className="android.view.View", description="가격")
            if exact_view.exists:
                return exact_view
            star_view = d(className="android.view.View", descriptionStartsWith="가격")
            if star_view.exists:
                return star_view
            exact_text = d(className="android.view.View", text="가격")
            if exact_text.exists:
                return exact_text
            return d(className="android.view.View", description="가격")

        def detect_charan_login_required():
            """
            왜 비로그인 감지 함수를 별도로 두는가:
            차란 앱 세션이 만료되어 로그인/본인인증 화면이 떠 있는데도 좌표 클릭만 반복하다가
            마지막에 'AI 상품 등록' 타이틀이 없다는 이유로 성공 오판하는 현상을 첫 관문에서 즉시 차단하기 위함입니다.
            """
            login_markers = [
                "카카오로 시작하기",
                "카카오로 계속하기",
                "휴대폰 번호로 시작하기",
                "휴대폰 번호로 계속하기",
                "네이버로 시작하기",
                "애플로 계속하기",
                "로그인하고",
                "로그인해 주세요",
                "본인인증",
            ]
            for marker in login_markers:
                try:
                    if find_ui(marker).exists:
                        return marker
                except Exception:
                    continue
            return ""

        def summarize_visible_screen(max_items=5):
            """실패 원인 추적용으로 현재 화면의 주요 문구(content-desc/text)를 추출합니다."""
            snippets = []
            try:
                xml_str = d.dump_hierarchy() or ""
                for attr in ("content-desc", "text"):
                    for m in re.finditer(rf'{attr}="([^"]+)"', xml_str):
                        val = m.group(1).strip().replace("\n", " ")
                        if len(val) >= 2 and val not in snippets:
                            snippets.append(val[:40])
                            if len(snippets) >= max_items:
                                return " / ".join(snippets)
            except Exception:
                pass
            return " / ".join(snippets) if snippets else "화면 텍스트 미감지"

        if not prod_code:
            raise Exception("상품코드(prodCode)가 비어 있어 차란 업로드 및 실물 검증을 진행할 수 없습니다.")

        # 5. 로비(홈 화면) 로딩 완료 폴링 및 앱 강제 업데이트 / 비로그인 / 돌발 이벤트 팝업 방어
        print("[Python] 홈 로비 화면 로딩 완료 및 업데이트/로그인/팝업 확인 중...")
        def wait_until_lobby_ready(timeout_sec=24.0):
            deadline = time.time() + timeout_sec
            login_hit_count = 0
            vision_tried = False
            while time.time() < deadline:
                try:
                    # 1) 오랜만에 실행하여 Play 스토어 앱 강제 업데이트가 필요한 경우 자동 업데이트 진행 후 복귀
                    if ensure_app_up_to_date(d, ld_port, package_name, "차란"):
                        deadline = time.time() + 24.0
                        continue

                    snap = SnapshotUI.capture(d, ld_port)

                    # 2) Braze 인앱 팝업 · 성별 선택 · 신규 프로모션 모달 등 알려진 돌발 팝업 닫기
                    if dismiss_known_popups(d, ld_port, package_name, snap=snap):
                        time.sleep(0.8)
                        continue

                    if (d(resourceId="com.userapp.charan:id/com_braze_inappmessage_html_webview").exists or
                        d(resourceId="com.userapp.charan:id/com_braze_inappmessage_html").exists or
                        find_ui("성별을 선택해 주세요").exists):
                        print("[Python] 로비 로딩 중 팝업 발견됨 - 뒤로가기(Back)로 닫기 시도")
                        d.press("back")
                        time.sleep(1.0)
                        continue

                    login_marker = detect_charan_login_required()
                    if login_marker and not (d(descriptionContains="mycharan").exists or find_ui("마이차란").exists):
                        login_hit_count += 1
                        if login_hit_count >= 2:
                            raise Exception(
                                f"차란 앱에 로그인이 되어 있지 않습니다 ('{login_marker}' 화면 감지). LDPlayer에서 차란 로그인을 먼저 완료해주세요."
                            )

                    # 왜 SnapshotUI.find_first를 사용하는가:
                    # ld_common.SnapshotUI는 find_first()를 통해 노드 객체를 반환하므로 None 여부로 확인해야 AttributeError가 발생하지 않습니다.
                    has_lobby_tab = (
                        snap.find_first("mycharan") is not None
                        or snap.find_first("마이차란") is not None
                        or d(descriptionContains="mycharan").exists
                        or find_ui("마이차란").exists
                    )
                    has_lobby_header = (
                        snap.find_first("homeHeaderSearchButton", exact=True) is not None
                        or snap.find_first("HOME") is not None
                        or snap.find_first("탭 5개 중") is not None
                        or d(description="homeHeaderSearchButton").exists
                        or d(descriptionContains="HOME").exists
                        or d(descriptionContains="탭 5개 중").exists
                    )
                    if has_lobby_tab and has_lobby_header:
                        return True

                    # 3) XML에 닫기 텍스트가 없는 통이미지 신규 이벤트 배너로 막혔을 때 Gemini Vision 자가 치유 1회 수행
                    if not vision_tried and (deadline - time.time()) < 9.0:
                        vision_tried = True
                        v_res = request_vision_assist(
                            d,
                            ld_port,
                            package_name,
                            "차란",
                            "차란 홈 화면 진입을 가리고 있는 이벤트 팝업이나 안내 모달의 닫기(X) 버튼 찾기",
                        )
                        if isinstance(v_res, dict) and v_res.get("handled"):
                            deadline = max(deadline, time.time() + 6.0)
                            continue
                except Exception as lobby_err:
                    err_s = str(lobby_err)
                    if "로그인이 되어 있지 않습니다" in err_s or "PLAYSTORE_LOGIN_REQUIRED:" in err_s:
                        raise
                time.sleep(0.6)
            return False

        lobby_ready = wait_until_lobby_ready(24.0)
        if not lobby_ready:
            # 스플래시 멈춤이나 일시적 팝업 가림일 수 있으므로 1회 앱 재시작으로 복구 시도 후 재검증
            print("[Python] [WARN] 1차 홈 로비 진입 미확인 — 차란 앱 1회 재시작 후 재확인합니다...")
            d.app_stop(package_name)
            time.sleep(1.5)
            d.app_start(package_name)
            time.sleep(4.0)
            lobby_ready = wait_until_lobby_ready(20.0)
            if not lobby_ready:
                login_marker = detect_charan_login_required()
                if login_marker:
                    raise Exception(
                        f"차란 앱 비로그인 상태 감지 ('{login_marker}'). LDPlayer에서 차란 로그인을 완료한 뒤 다시 시도해주세요."
                    )
                raise Exception(
                    f"차란 홈 로비 화면 진입 실패 — 앱 로딩 지연 또는 미확인 팝업 상태입니다 (현재 화면: {summarize_visible_screen()})"
                )

        time.sleep(1.2)
        dismiss_known_popups(d, ld_port, package_name)

        if (d(resourceId="com.userapp.charan:id/com_braze_inappmessage_html_webview").exists(timeout=1.0) or
            d(resourceId="com.userapp.charan:id/com_braze_inappmessage_html").exists):
            print("[Python] Braze 이벤트 팝업 발견됨 - 뒤로가기(Back)로 닫기 시도")
            d.press("back")
            time.sleep(1.0)

        # 팝업 1: "성별을 선택해 주세요" (content-desc 및 text 모두 폴링 확인)
        gender_popup = find_ui("성별을 선택해 주세요", timeout=1.0)
        if gender_popup.exists:
            print("[Python] 성별 선택 팝업 발견됨 - 닫기(X) 시도")
            d.press("back")
            time.sleep(1.0)
            
            if find_ui("성별을 선택해 주세요").exists:
                d.click(0.9, 0.2) # 우상단 비율 클릭 폴백
                time.sleep(1.0)
                
        # 6. 우측 하단 '판매' 플로팅 버튼 클릭 및 진입 필수 검증
        # 주의: 홈 화면의 View(description="판매")는 화면 전체([0,48][720,1168])를 덮는 루트 컨테이너이며,
        # 내부에 쇼핑 피드 아이콘('남성 신발' 등)이 먼저 배치되어 있어 .child() 탐색 시 쇼핑 카테고리를 오클릭합니다.
        # 따라서 고정된 우측 하단 플로팅 '+ 판매' 버튼([516,1048][688,1136], 화면의 85%, 85%)을 직접 타겟팅하고 진입 여부를 엄격히 검증합니다.
        print("[Python] '판매' 버튼 클릭 시도...")
        time.sleep(1.2) # 홈 화면 렌더링 안정화 대기
        
        info = d.info
        w, h = info['displayWidth'], info['displayHeight']
        
        sell_entry_confirmed = False
        for attempt in range(3):
            safe_click(int(w * 0.85), int(h * 0.85))
            print(f"[Python] '판매' 플로팅 버튼 좌표(85%, 85%) 클릭 완료 (시도 {attempt + 1}/3)")
            time.sleep(2.2)

            login_marker = detect_charan_login_required()
            if login_marker:
                raise Exception(
                    f"차란 '+ 판매' 클릭 후 로그인 화면('{login_marker}')이 감지되었습니다. LDPlayer에서 차란 로그인을 먼저 완료해주세요."
                )
            
            # 판매 방식 선택 팝업('옷장정리 방법'/'직접 판매') 또는 등록 화면('사진으로 등록하기'/'번개장터') 진입 여부 검증
            if (find_ui("옷장정리 방법").exists or
                find_ui("직접 판매").exists or
                find_ui("사진으로 등록하기").exists or
                find_ui("번개장터").exists or
                find_ui("다른 서비스에서").exists):
                sell_entry_confirmed = True
                print("[Python] 판매 등록 화면/팝업 진입 확인됨")
                break
            else:
                print("[Python] 아직 판매 화면으로 전환되지 않음 — 잔여 팝업 닫기 후 재시도 준비...")
                if not dismiss_known_popups(d, ld_port, package_name):
                    if (d(resourceId="com.userapp.charan:id/com_braze_inappmessage_html_webview").exists or
                        find_ui("성별을 선택해 주세요").exists):
                        d.press("back")
                    elif attempt == 1:
                        request_vision_assist(
                            d,
                            ld_port,
                            package_name,
                            "차란",
                            "차란 우하단 '+ 판매' 버튼을 가리고 있는 돌발 팝업 닫기 또는 '+ 판매' 버튼 클릭",
                        )
                time.sleep(1.0)

        if not sell_entry_confirmed:
            raise Exception(
                f"차란 '+ 판매' 등록 메뉴 진입 실패 — 화면 전환이 확인되지 않아 업로드를 중단합니다 (현재 화면: {summarize_visible_screen()})"
            )
        
        # '옷장정리 방법' 팝업 방어 (위탁 판매 / 직접 판매) - descriptionContains 및 textContains 모두 대응
        print("[Python] 판매 방식 선택 팝업(옷장정리 방법) 확인 중...")
        if find_ui("옷장정리 방법", timeout=2).exists or find_ui("직접 판매").exists:
            print("[Python] '옷장정리 방법' 팝업 감지됨. '직접 판매' 선택 및 '판매하기' 클릭 시도")
            
            direct_sell_opt = find_ui("직접 판매")
            if direct_sell_opt.exists:
                safe_el_click(direct_sell_opt)
                time.sleep(1.0)
                
            sell_confirm_btn = find_ui("판매하기")
            if sell_confirm_btn.exists:
                safe_el_click(sell_confirm_btn)
            else:
                safe_click(int(w * 0.5), int(h * 0.85)) # 하단 판매하기 버튼 물리 좌표 폴백
                
            time.sleep(3.0)
            if find_ui("옷장정리 방법").exists:
                # 팝업이 닫히지 않은 경우 1회 재클릭 후 여전히 그대로면 실패 처리
                sell_confirm_retry = find_ui("판매하기")
                if sell_confirm_retry.exists:
                    safe_el_click(sell_confirm_retry)
                else:
                    safe_click(int(w * 0.5), int(h * 0.85))
                time.sleep(2.5)
                if find_ui("옷장정리 방법").exists:
                    raise Exception("차란 '옷장정리 방법 -> 직접 판매' 진입에 실패했습니다.")

        
        if bunjang_pid:
            # 7-8. 번개장터 클립보드 링크 자동 등록 (화면 감지 링크 PID 최종 교차 검증)
            print("[Python] 번개장터 자동 등록 버튼 탐색...")
            time.sleep(2.0)

            try:
                ui_xml = d.dump_hierarchy() or ""
                detected_matches = re.findall(r"bunjang\.co\.kr/products/(\d{4,})(\.{2,}|…)?", ui_xml)
                for shown_pid, ellipsis_mark in detected_matches:
                    is_truncated = bool(ellipsis_mark)
                    if is_truncated:
                        # 말줄임표로 잘린 배너의 경우 최소 7자리 이상 일치하거나 접두사가 일치해야 통과
                        is_match = bunjang_pid.startswith(shown_pid) and (
                            len(shown_pid) >= 7 or len(shown_pid) == len(bunjang_pid)
                        )
                    else:
                        is_match = shown_pid == bunjang_pid
                    if not is_match:
                        raise Exception(
                            f"차란 화면에 이전 상품 번개장터 링크({shown_pid}{ellipsis_mark or ''})가 감지되어 오등록 방지를 위해 중단합니다 (현재 PID: {bunjang_pid})."
                        )
            except Exception as ui_verify_err:
                if "오등록 방지를 위해 중단" in str(ui_verify_err):
                    raise
            
            # [1순위: 논리적 UI 탐색] '번개장터 ... 등록하기' 또는 '다른 서비스에서 판매중인 상품 링크 가져오기'
            register_btn = find_ui("번개장터")
            if not register_btn.exists:
                register_btn = find_ui("다른 서비스에서 판매중인 상품 링크")
            if not register_btn.exists:
                register_btn = find_ui("링크로 등록")
                
            if register_btn.exists:
                safe_el_click(register_btn)
                print("[Python] '번개장터/외부링크 등록하기' 버튼(논리적 UI) 클릭 완료")
            else:
                # 클립보드 배너가 화면에 안 떴다면 허공 클릭으로 오진행하지 않도록 현재 판매 등록 화면인지 확인
                if not (find_ui("사진으로 등록하기").exists or find_ui("다른 서비스").exists):
                    raise Exception(
                        f"차란 번개장터 링크 등록 화면을 찾을 수 없습니다 (PID: {bunjang_pid}, 현재 화면: {summarize_visible_screen()})"
                    )
                safe_click(int(w * 0.5), int(h * 0.95))
                print("[Python] '번개장터 등록하기' 버튼(물리 좌표 폴백) 클릭 완료")
                
            time.sleep(2.0)
            
            # '등록 전 확인해 주세요.' 팝업
            print("[Python] 필수 동의 체크박스 클릭...")
            for label, fallback_y in [("본인이 직접", 0.77), ("수집·정리", 0.83)]:
                el = find_ui(label)
                if el.exists:
                    bounds = el.info['bounds']
                    click_y = (bounds['top'] + bounds['bottom']) // 2
                    safe_click(int(w * 0.1), click_y) # 체크박스가 있는 좌측 10% 영역 클릭
                    time.sleep(0.5)
                else:
                    # 텍스트를 못 찾을 경우 화면 비율로 강제 클릭 폴백
                    safe_click(int(w * 0.1), int(h * fallback_y))
                    time.sleep(0.5)
            
            confirm_btn = find_ui("확인", exact=True)
            if confirm_btn.exists:
                safe_el_click(confirm_btn)
                print("[Python] '확인' 버튼(논리적 UI) 클릭 완료")
            else:
                safe_click(int(w * 0.5), int(h * 0.92)) # 확인 버튼 비율상 위치 폴백
                print("[Python] '확인' 버튼(물리 좌표 폴백) 클릭 완료")
                
            time.sleep(5.0)

            # 번개장터 링크 크롤링 실패(방금 등록된 번개장터 링크 미색인/비공개/링크 오류) 팝업 즉시 감지
            # 왜 'CHARAN_LINK_FETCH_FAILED:' 접두사를 명시하는가:
            # Electron 오케스트레이터가 이를 감지하면 작업을 실패 종료하지 않고 즉시 로컬 사진을 로드해
            # '사진으로 등록하기' 모드로 자동 전환(Auto-Fallback)하여 재시도할 수 있기 때문입니다.
            if find_ui("이미 등록된").exists:
                raise Exception(f"차란 번개장터 링크({bunjang_pid})는 이미 차란에 등록된 상품입니다.")
            for link_err_kw in ["불러올 수 없", "유효하지 않", "삭제된 상품", "존재하지 않", "지원하지 않", "링크를 확인"]:
                if find_ui(link_err_kw).exists:
                    raise Exception(
                        f"CHARAN_LINK_FETCH_FAILED: 차란 번개장터 링크({bunjang_pid}) 불러오기 실패 ('{link_err_kw}' 감지)"
                    )
            
        else:
            # 7. '사진으로 등록하기' 클릭
            print("[Python] '사진으로 등록하기' 메뉴 진입 시도...")
            time.sleep(1.0)
            
            # [1순위: 논리적 UI 탐색] content-desc="사진으로 등록하기" 버튼 탐색
            photo_reg_btn = find_ui("사진으로 등록하기", timeout=3)
            if photo_reg_btn.exists:
                safe_el_click(photo_reg_btn)
                print("[Python] '사진으로 등록하기' 버튼(논리적 UI) 클릭 완료")
            else:
                # [2순위: 물리 좌표 폴백] 세로 77% 지점 클릭
                safe_click(int(w * 0.5), int(h * 0.77))
                print("[Python] '사진으로 등록하기' 버튼(물리 좌표 폴백) 클릭 완료")
            time.sleep(2.5)

            # 안드로이드 사진/미디어 접근 권한 허용 팝업이 뜬 경우 자동 수락
            for perm_kw in ["모두 허용", "앱 사용 중에만 허용", "허용"]:
                perm_btn = d(className="android.widget.Button", textContains=perm_kw)
                if perm_btn.exists:
                    print(f"[Python] 갤러리 권한 팝업('{perm_kw}') 감지 -> 자동 허용 클릭")
                    safe_el_click(perm_btn)
                    time.sleep(1.8)
                    break
            
            # 8. 갤러리 진입 여부 필수 검증 및 이미지 선택
            # 왜 갤러리 진입 검증이 필수인가:
            # '사진으로 등록하기' 클릭이 씹혀 이전 화면에 머물러 있는데 3열 그리드 물리 좌표를 찍으면
            # 엉뚱한 메뉴가 눌리고 이후 폼 미진입 상태로 허공 클릭이 이어지기 때문입니다.
            gallery_entered = (
                find_ui("최근 항목", timeout=3).exists or
                find_ui("선택 완료하기").exists or
                not find_ui("사진으로 등록하기").exists
            )
            if not gallery_entered:
                # 1회 재시도
                retry_photo_btn = find_ui("사진으로 등록하기")
                if retry_photo_btn.exists:
                    safe_el_click(retry_photo_btn)
                    time.sleep(2.5)
                gallery_entered = (
                    find_ui("최근 항목", timeout=2).exists or
                    find_ui("선택 완료하기").exists or
                    not find_ui("사진으로 등록하기").exists
                )
                if not gallery_entered:
                    raise Exception(
                        f"차란 '사진으로 등록하기' 갤러리 화면 진입에 실패했습니다 (현재 화면: {summarize_visible_screen()})"
                    )

            print("[Python] 갤러리 진입 확인 완료. 이미지 선택을 시작합니다...")
            time.sleep(1.0)
            
            image_count = len(image_paths_to_push)
            selected_by_ui = False
            
            # [1순위: 논리적 위젯 탐색]
            # 갤러리 그리드에서 첫 번째 칸('사진 촬영 하기')은 android.view.View이고,
            # 실제 사진 썸네일들은 ScrollView 내부의 클릭 가능한 android.widget.ImageView로 렌더링됩니다.
            try:
                gallery_imgs = d(className="android.widget.ImageView", clickable=True)
                valid_thumbnails = []
                if gallery_imgs.exists:
                    for i in range(len(gallery_imgs)):
                        img_el = gallery_imgs[i]
                        ib = img_el.info['bounds']
                        # 상단 헤더(y < 16%)와 하단 완료 버튼(y > 85%)을 제외한 그리드 영역 내 썸네일만 필터링
                        if int(h * 0.16) <= ib['top'] and ib['bottom'] <= int(h * 0.85):
                            valid_thumbnails.append((ib['top'] // 80, ib['left'], img_el))
                            
                # 행(top) -> 열(left) 순서로 정렬하여 필요한 개수만큼 클릭
                if len(valid_thumbnails) >= image_count and image_count > 0:
                    valid_thumbnails.sort(key=lambda x: (x[0], x[1]))
                    for idx in range(image_count):
                        safe_el_click(valid_thumbnails[idx][2])
                        time.sleep(0.4)
                    selected_by_ui = True
                    print(f"[Python] 갤러리 썸네일 위젯(ImageView) 논리적 탐색으로 {image_count}장 선택 완료")
            except Exception as ex:
                print(f"[Python] 갤러리 논리적 썸네일 선택 중 예외 발생, 그리드 좌표 폴백으로 전환: {str(ex)}")
                selected_by_ui = False

            # [2순위: 3열 그리드 물리 좌표 폴백]
            if not selected_by_ui:
                cols = 3
                start_y = int(h * 0.18) # 약 18% 지점부터 그리드 시작 (0번 칸은 카메라)
                cell_w = w / cols
                cell_h = cell_w
                
                for i in range(1, image_count + 1):
                    col = i % cols
                    row = i // cols
                    cx = int(cell_w * col + cell_w / 2)
                    cy = int(start_y + cell_h * row + cell_h / 2)
                    safe_click(cx, cy)
                    time.sleep(0.5)
                print(f"[Python] 갤러리 그리드 물리 좌표 폴백으로 {image_count}장 선택 완료")
                
            print(f"[Python] '선택 완료하기' 버튼 클릭 시도...")
            # [1순위: 논리적 UI 탐색] '선택 완료하기' 버튼 클릭
            done_select_btn = find_ui("선택 완료하기", timeout=2)
            if done_select_btn.exists:
                safe_el_click(done_select_btn)
                print("[Python] '선택 완료하기' 버튼(논리적 UI) 클릭 완료")
            else:
                # [2순위: 물리 좌표 폴백] 하단 90% 위치 클릭
                safe_click(int(w * 0.5), int(h * 0.90))
                print("[Python] '선택 완료하기' 버튼(물리 좌표 폴백) 클릭 완료")
        
        # 9. AI 분석 대기 및 'AI 상품 등록' 폼 진입 필수 관문 검증
        # 왜 폼 진입 실패 시 절대 계속 진행하면 안 되는가:
        # 과거에는 폼에 못 들어가고 홈/로그인/에러 화면에 머물러 있어도 경고만 찍고 지나간 뒤,
        # 마지막에 'AI 상품 등록' 타이틀이 화면에 없다는 이유로 '업로드 성공'으로 역전 오판했기 때문입니다.
        max_wait_sec = 50
        print(f"[Python] AI 상품 분석 대기 시작 (최대 {max_wait_sec}초, 폼 로딩 감지 시 즉시 진행)...")
        time.sleep(6.0)
        form_ready = False
        for elapsed in range(6, max_wait_sec):
            try:
                if (d(description="AI 상품 등록").exists or
                    d(description="상품명").exists or
                    d(description="사이즈").exists or
                    d(descriptionContains="상품 컨디션").exists or
                    d(description="자세한 설명").exists):
                    form_ready = True
                    print(f"[Python] AI 분석 완료 및 등록 폼 감지됨! (소요 시간: 약 {elapsed}초)")
                    time.sleep(1.5) # 렌더링 안정화 대기
                    break
                # 분석 대기 중 명시적 실패 안내가 뜨면 불필요한 대기 없이 즉시 실패 반환
                for fail_kw in ["불러올 수 없", "유효하지 않", "삭제된 상품", "분석에 실패", "지원하지 않"]:
                    if find_ui(fail_kw).exists:
                        prefix = "CHARAN_LINK_FETCH_FAILED: " if bunjang_pid and fail_kw != "분석에 실패" else ""
                        raise Exception(f"{prefix}차란 상품 불러오기/AI 분석 실패 ('{fail_kw}' 감지)")
            except Exception as wait_err:
                if "AI 분석 실패" in str(wait_err) or "CHARAN_LINK_FETCH_FAILED:" in str(wait_err):
                    raise
                print(f"[Python] [WARN] 폼 대기 폴링 중 예외 발생, u2 재연결: {wait_err}")
                reconnect_u2(d, ld_port)
            if elapsed in (20, 35):
                # 장시간 폼이 감지되지 않을 경우 접근성 바인더가 굳었을 가능성에 대비해 재연결 수행
                reconnect_u2(d, ld_port)
            time.sleep(1.0)
            
        if not form_ready:
            print(f"[Python] 최대 대기시간({max_wait_sec}초) 경과 — u2 재연결 후 등록 폼 진입 여부를 최종 검증합니다.")
            reconnect_u2(d, ld_port)
        time.sleep(1.0)
        
        w, h = d.info['displayWidth'], d.info['displayHeight']
        
        # [핵심] 앱 생존 검증 헬퍼 함수: 차란 앱이 여전히 전면에 있는지 확인
        def is_charan_alive():
            """차란 앱이 현재 전면(foreground)에 있는지 확인"""
            try:
                current_pkg = d.info.get('currentPackageName', '')
                return current_pkg == 'com.userapp.charan'
            except Exception:
                return False

        def is_on_charan_register_form():
            """현재 화면이 실제 'AI 상품 등록' 작성 폼인지 엄격히 판별합니다."""
            if find_ui("AI 상품 등록").exists:
                return True
            form_markers = sum(
                1 for kw in ["상품명", "상품 컨디션", "자세한 설명", "작성완료"]
                if find_ui(kw).exists
            )
            return form_markers >= 2

        def scroll_to_form_top(repeat=3):
            """
            AI 상품 등록 폼을 맨 위로 스크롤하여 초기화합니다.
            (최우측 가장자리 97.5% 지점을 사용하여 텍스트 입력창 및 좌측 뒤로가기 제스처 간섭을 방지합니다.)
            """
            edge_x = int(w * EDGE_SCROLL_X_RATIO)
            for _ in range(repeat):
                safe_swipe(edge_x, int(h * 0.35), edge_x, int(h * 0.8), 0.22)
                time.sleep(0.3)
        
        # AI 분석 후 앱 생존 및 실제 등록 폼 진입 필수 검증 (미진입 시 즉시 중단하여 가짜 성공 원천 차단)
        if not is_charan_alive():
            raise Exception("AI 분석 대기 후 차란 앱이 종료되었습니다. (앱 크래시 또는 뒤로가기 오작동)")
        
        if not find_ui("AI 상품 등록", timeout=3).exists and not is_on_charan_register_form():
            login_marker = detect_charan_login_required()
            if login_marker:
                raise Exception(f"차란 비로그인 상태로 등록 폼 진입 불가 ('{login_marker}' 감지)")
            link_prefix = "CHARAN_LINK_FETCH_FAILED: " if bunjang_pid else ""
            raise Exception(
                f"{link_prefix}차란 'AI 상품 등록' 폼 진입 실패 — 이미지 분석 지연 또는 링크 불러오기 오류로 등록 화면이 열리지 않았습니다 (현재 화면: {summarize_visible_screen()})"
            )
        
        # 화면이 비정상적으로 내려가 있을 수 있으므로 맨 위로 강제 초기화
        print("[Python] 등록 폼 진입 확인 완료! 화면을 맨 위로 스크롤하여 초기화합니다.")
        scroll_to_form_top(3)

        # 9.2 상품명 입력 및 (No-상품코드) 보존 검증 (사진 직접 등록 모드 + 번개장터 연동 모드 공통 보호)
        # 왜 번개장터 연동 모드에서도 상품명을 점검하는가:
        # 번개장터(40자 제한)에서 긴 상품명 뒤의 (No-코드)가 잘린 채 연동되면,
        # 차란 업로드 직후 '직접 판매 관리' 실물 검색 검증과 향후 삭제/가격수정/끌어올리기가 모두 실패하기 때문입니다.
        raw_title = str(data.get('title', '')).strip()
        if prod_code:
            suffix = f" (No-{prod_code})"
            code_token_lower = f"no-{prod_code}".lower()
            base_title = re.sub(r"\s*\(No-[^)]+\)\s*$", "", raw_title, flags=re.IGNORECASE).strip()

            title_et = None
            for _ in range(3):
                title_lbl = d(className="android.view.View", description="상품명")
                if not title_lbl.exists:
                    title_lbl = d(className="android.view.View", descriptionStartsWith="상품명")
                if title_lbl.exists:
                    tb = title_lbl.info['bounds']
                    if tb['bottom'] > int(h * 0.78):
                        scroll_label_into_safe_view(title_lbl, safe_bottom_ratio=0.72)
                        title_lbl = d(className="android.view.View", description="상품명")
                        if not title_lbl.exists:
                            title_lbl = d(className="android.view.View", descriptionStartsWith="상품명")
                        if title_lbl.exists:
                            tb = title_lbl.info['bounds']
                    title_et = find_clickable_edittext_below(tb, max_dist=180)
                    if title_et and title_et.exists:
                        break
                scroll_to_form_top(1)
                time.sleep(0.5)

            if title_et and title_et.exists:
                existing_et_text = ""
                try:
                    existing_et_text = str(title_et.info.get('text') or '').strip()
                except Exception:
                    existing_et_text = ""

                # 번개장터 연동 모드에서 이미 가져온 제목에 (No-상품코드)가 온전히 들어있다면 재입력 생략
                need_title_write = (not bunjang_pid) or (code_token_lower not in existing_et_text.lower())
                if need_title_write:
                    if not base_title:
                        if existing_et_text and not existing_et_text.startswith("브랜드,"):
                            base_title = re.sub(r"\s*\(No-[^)]*\).*$", "", existing_et_text, flags=re.IGNORECASE).strip()
                    if not base_title:
                        base_title = f"빈티지 의류"
                    # 차란 상품명 최대 50자 제한 준수: 뒤쪽의 (No-코드)가 절대 잘리지 않도록 앞 제목 길이를 조절
                    max_base_len = max(1, 50 - len(suffix))
                    if len(base_title) > max_base_len:
                        base_title = base_title[:max_base_len].rstrip()
                    final_title = f"{base_title}{suffix}".strip()

                    safe_el_click(title_et)
                    time.sleep(0.5)
                    try:
                        title_et.set_text(final_title)
                        print(f"[Python] 상품명 입력/보정 완료 (set_text): {final_title}")
                    except Exception as te:
                        print(f"[Python] 상품명 set_text 예외 발생, clear 후 재시도: {te}")
                        title_et.clear_text()
                        time.sleep(0.3)
                        title_et.set_text(final_title)
                    time.sleep(0.8)
                    d.press("back")
                    time.sleep(0.8)
                else:
                    print(f"[Python] 번개장터 연동 상품명에 이미 코드({prod_code})가 포함되어 있어 유지합니다: {existing_et_text}")
            elif not bunjang_pid:
                raise Exception("차란 등록 폼에서 '상품명' 입력창(EditText)을 찾을 수 없어 업로드를 중단합니다.")
            else:
                print("[Python] [WARN] 번개장터 연동 모드에서 상품명 입력창 확인 생략 (기존 번개장터 제목 사용)")
            
        # 9.5 사이즈 선택
        size = str(data.get('size', '')).strip()
        if size:
            print(f"[Python] 사이즈 탐색 시작: {size}")
            size_candidates = list(dict.fromkeys([size, size.upper(), size.lower()]))
            
            size_clicked = False
            popup_opened = False
            
            for attempt in range(6):
                # 먼저 '사이즈' 라벨이 화면 하단에 걸쳐 있다면 안전 영역으로 끌어올려 하위 버튼들을 마운트시킴
                size_label = d(className="android.view.View", description="사이즈")
                if not size_label.exists:
                    size_label = find_ui("사이즈", exact=True)
                if size_label.exists:
                    scroll_label_into_safe_view(size_label, safe_bottom_ratio=0.62)
                    size_label = d(className="android.view.View", description="사이즈")
                    if not size_label.exists:
                        size_label = find_ui("사이즈", exact=True)

                # 1. [1순위 A: 메인 화면 사이즈 칩 버튼 직접 클릭]
                # 주의: descriptionContains를 사용하면 'S'가 'XS'/'US 0'에 매칭되거나 'L'이 'XL'에 오매칭되므로
                # 대소문자 정규화된 완전 일치(exact match)로 Button을 탐색합니다.
                size_btn = None
                for cand in size_candidates:
                    btn_cand = d(className="android.widget.Button", description=cand)
                    if btn_cand.exists:
                        size_btn = btn_cand
                        break
                    
                if size_btn and size_btn.exists:
                    bounds = size_btn.info['bounds']
                    if bounds['bottom'] < h * 0.80:  # 작성완료 고정 버튼 위쪽 안전 영역인지 확인
                        safe_el_click(size_btn)
                        print(f"[Python] 메인 화면에서 사이즈 '{size}' 버튼을 찾아 직접 클릭했습니다.")
                        size_clicked = True
                        break
                
                # 2. [1순위 B: '사이즈' 영역 우측의 '>' 화살표(ImageView)를 찾아 팝업 열기]
                if size_label.exists:
                    sb = size_label.info['bounds']
                    if sb['bottom'] < h * 0.75:
                        # 주의: '>' 아이콘은 '사이즈' 라벨([40,632][112,676]) 바로 아래의 가로 스크롤 행 우측([632,698][680,746])에 위치함.
                        # uiautomator2의 .down()은 X좌표 범위가 겹치지 않아 찾지 못하므로, Y/X 좌표 조건으로 클릭 가능한 ImageView를 정밀 탐색함.
                        arrow_clicked = False
                        try:
                            imgs = d(className="android.widget.ImageView", clickable=True)
                            if imgs.exists:
                                for i in range(len(imgs)):
                                    iv = imgs[i]
                                    ib = iv.info['bounds']
                                    if ib['left'] > w * 0.75 and (sb['bottom'] - 15) <= ib['top'] <= (sb['bottom'] + 160):
                                        safe_el_click(iv)
                                        arrow_clicked = True
                                        print(f"[Python] 사이즈 '>' 버튼(논리적 ImageView) 클릭 완료: {ib}")
                                        break
                        except Exception:
                            arrow_clicked = False

                        # [2순위: 물리 좌표 폴백] 라벨 하단 + 46px (가로 칩 행의 중앙 높이) 우측 90% 클릭
                        if not arrow_clicked:
                            fallback_y = min(sb['bottom'] + 46, int(h * 0.82))
                            safe_click(int(w * 0.9), fallback_y)
                            print(f"[Python] 사이즈 '>' 버튼(물리 좌표 폴백 Y={fallback_y}) 클릭 시도")
                            
                        time.sleep(1.5)
                        
                        # 팝업('상품 추천 사이즈') 오픈 여부 검증
                        if find_ui("상품 추천 사이즈").exists or d(description="스크림").exists:
                            popup_opened = True
                            print("[Python] '상품 추천 사이즈' 팝업 오픈 확인 완료!")
                        else:
                            # 혹시 라벨과 같은 줄에 '>'가 있는 구버전 레이아웃일 경우를 대비한 2차 폴백
                            click_y = (sb['top'] + sb['bottom']) // 2
                            safe_click(int(w * 0.9), click_y)
                            time.sleep(1.5)
                            if find_ui("상품 추천 사이즈").exists or d(description="스크림").exists:
                                popup_opened = True
                                print("[Python] '상품 추천 사이즈' 팝업 오픈 확인 완료 (2차 폴백)!")
                            else:
                                print("[Python] 사이즈 팝업이 열리지 않았습니다. 메인 화면 유지됨.")
                        break
                
                print(f"[Python] 사이즈 메뉴를 찾는 중... (스크롤 시도 {attempt+1}/6)")
                edge_x = int(w * EDGE_SCROLL_X_RATIO)
                safe_swipe(edge_x, int(h*0.6), edge_x, int(h*0.3), 1.0)
                time.sleep(1.0)
                
            if popup_opened and not size_clicked:
                # 팝업 내부에서 먼저 목표 사이즈 버튼이 존재하는지 확인하면서 아래로 스크롤
                print("[Python] 사이즈 팝업 내부 탐색 및 하단 스크롤 진행...")
                for _ in range(4):
                    popup_size_btn = None
                    for cand in size_candidates:
                        btn_cand = d(className="android.widget.Button", description=cand)
                        if btn_cand.exists:
                            popup_size_btn = btn_cand
                            break
                    if popup_size_btn and popup_size_btn.exists:
                        safe_el_click(popup_size_btn)
                        size_clicked = True
                        print(f"[Python] 사이즈 팝업 내부에서 '{size}' 버튼을 찾아 클릭했습니다.")
                        time.sleep(1.0)
                        break
                    edge_x = int(w * EDGE_SCROLL_X_RATIO)
                    safe_swipe(edge_x, int(h*0.8), edge_x, int(h*0.25), 0.35)
                    time.sleep(0.6)
                
                if not size_clicked:
                    # 팝업 하단에서도 한번 더 목표 사이즈 확인
                    popup_size_btn = None
                    for cand in size_candidates:
                        btn_cand = d(className="android.widget.Button", description=cand)
                        if btn_cand.exists:
                            popup_size_btn = btn_cand
                            break
                    if popup_size_btn and popup_size_btn.exists:
                        safe_el_click(popup_size_btn)
                        size_clicked = True
                        print(f"[Python] 사이즈 팝업 하단에서 '{size}' 버튼을 찾아 클릭했습니다.")
                        time.sleep(1.0)
                    else:
                        # [1순위: 논리적 UI 탐색] "'자세한 설명'에 작성" 항목을 찾아 좌측 체크박스 영역 클릭
                        # 주의: View(content-desc="'자세한 설명'에 작성")의 정중앙을 클릭하면 체크박스가 토글되지 않으므로,
                        # 해당 요소 bounds의 좌측 체크박스 위치(left + 30)를 정밀 타격하면 선택과 동시에 팝업이 자동으로 닫힙니다.
                        detail_opt = find_ui("'자세한 설명'에 작성")
                        if not detail_opt.exists:
                            detail_opt = find_ui("자세한 설명에 작성")
                        if not detail_opt.exists:
                            detail_opt = find_ui("자세한 설명")
                        opt_clicked = False
                        if detail_opt.exists:
                            try:
                                ob = detail_opt.info['bounds']
                                checkbox_x = ob['left'] + 30
                                checkbox_y = (ob['top'] + ob['bottom']) // 2
                                print(f"[Python] 팝업 내 \"'자세한 설명'에 작성\" 논리적 체크박스 클릭 (X:{checkbox_x}, Y:{checkbox_y})")
                                safe_click(checkbox_x, checkbox_y)
                                opt_clicked = True
                                size_clicked = True
                                time.sleep(1.0)
                            except Exception:
                                opt_clicked = False
                                
                        # [2순위: 물리 좌표 폴백]
                        if not opt_clicked:
                            target_x = int(w * 0.1)
                            target_y = int(h * 0.92)
                            print(f"[Python] 팝업 내부 체크박스 물리적 좌표 폴백 클릭 (X:{target_x}, Y:{target_y})")
                            safe_click(target_x, target_y)
                            time.sleep(0.5)
                            safe_click(int(w * 0.3), target_y)
                            size_clicked = True
                            time.sleep(1.0)
                
                # 팝업이 아직 닫히지 않고 남아있다면 배경(스크림) 또는 상단 여백을 눌러 닫기
                if find_ui("상품 추천 사이즈").exists or d(description="스크림").exists:
                    print("[Python] 팝업창 닫기(스크림/여백 클릭)를 수행합니다.")
                    if d(description="스크림").exists:
                        safe_el_click(d(description="스크림"))
                    else:
                        safe_click(int(w * 0.5), int(h * 0.05))
                    time.sleep(1.0)
            elif not size_clicked and not popup_opened:
                print(f"[Python] [WARN] 사이즈 메뉴를 찾을 수 없어 '{size}' 선택을 건너뜁니다. 화면을 다시 맨 위로 복구합니다.")
                scroll_to_form_top(3)
                    
        # 10. 상품 컨디션 매칭 및 선택
        # [핵심] 차란 앱은 Flutter 기반이라 text 속성이 비어있고 모든 텍스트가 content-desc에 들어감.
        # 실제 XML 계층 구조 (720x1280 기준 초기 화면):
        # - View(content-desc="상품 컨디션", bounds=[40,636][167,680])
        # - View(content-desc="상품의 컨디션을 선택해 주세요.", bounds=[40,684][332,724])
        # - Button(content-desc="새상품(택포함)", clickable=True, bounds=[40,740][251,800]) -> 중심 (145, 770)
        # - Button(content-desc="아주 좋은", clickable=True, bounds=[263,740][414,800]) -> 중심 (338, 770)
        # - Button(content-desc="약간의 사용감", clickable=True, bounds=[426,740][626,800]) -> 중심 (526, 770)
        # - Button(content-desc="사용감이 있는", clickable=True, bounds=[40,812][239,872]) -> 중심 (139, 842)
        raw_cond = data.get('condition', '').strip()
        cond_nospace = raw_cond.replace(' ', '')
        
        target_cond = None
        if '미사용' in cond_nospace or '새상품' in cond_nospace:
            target_cond = "새상품(택포함)"
        elif '사용감없음' in cond_nospace:
            target_cond = "아주 좋은"
        elif '사용감적음' in cond_nospace:
            target_cond = "약간의 사용감"
        elif '사용감많음' in cond_nospace or '고장' in cond_nospace or '파손' in cond_nospace:
            target_cond = "사용감이 있는"
        else:
            # 매칭 실패 시 기본값 지정 (필수 항목이므로 누락 시 에러 발생)
            print(f"[Python] [WARN] '{raw_cond}' 상태를 매핑할 수 없어 기본값(약간의 사용감)을 선택합니다.")
            target_cond = "약간의 사용감"
            
        w, h = d.info['displayWidth'], d.info['displayHeight']

        def select_charan_condition(cond_name, max_attempts=6):
            """
            상품 컨디션 버튼을 탐색하여 클릭하고, 실제로 주황색 경고 문구("상품의 컨디션을 선택해 주세요.")가
            사라졌는지 검증합니다. 클릭이 씹힌 경우 ADB 커널 레벨 input tap으로 재타격합니다.
            """
            # 먼저 현재 화면에 '상품 컨디션' 라벨이나 대상 버튼이 보이지 않는다면,
            # 이전 단계(사이즈 탐색 등)에서 스크롤이 아래로 내려갔을 수 있으므로 맨 위로 복구합니다.
            initial_label = d(className="android.view.View", description="상품 컨디션")
            initial_btn = d(className="android.widget.Button", description=cond_name)
            if not initial_label.exists and not initial_btn.exists and not find_ui("상품 컨디션").exists:
                print("[Python] 현재 뷰포트에 '상품 컨디션' 영역이 없어 폼 상단으로 먼저 스크롤합니다.")
                scroll_to_form_top(3)

            for attempt in range(max_attempts):
                cond_label = d(className="android.view.View", description="상품 컨디션")
                if not cond_label.exists:
                    cond_label = find_ui("상품 컨디션")
                if not cond_label.exists:
                    cond_label = find_ui("컨디션을 선택")
                if cond_label.exists:
                    scroll_label_into_safe_view(cond_label, safe_bottom_ratio=0.60)

                # 1. [1순위: 논리적 Button 위젯 완전 일치 -> 부분 일치 탐색 및 클릭]
                target_btn = d(className="android.widget.Button", description=cond_name)
                if not target_btn.exists:
                    target_btn = d(className="android.widget.Button", descriptionContains=cond_name)
                if not target_btn.exists:
                    target_btn = find_ui(cond_name, exact=True)
                if not target_btn.exists:
                    target_btn = find_ui(cond_name)
                    
                if target_btn.exists:
                    try:
                        bounds = target_btn.info['bounds']
                        if bounds['bottom'] < h * 0.86:
                            cx = (bounds['left'] + bounds['right']) // 2
                            cy = (bounds['top'] + bounds['bottom']) // 2
                            safe_el_click(target_btn, fallback_xy=(cx, cy))
                            time.sleep(0.6)
                            print(f"[Python] 화면에서 컨디션 '{cond_name}' 버튼(논리적 UI, 중심=({cx},{cy}))을 찾아 클릭했습니다.")
                            
                            # 클릭 후에도 주황색 미선택 경고 문구("상품의 컨디션을 선택해 주세요.")가 남아있다면
                            # Flutter 터치 이벤트가 무시된 것이므로 adb shell input tap으로 정밀 재타격
                            if find_ui("컨디션을 선택해").exists:
                                print(f"[Python] [WARN] 컨디션 경고 문구가 아직 남아있어 ADB input tap({cx}, {cy})으로 재타격합니다.")
                                safe_shell(d, ld_port, f"input tap {cx} {cy}", timeout=8.0, retries=1, ignore_error=True)
                                time.sleep(0.6)
                            return True
                    except Exception as btn_err:
                        print(f"[Python] [WARN] 논리적 컨디션 버튼 클릭 중 예외: {btn_err}")

                # 2. [2순위: "상품 컨디션" 라벨 또는 경고 문구 기준 물리 좌표 폴백 클릭]
                cond_label = d(className="android.view.View", description="상품 컨디션")
                if not cond_label.exists:
                    cond_label = find_ui("상품 컨디션")
                if not cond_label.exists:
                    cond_label = find_ui("컨디션을 선택")
                
                if cond_label.exists:
                    try:
                        bounds = cond_label.info['bounds']
                        if bounds['bottom'] < h * 0.78:  # 하위 버튼들이 화면 안에 들어왔는지 확인
                            label_bottom = bounds['bottom']
                            # 안내 문구("상품의 컨디션을 선택해 주세요.") 유무에 따라 첫 행/두 번째 행 버튼 중앙 Y좌표 계산
                            # (720x1280 기준: label_bottom=680, 경고문구 포함 시 1행 중심 Y=770(+90), 2행 중심 Y=842(+162))
                            sub_guide = find_ui("컨디션을 선택해")
                            if sub_guide.exists:
                                btn_y = label_bottom + int(90 * h / 1280.0)
                                btn_y2 = label_bottom + int(162 * h / 1280.0)
                            else:
                                btn_y = label_bottom + int(46 * h / 1280.0)
                                btn_y2 = label_bottom + int(118 * h / 1280.0)
                            
                            if cond_name == "새상품(택포함)":
                                click_x, click_y = int(w * 145 / 720.0), btn_y
                            elif cond_name == "아주 좋은":
                                click_x, click_y = int(w * 338 / 720.0), btn_y
                            elif cond_name == "약간의 사용감":
                                click_x, click_y = int(w * 526 / 720.0), btn_y
                            else:  # "사용감이 있는"
                                click_x, click_y = int(w * 139 / 720.0), btn_y2
                            
                            safe_click(click_x, click_y)
                            time.sleep(0.6)
                            if find_ui("컨디션을 선택해").exists:
                                safe_shell(d, ld_port, f"input tap {click_x} {click_y}", timeout=8.0, retries=1, ignore_error=True)
                                time.sleep(0.6)
                            print(f"[Python] 물리 좌표 폴백({click_x}, {click_y})으로 '{cond_name}' 클릭 완료")
                            return True
                    except Exception as fb_err:
                        print(f"[Python] [WARN] 컨디션 물리 좌표 폴백 중 예외: {fb_err}")
                
                print(f"[Python] 컨디션 메뉴를 찾는 중... (스크롤 시도 {attempt+1}/{max_attempts})")
                if attempt == 2:
                    # 3회 하단 스크롤 후에도 못 찾았다면 화면이 너무 내려간 상태일 수 있으므로 상단으로 복구
                    scroll_to_form_top(3)
                else:
                    edge_x = int(w * EDGE_SCROLL_X_RATIO)
                    safe_swipe(edge_x, int(h*0.6), edge_x, int(h*0.3), 0.6)
                    time.sleep(0.8)
            return False
            
        if target_cond:
            print(f"[Python] 상품 컨디션 선택: {raw_cond} -> {target_cond}")
            found_cond = select_charan_condition(target_cond, max_attempts=6)
            if found_cond:
                print(f"[Python] '{target_cond}' 클릭 성공.")
                time.sleep(0.8)
            else:
                print(f"[Python] [WARN] 컨디션 '{target_cond}' 버튼을 찾을 수 없습니다.")
        else:
            print(f"[Python] 매칭되는 컨디션이 없거나 '고장/파손'이므로 선택을 건너뜁니다. (원본: {raw_cond})")
            

        # 10.1 상품 설명 입력
        desc = str(data.get('description', '')).strip()
        if desc and not bunjang_pid:
            print("[Python] 상품 설명 입력 시도...")
            desc_et = None
            for _ in range(6):
                desc_label = find_desc_section_label()
                if desc_label.exists:
                    # 라벨이 화면 하단에 있으면 아래쪽 EditText가 클리핑되므로 먼저 안전 영역으로 스크롤
                    scroll_label_into_safe_view(desc_label, safe_bottom_ratio=0.58)
                    desc_label = find_desc_section_label()
                    if desc_label.exists:
                        # [1순위: 라벨 아래의 클릭 가능한 EditText 정밀 탐색]
                        desc_et = find_clickable_edittext_below(desc_label.info['bounds'], max_dist=380)
                        # [2순위: uiautomator2 .down() 폴백]
                        if not desc_et or not desc_et.exists:
                            desc_et = desc_label.down(className="android.widget.EditText")
                        if desc_et and desc_et.exists:
                            break
                
                edge_x = int(w * EDGE_SCROLL_X_RATIO)
                safe_swipe(edge_x, int(h*0.6), edge_x, int(h*0.3), 1.0)
                time.sleep(1.0)
                
            if desc_et and desc_et.exists:
                safe_el_click(desc_et)
                time.sleep(0.5)
                try:
                    desc_et.set_text(desc)
                    print("[Python] 상품 설명 입력 완료 (set_text)")
                except Exception:
                    safe_input_text(d, ld_port, desc, clear_first=True)
                    print("[Python] 상품 설명 입력 완료 (safe_input_text 한글 안전 폴백)")
                time.sleep(1.0)
                d.press("back") # 키보드 닫기
                time.sleep(1.0)
            else:
                print("[Python] [WARN] 상품 설명 입력창을 찾지 못했습니다.")

        # 10.5 가격 입력 
        price = str(data.get('price', '')).strip()
        if price and not bunjang_pid:
            print(f"[Python] 가격 입력 시도: {price}원")
            # '가격' 섹션 라벨(View), 'AI 추천가', 또는 '₩' 기호가 안전 뷰포트에 보일 때까지 스크롤 (최대 6회)
            for _ in range(6):
                price_lbl_check = find_price_section_label()
                if price_lbl_check.exists:
                    scroll_label_into_safe_view(price_lbl_check, safe_bottom_ratio=0.62)
                if (find_ui("AI 추천가").exists or
                    find_price_section_label().exists or
                    find_ui("₩", exact=True).exists):
                    # 라벨만 간신히 하단에 걸친 경우 한번 더 올려서 아래쪽 EditText가 마운트되게 보장
                    price_lbl_after = find_price_section_label()
                    if price_lbl_after.exists:
                        scroll_label_into_safe_view(price_lbl_after, safe_bottom_ratio=0.62)
                    break
                edge_x = int(w * EDGE_SCROLL_X_RATIO)
                safe_swipe(edge_x, int(h*0.6), edge_x, int(h*0.3), 1.0)
                time.sleep(1.0)
                
            target_et = None
            
            # [1순위: '가격' 섹션 라벨(View) 바로 아래에 위치한 실제 입력 가능 EditText(clickable=True) 탐색]
            # 주의: d(descriptionContains="₩")는 입력창이 아니라 단순 텍스트 View([64,562][89,606])이며,
            # 외부 EditText(clickable=False) 안에 내부 EditText(clickable=True)가 중첩되어 있으므로
            # clickable=True인 내부 EditText를 우선 타겟팅해야 set_text가 정확히 동작합니다.
            price_label = find_price_section_label()
            if price_label.exists:
                target_et = find_clickable_edittext_below(price_label.info['bounds'], max_dist=260)

            # [2순위: '₩' 기호와 Y좌표가 겹치는 클릭 가능한 EditText 탐색]
            if not target_et or not target_et.exists:
                won_el = find_ui("₩", exact=True)
                if not won_el.exists:
                    won_el = find_ui("₩")
                if won_el.exists:
                    wb = won_el.info['bounds']
                    ets = d(className="android.widget.EditText", clickable=True)
                    if ets.exists:
                        for i in range(len(ets)):
                            et = ets[i]
                            eb = et.info['bounds']
                            if eb['top'] <= wb['bottom'] and eb['bottom'] >= wb['top']:
                                target_et = et
                                break

            # [3순위: 'AI 추천가' 위쪽의 EditText 탐색]
            if not target_et or not target_et.exists:
                ai_btn = find_ui("AI 추천가")
                if ai_btn.exists:
                    target_et = ai_btn.up(className="android.widget.EditText", clickable=True)
                    if not target_et or not target_et.exists:
                        target_et = ai_btn.up(className="android.widget.EditText")
                    
            # [4순위: 화면에 보이는 가장 마지막 단문(높이 180px 미만) 클릭 가능 EditText 폴백]
            # (높이 300px 이상의 멀티라인 '자세한 설명' 입력창을 가격창으로 오인해 덮어쓰는 사고 방지)
            if not target_et or not target_et.exists:
                edit_texts = d(className="android.widget.EditText", clickable=True)
                if not edit_texts.exists:
                    edit_texts = d(className="android.widget.EditText")
                if edit_texts.exists and len(edit_texts) > 0:
                    for idx in range(len(edit_texts) - 1, -1, -1):
                        cand_et = edit_texts[idx]
                        try:
                            eb = cand_et.info['bounds']
                            if (eb['bottom'] - eb['top']) < 180:
                                target_et = cand_et
                                break
                        except Exception:
                            continue
                    if not target_et:
                        target_et = edit_texts[len(edit_texts) - 1]
                        
            if target_et and target_et.exists:
                safe_el_click(target_et)
                time.sleep(0.5)
                try:
                    # set_text 가 기존 추천가 텍스트를 가장 깔끔하게 지우고 새로 입력함
                    target_et.set_text(price)
                    print(f"[Python] 차란 AI 추천 가격을 {price}원으로 변경 완료 (set_text)")
                except Exception:
                    target_et.clear_text()
                    time.sleep(0.5)
                    safe_shell(d, ld_port, f"input text {price}", timeout=10.0, retries=1)
                    print(f"[Python] 차란 AI 추천 가격을 {price}원으로 변경 완료 (adb shell)")
                    
                time.sleep(1.0)
                d.press("back") # 키보드 닫기
                time.sleep(1.0)
            else:
                # 왜 경고 후 무시하지 않고 즉시 중단하는가:
                # 사진 직접 등록 모드에서는 차란 AI 추천가가 임의로 세팅되어 있으므로,
                # 판매 희망가 입력창을 못 찾은 채 작성완료를 누르면 원치 않는 헐값/고가에 등록될 위험이 있기 때문입니다.
                raise Exception("차란 등록 폼에서 '가격' 입력 필드를 찾지 못해 오가격 등록 방지를 위해 업로드를 중단합니다.")
            
        # 11. 작성 완료 클릭 및 사후 실물 등록 검증
        # [핵심] 작성완료 전 앱 생존 및 폼 잔류 여부 검증
        if not is_charan_alive():
            raise Exception("작성완료 직전 차란 앱이 종료된 상태입니다. (스크롤 중 뒤로가기 제스처 또는 앱 크래시)")

        login_issue_before_submit = detect_charan_login_required()
        if login_issue_before_submit:
            raise Exception(f"작성완료 직전 차란 로그인 해제 감지: {login_issue_before_submit}")

        # 작성완료 클릭 전 만약 화면에 '상품의 컨디션을 선택해 주세요.' 경고가 보인다면 즉시 재선택 수행
        if target_cond and find_ui("컨디션을 선택해").exists:
            print(f"[Python] [WARN] 작성완료 직전 컨디션 미선택 경고 감지됨 — '{target_cond}' 재선택 시도...")
            select_charan_condition(target_cond, max_attempts=3)
            time.sleep(0.8)
        
        def click_submit_button():
            submit_btn = find_ui("작성완료")
            if submit_btn.exists:
                safe_el_click(submit_btn, fallback_xy=(int(w * 0.5), int(h * 0.95)))
                print("[Python] '작성완료' 버튼(논리적 UI) 클릭 완료")
                return True
            if is_on_charan_register_form():
                print("[Python] 등록 폼 확인 상태에서 '작성완료' 하단 물리 좌표 폴백 클릭 실행")
                safe_click(int(w * 0.5), int(h * 0.95))
                return True
            return False

        # 작성완료 버튼은 화면 하단에 고정되어 있으므로 스크롤 없이 바로 클릭합니다.
        print("[Python] '작성완료' 고정 버튼 클릭 시도...")
        if not click_submit_button():
            raise Exception(
                f"작성완료 버튼을 찾을 수 없으며 현재 화면이 차란 등록 폼이 아닙니다. (화면 요소: {summarize_visible_screen()})"
            )
        time.sleep(4.0)
        
        # [핵심] 작성완료 후 1차 검증 및 자가 복구(Self-Healing): 'AI 상품 등록' 페이지가 사라졌는지 확인
        if find_ui("AI 상품 등록").exists:
            if target_cond and find_ui("컨디션을 선택해").exists:
                print(f"[Python] [WARN] 작성완료 후 '상품 컨디션 미선택' 감지됨 — '{target_cond}' 자가 복구 클릭 후 작성완료를 재시도합니다.")
                select_charan_condition(target_cond, max_attempts=4)
                time.sleep(0.8)
                click_submit_button()
                time.sleep(4.0)

        if find_ui("AI 상품 등록").exists:
            error_msgs = []
            for err_kw, label in [
                ("컨디션을 선택해", "상품 컨디션 미선택"),
                ("사이즈를 선택해", "사이즈 미선택"),
                ("카테고리를 선택해", "카테고리 미선택"),
                ("가격을 입력해", "가격 미입력"),
                ("상품명을 입력해", "상품명 미입력"),
                ("입력해 주세요", "필수 입력 항목 누락"),
                ("선택해 주세요", "필수 선택 항목 누락"),
            ]:
                if find_ui(err_kw).exists and label not in error_msgs:
                    error_msgs.append(label)
            
            if error_msgs:
                raise Exception(f"차란 작성완료 실패: {', '.join(error_msgs)}")
            else:
                print("[Python] [WARN] 아직 'AI 상품 등록' 페이지에 있습니다. 작성완료 재클릭 시도...")
                click_submit_button()
                time.sleep(4.5)
                
                if find_ui("AI 상품 등록").exists:
                    raise Exception(
                        f"차란 작성완료 실패: 버튼을 눌렀지만 등록 폼에서 넘어가지 않았습니다. (화면 요소: {summarize_visible_screen()})"
                    )
        
        # 앱이 살아있는지 확인
        if not is_charan_alive():
            raise Exception("작성완료 직후 차란 앱이 종료되었습니다. (앱 크래시)")

        def inspect_non_edit_code_match(target_code):
            """
            왜 EditText 노드를 제외하고 검사하는가:
            등록 폼의 제목 입력창이나 '직접 판매 관리'의 검색 입력창(EditText)에 들어있는 'NO-상품코드' 문자열이
            실제 등록된 상품 카드로 오인되는 거짓 양성(False Positive)을 원천 차단하기 위함입니다.
            """
            import xml.etree.ElementTree as ET
            xml_raw = d.dump_hierarchy(compressed=False)
            root = ET.fromstring(xml_raw)
            matched_code = False
            extracted_numeric_id = ""
            all_non_edit_texts = []

            for elem in root.iter():
                cls_name = elem.attrib.get("class") or ""
                if "EditText" in cls_name:
                    continue
                for attr_val in (elem.attrib.get("text") or "", elem.attrib.get("content-desc") or ""):
                    cleaned = attr_val.strip()
                    if not cleaned:
                        continue
                    all_non_edit_texts.append(cleaned)
                    low = cleaned.lower()
                    # 왜 matches_exact_prod_code_text를 사용하는가:
                    # 'No-12' 검증 시 기존에 등록되어 있던 '(No-120)' 카드에 매칭되어 거짓 성공으로 판정되는 것을 차단하기 위함입니다.
                    if matches_exact_prod_code_text(cleaned, target_code):
                        matched_code = True
                    if not extracted_numeric_id:
                        id_match = re.search(r"상품\s*id\s*[:：]?\s*(\d{4,})", low)
                        if id_match:
                            extracted_numeric_id = id_match.group(1)

            joined_lower = "\n".join(all_non_edit_texts).lower()
            return matched_code, extracted_numeric_id, joined_lower

        def verify_charan_post_registered(target_code):
            """
            왜 'AI 상품 등록' 텍스트 소멸만으로 성공 판정하지 않는가:
            앱이 홈 로비로 튕기거나 에러 후 화면이 전환되어도 'AI 상품 등록' 텍스트는 사라지기 때문입니다.
            1단계(즉시 전환된 상세/관리 화면) 또는 2단계('직접 판매 관리' 상품코드 실물 검색)에서
            EditText가 아닌 실제 렌더링된 상품 요소에 'No-{상품코드}'가 존재함을 확인해야만 성공을 반환합니다.
            """
            print(f"[Python] [검증] 차란 실물 등록 여부 검증 시작 (대상 코드: No-{target_code})...")

            # [Stage A] 작성완료 직후 전환된 화면(상품 상세 / 등록 완료 / 직접 판매 관리)에서 즉시 실물 확인 (최대 6초)
            detail_indicators = ("직접 판매 관리", "끌어올리기", "상품 수정", "상품 id", "판매중", "등록대기", "검수", "판매관리")
            stage_a_deadline = time.time() + 6.0
            while time.time() < stage_a_deadline:
                if not is_charan_alive():
                    break
                if not find_ui("AI 상품 등록").exists and not d(description="homeHeaderSearchButton").exists:
                    try:
                        matched_code, numeric_id, joined_lower = inspect_non_edit_code_match(target_code)
                        has_indicator = any(ind in joined_lower for ind in detail_indicators)
                        if matched_code and has_indicator:
                            verified_id = numeric_id if numeric_id else f"c_{target_code}"
                            print(f"[Python] [검증 성공 - Stage A] 등록 직후 화면에서 'No-{target_code}' 실물 노출 확인! (PID: {verified_id})")
                            return verified_id
                    except Exception as stage_a_err:
                        print(f"[Python] [Stage A 점검 예외] {stage_a_err}")
                time.sleep(1.0)

            # [Stage B] '마이차란 -> 직접 판매 관리' 진입 후 'NO-{상품코드}' 검색을 통한 확정 실물 대조
            print(f"[Python] [검증 - Stage B] '직접 판매 관리' 목록에서 'NO-{target_code}' 실물 검색 대조 진행...")
            from charan_price_updater import navigate_to_direct_sale_manage, is_in_direct_sale_manage

            entered_manage = navigate_to_direct_sale_manage(d, w, h, force_restart=False, ld_port=ld_port)
            if not entered_manage or not is_in_direct_sale_manage(d, h):
                print("[Python] '직접 판매 관리' 1차 진입 실패 -> 차란 앱 재시작 후 재진입 시도...")
                entered_manage = navigate_to_direct_sale_manage(d, w, h, force_restart=True, ld_port=ld_port)

            if not entered_manage:
                raise Exception("차란 등록 후 실물 검증을 위한 '직접 판매 관리' 화면 진입에 실패했습니다.")

            search_term = f"NO-{target_code}"
            for search_attempt in range(2):
                search_et = None
                for search_cand in [
                    d(className="android.widget.EditText"),
                    find_ui("검색하세요"),
                    find_ui("상품명"),
                ]:
                    if search_cand.exists:
                        try:
                            sb = search_cand.info["bounds"]
                            if sb["bottom"] < int(h * 0.48):
                                safe_el_click(search_cand)
                                if d(className="android.widget.EditText").exists:
                                    search_et = d(className="android.widget.EditText")[0]
                                break
                        except Exception:
                            continue

                if not search_et:
                    safe_click(int(w * 0.5), int(h * 0.262))
                    time.sleep(0.8)
                    if d(className="android.widget.EditText").exists:
                        search_et = d(className="android.widget.EditText")[0]

                time.sleep(0.6)
                entered_query = False
                if search_et and search_et.exists:
                    try:
                        search_et.set_text(search_term)
                        entered_query = True
                    except Exception:
                        entered_query = False

                if not entered_query:
                    safe_input_text(d, ld_port, search_term, clear_first=True)

                time.sleep(0.6)
                safe_shell(d, ld_port, "input keyevent 66", timeout=5.0, retries=1)
                time.sleep(3.2)

                zero_result = (
                    find_ui("총 0개", exact=True).exists
                    or find_ui("검색 결과가 없").exists
                    or find_ui("등록된 상품이 없").exists
                )
                matched_code, numeric_id, joined_lower = inspect_non_edit_code_match(target_code)
                has_positive_count = bool(re.search(r"총\s*[1-9]\d*\s*개", joined_lower))

                if not zero_result and matched_code:
                    verified_id = numeric_id if numeric_id else f"c_{target_code}"
                    print(
                        f"[Python] [검증 성공 - Stage B] '직접 판매 관리' 검색 결과에서 'No-{target_code}' 실물 카드 확인 완료! (PID: {verified_id})"
                    )
                    return verified_id

                if not zero_result and has_positive_count and matches_exact_prod_code_text(joined_lower, target_code):
                    verified_id = numeric_id if numeric_id else f"c_{target_code}"
                    return verified_id

                if search_attempt == 0:
                    print(
                        f"[Python] [WARN] '직접 판매 관리' 1차 검색에서 '{search_term}' 미확인 (zero={zero_result}) -> 서버 색인 지연 대비 3.5초 대기 후 재검색..."
                    )
                    time.sleep(3.5)

            raise Exception(
                f"차란 작성완료 후 '직접 판매 관리'에서 '{search_term}' 상품이 조회되지 않았습니다. 실제로 등록되지 않았으므로 실패 처리합니다."
            )

        verified_pid = verify_charan_post_registered(prod_code)
        print(f"[Python] 차란 상품 등록 및 실물 검증 최종 완료! (PID: {verified_pid})")
        return {
            "success": True,
            "pid": verified_pid,
            "verified": True,
            "message": "차란 상품 등록 및 실물 검증 성공",
        }

    except Exception as e:
        import traceback
        err_detail = traceback.format_exc()
        return {"success": False, "error": str(e), "detail": err_detail}

if __name__ == '__main__':
    sys.stdin.reconfigure(encoding='utf-8')
    sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)
    input_data = sys.stdin.read()
    try:
        parsed_data = json.loads(input_data)
        result = charan_upload_init(parsed_data)
        print("RESULT_JSON:" + json.dumps(result))
    except Exception as e:
        import traceback
        err_out = {"success": False, "error": f"Invalid input or run failure: {str(e)}"}
        print("RESULT_JSON:" + json.dumps(err_out))
