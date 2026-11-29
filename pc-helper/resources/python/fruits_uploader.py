import sys
import json
import time
import os
import uiautomator2 as u2
from fruits_category_mapper import FruitsCategoryMapper
from ld_common import (
    SnapshotUI,
    tune_emulator_for_speed,
    ensure_app_up_to_date,
    dismiss_known_popups,
    request_vision_assist,
    scale_xy,
    safe_tap,
    safe_drag_scroll,
    safe_input_text,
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


def upload_to_fruits(data):
    try:
        # 0. 연결 및 기본 설정
        print("[Python] 후르츠패밀리 업로더 시작...")
        ld_port = data.get('ldPort', 5555)
        d = u2.connect(f"127.0.0.1:{ld_port}")
        d.implicitly_wait(8.0)
        tune_emulator_for_speed(d, ld_port)
        
        prodCode = data.get('prodCode', '0000')
        remote_dir = "/sdcard/Pictures/Fruits"
        
        # 왜 Fruits 폴더뿐 아니라 차란이 사용하는 DCIM/Camera 폴더까지 함께 비우는가:
        # 동일 LDPlayer 인스턴스에서 후르츠/차란을 번갈아 업로드할 때 반대쪽 폴더에 이전 상품 이미지가 남아 있으면
        # 안드로이드 MediaScanner가 이를 다시 스캔하여 갤러리 상단 썸네일에 이전 상품 사진이 끼어들기 때문입니다.
        safe_shell(d, ld_port, f"rm -rf {remote_dir} /sdcard/DCIM/Camera", timeout=10.0, retries=1)
        safe_shell(d, ld_port, f"mkdir -p {remote_dir} /sdcard/DCIM/Camera", timeout=10.0, retries=1)
        
        # 왜 여기서 먼저 app_stop을 하지 않고 이미지 전송이 끝난 뒤 1회만 재시작하는가:
        # LDPlayer 9에서 짧은 간격으로 am force-stop을 2회 반복 호출하면 WebView 프로세스 정리 경합으로
        # 간헐적 흰 스플래시 고착(ProcessRecord pid=0)이 발생할 수 있으므로, 앱 재시작 시점에 단 1회만 수행합니다.
        package_name = "com.fruitsfamily"
        
        # 1. 로컬 이미지 경로 로드 (Node.js 측에서 스캔하여 넘겨준 배열)
        image_paths = data.get('imagePaths', [])
        
        if not image_paths:
            raise Exception(f"업로드할 이미지가 전달되지 않았습니다 (imagePaths 배열이 비어있음).")

        # 2. LD플레이어 PC 공유 폴더를 통한 초고속/무결점 파일 전송
        print(f"[Python] 앱플레이어로 이미지 {len(image_paths)}장 전송 중...")
        
        # 왜 com.android.providers.media 강제 종료를 제거했는가:
        # 안드로이드 코어 MediaProvider 프로세스를 강제 종료한 직후 content delete/insert와
        # MEDIA_SCANNER_SCAN_FILE 브로드캐스트를 동시에 호출하면 콜드 부팅 직후 바인더/SQLite 데드락이 발생하여
        # 60초 adb read timeout이 유발되므로 갤러리 UI 앱만 종료합니다.
        print("[Python] 기존 미디어 갤러리 앱 종료...")
        d.app_stop("com.sec.android.gallery3d")

        # [822-link 방식] 미디어 DB 캐시를 초기화하여 갤러리에 우리 이미지만 보이게 함.
        print("[Python] 미디어 DB 캐시 초기화 (822-link 방식)...")
        safe_shell(d, ld_port, "timeout 8 content delete --uri content://media/external/images/media", timeout=10.0, retries=1, ignore_error=True)

        uploaded_remote_paths = []
        
        # 안드로이드 갤러리는 최신 파일(date_added가 가장 큰 파일)이 첫 번째(좌측 상단)에 표시됩니다.
        # 원본 순서(image_paths[0]이 맨 앞)를 유지하려면 배열을 역순으로 push하되 date_added를 1초씩 순차 증가시킵니다.
        # 왜 기존 10초 간격(-len*10) 대신 1초 간격(-len+1)과 고유 batch_tag 파일명을 쓰는가:
        # 1) 10초씩 과거로 빼면 연속 업로드 시 이전 상품의 타임스탬프가 다음 상품의 하위 사진보다 최신이 되어 갤러리 앞자리에 끼어들고,
        # 2) 매번 img_00.jpg 같은 고정 파일명을 쓰면 앱의 Glide 썸네일 캐시가 이전 상품 이미지를 재사용할 수 있기 때문입니다.
        image_paths_to_push = list(reversed(image_paths))
        batch_tag = f"ba{int(time.time() * 1000)}"
        base_timestamp = int(time.time()) - len(image_paths_to_push) + 1
        
        for idx, local_path in enumerate(image_paths_to_push):
            ext = os.path.splitext(local_path)[1] or ".jpg"
            target_name = f"{batch_tag}_{idx:02d}{ext}"
            remote_path = f"{remote_dir}/{target_name}"

            d.push(local_path, remote_path)
            uploaded_remote_paths.append(remote_path)

            # idx가 작은 것(원본 마지막 이미지) = 작은 타임스탬프 = 갤러리 뒤쪽
            # idx가 큰 것(원본 첫 번째 이미지) = 큰 타임스탬프 = 갤러리 앞쪽
            file_timestamp = base_timestamp + idx
            touch_time = time.strftime('%Y%m%d%H%M.%S', time.localtime(file_timestamp))

            # 왜 파일 확인과 미디어 DB 등록 명령을 분리하는가:
            # 로컬 파일시스템 확인(ls/touch)은 즉각 반환되지만, content insert 및 am broadcast는
            # MediaProvider 초기화 중이거나 백그라운드 프로세스가 표준 입출력을 물고 있을 때 블로킹될 수 있으므로
            # 내부 timeout 5 및 >/dev/null 2>&1 리다이렉션을 적용해 분리 실행합니다.
            ls_out = safe_shell(d, ld_port, f"ls -l {remote_path} && touch -t {touch_time} {remote_path}", timeout=10.0, retries=1).output
            if "No such file" in ls_out or ls_out.strip() == "":
                raise Exception(f"이미지 전송 실패: 기기에 {remote_path} 파일이 없습니다. (PC 경로: {local_path})")

            media_reg_cmd = (
                f"timeout 5 content insert --uri content://media/external/images/media "
                f"--bind _data:s:{remote_path} --bind date_added:l:{file_timestamp} --bind date_modified:l:{file_timestamp} >/dev/null 2>&1; "
                f"timeout 5 am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file://{remote_path} >/dev/null 2>&1"
            )
            safe_shell(d, ld_port, media_reg_cmd, timeout=10.0, retries=0, ignore_error=True)
            print(f"[Python] 전송 완료: {target_name}")
            time.sleep(0.15)

        # 백그라운드 미디어 스캐너가 재등록했을 수 있는 이전 배치(타 상품) 레코드를 한 번 더 정밀 제거
        safe_shell(
            d,
            ld_port,
            f"timeout 6 content delete --uri content://media/external/images/media --where \"_data NOT LIKE '%{batch_tag}%'\" >/dev/null 2>&1",
            timeout=10.0,
            retries=0,
            ignore_error=True
        )

        # 미디어 DB 등록 확인 (갤러리에 이번 배치 이미지만 정확히 보이는지)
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
            print("[Python] 미디어 스캔 반영 대기 (3.5초)...")
            time.sleep(3.5)
        else:
            # 이미 전수 DB 등록이 확인된 경우 대기 시간을 단축하여 전체 업로드 속도를 높임
            print("[Python] 미디어 스캔 반영 대기 (2.5초)...")
            time.sleep(2.5)

        # 최종 무결성 검증:
        # 왜 필수인가: content delete가 일시 타임아웃으로 이전 상품 사진 2장을 남기고 content insert가 5장 중 3장만 성공하면,
        # 갤러리에 총 5장(현재 3장 + 이전 2장)이 표시되어 아래 루프가 5개를 클릭하면서 이전 상품 사진 2장이 함께 첨부됩니다.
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
                f"갤러리 미디어 DB 무결성 오류: 타 상품 잔존 이미지 감지으로 업로드를 안전 중단합니다 "
                f"(현재배치 {registered_final}/{expected_count}장, 상위슬롯 외부파일 {len(foreign_in_top)}건)"
            )
        if data_lines and registered_final < expected_count:
            raise Exception(
                f"갤러리 미디어 DB 등록 미완료: {registered_final}/{expected_count}장만 등록되어 업로드를 중단합니다."
            )

        def set_ime_safe(d_obj, enable):
            """
            uiautomator2 최신 버전에서 set_fastinput_ime가 Deprecated 되어 stderr 경고를 유발하므로,
            신규 API인 set_input_ime를 우선 호출하고 구버전 호환을 위해 폴백 처리합니다.
            """
            try:
                if hasattr(d_obj, "set_input_ime"):
                    d_obj.set_input_ime(enable)
                else:
                    d_obj.set_fastinput_ime(enable)
            except Exception:
                pass

        def find_category_element(d_obj, target_name):
            """
            왜 SnapshotUI 단일 XML 파싱을 우선 사용하는가:
            기존처럼 TextView 배열 전체에 대해 매번 elem.info RPC를 호출하면 한 화면에서만 2~4초가 지연되므로,
            1회 XML 덤프로 공백 정규화 일치/부분 일치를 0.03초 내에 판별하여 좌표 클릭 가능한 래퍼를 반환합니다.
            """
            if not target_name:
                return None

            snap_cat = SnapshotUI.capture(d_obj, ld_port)
            # 1순위: 정확한 일치 -> 공백 제거 완전 일치 -> 2글자 이상 부분 일치
            hit_node = (
                snap_cat.find_first(target_name, exact=True)
                or snap_cat.find_first(target_name, exact=True, normalize_space=True)
            )
            norm_target = target_name.replace(" ", "").strip()
            if not hit_node and len(norm_target) >= 2:
                for n in snap_cat.nodes:
                    if not n.bounds:
                        continue
                    for val in (n.text, n.desc):
                        if not val:
                            continue
                        nv = val.replace(" ", "").strip()
                        if norm_target in nv or nv in norm_target:
                            hit_node = n
                            break
                    if hit_node:
                        break

            if hit_node and hit_node.bounds:
                class _BoundsClickableProxy:
                    exists = True
                    def __init__(self, b):
                        self._b = b
                    def click(self):
                        safe_tap(d_obj, ld_port, self._b["cx"], self._b["cy"])
                return _BoundsClickableProxy(hit_node.bounds)

            # 최후 폴백: u2 기본 셀렉터
            if d_obj(text=target_name).exists:
                return d_obj(text=target_name)
            if d_obj(description=target_name).exists:
                return d_obj(description=target_name)
            return None

        # 3. 앱 실행 및 업로드 진입 (앱 강제 업데이트 · 발송/이벤트 모달 정밀 닫기 · 관문 검증 3계층 방어)
        print("[Python] 후르츠패밀리 앱 초기화 및 실행 중...")
        d.app_stop(package_name)
        time.sleep(1.8)
        safe_shell(
            d,
            ld_port,
            f"monkey -p {package_name} -c android.intent.category.LAUNCHER 1",
            timeout=8.0,
            retries=1,
            ignore_error=True,
        )
        time.sleep(2.5)

        def is_fruits_home_ready(snap: SnapshotUI) -> bool:
            """
            왜 단순 find_first('판매', exact=False)로 홈 진입을 판정하면 절대 안 되는가:
            초기 진입 시 뜨는 '판매된 상품을 구매자에게 보내주세요!' / '판매내역 확인' 모달에 '판매' 글자가 포함되어 있어
            모달이 떠 있는 상태인데도 홈 도착으로 오판하고 '판매내역 확인' 버튼을 눌러 마이페이지/친구초대로 이탈하기 때문입니다.
            반드시 실제 업로드 버튼(goToUploadButton) 또는 하단 메인 네비게이션 탭('탐색' + '내 피드')이 노출되어야 홈으로 인정합니다.
            """
            if snap.find_by_res_id("goToUploadButton"):
                return True
            has_explore = snap.find_first("탐색", exact=True) is not None
            has_feed_or_my = (
                snap.find_first("내 피드", exact=True) is not None
                or snap.find_first("채팅", exact=True) is not None
            )
            return has_explore and has_feed_or_my

        def is_fruits_upload_form_open(snap: SnapshotUI = None) -> bool:
            """현재 화면이 실제 후르츠패밀리 '상품 등록' 작성 폼인지 관문 검증합니다."""
            if snap is not None:
                if snap.find_by_res_id("uploadProductTitle") or snap.find_by_res_id("uploadProductDesc"):
                    return True
                if snap.find_any(["0/10", "상품 등록", "브랜드 추천", "카테고리 추천"], exact=False):
                    return True
            return (
                d(resourceId="uploadProductTitle").exists
                or d(textContains="0/10").exists
                or d(text="상품 등록").exists
            )

        lobby_deadline = time.time() + 26.0
        lobby_ready = False
        vision_lobby_tried = False

        while time.time() < lobby_deadline:
            # 1) 오랜만에 실행하여 Play 스토어 강제 업데이트가 뜬 경우 자동 업데이트 설치 후 앱 재실행
            if ensure_app_up_to_date(d, ld_port, package_name, "후르츠패밀리"):
                lobby_deadline = time.time() + 22.0
                continue

            snap_lobby = SnapshotUI.capture(d, ld_port)

            # 2) 알려진 돌발 이벤트/권한 팝업 및 '판매된 상품을 보내주세요!' SVG 닫기(X) 모달 연속 제거
            if dismiss_known_popups(d, ld_port, package_name, snap=snap_lobby):
                time.sleep(0.8)
                continue

            # 3) 비로그인 화면 감지 시 불필요한 대기 없이 즉시 안내 후 중단
            login_hit = snap_lobby.find_any(["카카오로 시작하기", "Apple로 시작하기", "휴대폰 번호로", "로그인하고"])
            if login_hit and not is_fruits_home_ready(snap_lobby):
                raise Exception(
                    f"후르츠패밀리 앱 로그인이 필요합니다 (감지 문구: '{login_hit.label}'). LDPlayer에서 로그인 상태를 확인해 주세요."
                )

            # 4) 모달이 모두 닫히고 실제 홈 화면('goToUploadButton' 또는 하단 메인 탭바)이 노출되었는지 확인
            if is_fruits_home_ready(snap_lobby):
                lobby_ready = True
                break

            # 5) 대기 후반부에도 미확인 통이미지 배너에 가로막혀 있다면 Gemini Vision 자가 치유 실행
            if not vision_lobby_tried and (lobby_deadline - time.time()) < 7.0:
                vision_lobby_tried = True
                v_res = request_vision_assist(
                    d,
                    ld_port,
                    package_name,
                    "후르츠패밀리",
                    "홈 화면 진입 중 가로막는 발송 안내 또는 이벤트 팝업의 닫기(X) 버튼 찾기",
                )
                if v_res.get("handled"):
                    lobby_deadline += 8.0
                    continue

            time.sleep(0.8)

        # 홈 도착 직후 뒤늦게 마운트되는 2차 인앱 모달까지 최대 3회 연쇄 제거
        time.sleep(1.0)
        for _ in range(3):
            if not dismiss_known_popups(d, ld_port, package_name):
                break
            time.sleep(0.7)

        print(f"[Python] 업로드 화면 진입 시도... (lobby_ready={lobby_ready})")
        width, height = d.window_size()
        upload_form_entered = False

        # 왜 textContains="판매" 클릭을 전면 금지하고 최대 3회 관문 검증 루프를 도는가:
        # '판매내역 확인' 등 '판매'가 포함된 다른 버튼을 오클릭해 엉뚱한 페이지로 빠지는 사고를 원천 차단하고,
        # 실제 등록 폼(uploadProductTitle / 0/10)이 열렸음이 확인될 때만 다음 단계로 진행하기 위함입니다.
        for sell_attempt in range(3):
            snap_home = SnapshotUI.capture(d, ld_port)
            if is_fruits_upload_form_open(snap_home):
                upload_form_entered = True
                break

            if dismiss_known_popups(d, ld_port, package_name, snap=snap_home):
                time.sleep(0.8)
                snap_home = SnapshotUI.capture(d, ld_port)

            go_btn = snap_home.find_by_res_id("goToUploadButton")
            exact_sell_btn = (
                snap_home.find_first("+ 판매", exact=True, min_y=int(height * 0.60))
                or snap_home.find_first("판매", exact=True, min_y=int(height * 0.60))
                or snap_home.find_first("판매하기", exact=True, min_y=int(height * 0.60))
            )

            if go_btn and go_btn.bounds:
                print(f"[Python] 'goToUploadButton' 발견 및 터치 ({go_btn.bounds['cx']}, {go_btn.bounds['cy']})")
                safe_tap(d, ld_port, go_btn.bounds["cx"], go_btn.bounds["cy"])
            elif d(resourceId="goToUploadButton").exists:
                d(resourceId="goToUploadButton").click()
            elif exact_sell_btn and exact_sell_btn.bounds:
                print(f"[Python] 하단 '+ 판매' 버튼(정확 일치) 터치 ({exact_sell_btn.bounds['cx']}, {exact_sell_btn.bounds['cy']})")
                safe_tap(d, ld_port, exact_sell_btn.bounds["cx"], exact_sell_btn.bounds["cy"])
            elif is_fruits_home_ready(snap_home):
                sell_x, sell_y = scale_xy(width, height, 620, 1130)
                print(f"[Python] 홈 화면 확인 상태에서 우하단 '+ 판매' 플로팅 비율 좌표 터치 ({sell_x}, {sell_y})")
                safe_tap(d, ld_port, sell_x, sell_y)
            else:
                print(f"[Python] [WARN] 아직 홈 화면이 아님 (시도 {sell_attempt + 1}/3) -> Vision 팝업 복구 시도")
                request_vision_assist(
                    d,
                    ld_port,
                    package_name,
                    "후르츠패밀리",
                    "후르츠패밀리 홈 화면을 가리고 있는 팝업 닫기(X) 버튼 찾기",
                )
                time.sleep(1.0)
                continue

            time.sleep(1.8)
            dismiss_known_popups(d, ld_port, package_name)

            # 임시저장 이어쓰기 안내 등이 뜬 경우 확인/새로작성 처리
            for login_kw in ["카카오로 시작하기", "Apple로 시작하기", "휴대폰 번호로", "로그인하고"]:
                if d(textContains=login_kw).exists or d(descriptionContains=login_kw).exists:
                    raise Exception(
                        f"후르츠패밀리 앱 로그인이 필요합니다 (감지 문구: '{login_kw}'). LDPlayer에서 로그인 상태를 확인해 주세요."
                    )

            snap_after_sell = SnapshotUI.capture(d, ld_port)
            if is_fruits_upload_form_open(snap_after_sell):
                upload_form_entered = True
                break

            # 등록 폼 대신 실수로 다른 서브 화면(headerBackButton 존재, uploadProductTitle 없음)에 들어갔다면 즉시 뒤로 복귀
            if snap_after_sell.find_by_res_id("headerBackButton") and not is_fruits_upload_form_open(snap_after_sell):
                print("[Python] [GUARD] 등록 폼이 아닌 서브 화면 진입 감지 -> 뒤로가기(Back)로 홈 복귀 후 재시도")
                d.press("back")
                time.sleep(1.2)

        # [필수 관문 1] 상품 등록 폼 진입이 검증되지 않으면 절대 고정 좌표를 찍지 않고 즉시 안전 중단!
        if not upload_form_entered:
            cur_summary = SnapshotUI.capture(d, ld_port).summarize()
            raise Exception(
                f"후르츠패밀리 '상품 등록' 화면 진입에 실패하여 오작동 방지를 위해 안전 중단합니다 (현재 화면: {cur_summary})."
            )

        print("[Python] 상품 등록 폼 진입 검증 완료! 사진 추가 클릭...")
        if d(textContains="0/10").exists(timeout=4):
            d(textContains="0/10").click()
        else:
            # 이미 상품 등록 폼(uploadProductTitle) 내부임이 검증된 상태이므로 해상도 비례 사진 추가 슬롯 클릭
            photo_slot_x, photo_slot_y = scale_xy(width, height, 150, 300)
            print(f"[Python] 등록 폼 내 사진 추가 슬롯 비례 좌표 클릭 ({photo_slot_x}, {photo_slot_y})")
            safe_tap(d, ld_port, photo_slot_x, photo_slot_y)

        time.sleep(1.0)
        # 사진 권한 허용 팝업이 뜬 경우 자동 허용
        dismiss_known_popups(d, ld_port, package_name)

        print("[Python] 앨범/갤러리 선택 메뉴 클릭 시도...")
        if d(textContains="갤러리").exists(timeout=2):
            d(textContains="갤러리").click()
        elif d(textContains="앨범").exists(timeout=1.5):
            d(textContains="앨범").click()
        elif d(textContains="라이브러리").exists(timeout=1.5):
            d(textContains="라이브러리").click()
        elif d(textContains="선택하기").exists(timeout=1.5):
            d(textContains="선택하기").click()
        else:
            # 이미 포토피커/갤러리 패키지로 곧장 넘어간 경우에는 추가 클릭을 생략하여 오터치 방지
            cur_pkg = (d.app_current() or {}).get("package", "")
            if cur_pkg == package_name and is_fruits_upload_form_open():
                print("[Python] 하단 사진선택 바텀시트 비례 좌표 터치 시도...")
                sheet_x, sheet_y = scale_xy(width, height, 360, 1080)
                safe_tap(d, ld_port, sheet_x, sheet_y)

        print("[Python] 갤러리 로딩 대기 2.8초...")
        time.sleep(2.8)
        dismiss_known_popups(d, ld_port, package_name)

        thumb_ids = [
            "com.google.android.gms.optional_photopicker:id/icon_thumbnail",
            "com.sec.android.gallery3d:id/thumbnail",
            "com.android.gallery3d:id/gl_root_view",
            "com.android.documentsui:id/icon_thumb",
            "com.android.providers.media.module:id/icon_thumbnail",
            "com.google.android.providers.media.module:id/icon_thumbnail"
        ]

        thumbnails = None
        for tid in thumb_ids:
            if d(resourceId=tid).exists:
                thumbnails = d(resourceId=tid)
                break

        if thumbnails and len(thumbnails) > 0:
            target_count = min(len(image_paths), len(thumbnails))
            print(f"[Python] 갤러리 썸네일 감지됨. 최상단부터 {target_count}장 선택합니다.")
            for i in range(target_count):
                thumbnails[i].click()
                time.sleep(0.45)
        else:
            # [필수 관문 2] 썸네일 ID가 없을 때 그리드 좌표를 찍기 전, 실제로 갤러리/피커 화면인지 반드시 검증!
            cur_pkg = (d.app_current() or {}).get("package", "")
            snap_gal = SnapshotUI.capture(d, ld_port)
            is_picker_screen = (
                cur_pkg != package_name
                or snap_gal.find_any(["최근 항목", "사진", "앨범", "선택", "완료", "추가"], exact=False) is not None
            ) and not is_fruits_upload_form_open(snap_gal) and not snap_gal.find_any(["친구 초대", "판매내역"], exact=False)

            if not is_picker_screen:
                raise Exception(
                    f"갤러리(사진 선택창) 진입이 확인되지 않아 오클릭 방지를 위해 중단합니다 (패키지: {cur_pkg}, 화면: {snap_gal.summarize()})."
                )

            print("[Python] 갤러리 화면 확인 완료 → 화면 비율 기반 그리드 좌표로 상단 사진들을 선택합니다.")
            width, height = d.window_size()
            cols = 4  # 피커 1행 4열 기준
            start_y = int(height * 0.33)
            row_gap = int(height * 0.22)
            clicked = 0
            for i in range(len(image_paths)):
                col = i % cols
                row = i // cols
                cx = int((width / cols) * col + (width / cols) / 2)
                cy = start_y + row_gap * row
                d.click(cx, cy)
                clicked += 1
                time.sleep(0.45)
            print(f"[Python] 좌표 기반 {clicked}장 클릭 시도")

        print("[Python] 갤러리 선택 완료 버튼 클릭 시도...")
        width, height = d.window_size()

        if d(textContains="추가").exists(timeout=1.5):
            d(textContains="추가").click()
        elif d(textContains="완료").exists(timeout=1.5):
            d(textContains="완료").click()
        elif d(textContains="선택").exists(timeout=1.5):
            d(textContains="선택").click()
        elif d(descriptionContains="추가").exists(timeout=1):
            d(descriptionContains="추가").click()
        elif d(descriptionContains="완료").exists(timeout=1):
            d(descriptionContains="완료").click()
        elif d(descriptionContains="선택").exists(timeout=1):
            d(descriptionContains="선택").click()
        elif d(resourceId="com.sec.android.gallery3d:id/menu_done").exists(timeout=1):
            d(resourceId="com.sec.android.gallery3d:id/menu_done").click()
        elif d(resourceId="com.google.android.gms.optional_photopicker:id/button_add").exists(timeout=1):
            d(resourceId="com.google.android.gms.optional_photopicker:id/button_add").click()
        elif d(text="열기").exists(timeout=1):
            d(text="열기").click()
        else:
            cur_pkg = (d.app_current() or {}).get("package", "")
            if cur_pkg != package_name:
                print("[Python] [WARN] 갤러리 외부 피커에서 완료 텍스트 미감지 -> 우상단/우하단 피커 완료 위치 터치...")
                rx1, ry1 = scale_xy(width, height, 660, 60)
                rx2, ry2 = scale_xy(width, height, 620, 1180)
                safe_tap(d, ld_port, rx1, ry1)
                time.sleep(0.5)
                if (d.app_current() or {}).get("package", "") != package_name:
                    safe_tap(d, ld_port, rx2, ry2)
            
        print("[Python] 갤러리 닫기 후 메인 화면 복귀 대기...")
        time.sleep(3)

        # 이미지 첨부 검증: "0/10" 그대로면 이미지가 안 붙은 것이므로 실패 처리 (이미지 없는 상품 등록 방지)
        attached = False
        for _ in range(10):
            if d(textMatches=r"[1-9]\d*/10").exists:
                attached = True
                break
            if d(resourceId="uploadProductTitle").exists and not d(textContains="0/10").exists and not d(textMatches=r"\d+/10").exists:
                # 업로드 폼(uploadProductTitle)이 화면에 존재하는 상태에서 카운터 UI가 사라졌다면 첨부된 것으로 간주하고 진행
                attached = True
                break
            time.sleep(0.5)

        if not attached:
            raise Exception("갤러리에서 이미지가 첨부되지 않았습니다 (0장). LDPlayer 갤러리에 사진이 보이는지, ADB 설정/미디어 스칸 상태를 확인하세요.")
        print("[Python] 이미지 첨부 확인 완료!")
        
        # 정보 입력 파트
        print("[Python] 상품 정보 텍스트 입력 중...")
        import re as _re
        raw_title = (data.get('title', '') or '').strip()
        clean_prod_code = str(prodCode or '').strip()
        if clean_prod_code and clean_prod_code != '0000':
            suffix = f" (No-{clean_prod_code})"
            stripped_base = _re.sub(
                rf"\s*\(no-{_re.escape(clean_prod_code)}\)\s*$",
                "",
                raw_title,
                flags=_re.IGNORECASE,
            ).strip()
            max_base_len = max(1, 60 - len(suffix))
            title = f"{stripped_base[:max_base_len].rstrip()}{suffix}"
        else:
            title = raw_title[:60]
        desc = data.get('description', '')
        raw_category = data.get('category', '')
        raw_gender = data.get('gender', '')
        
        mapper = FruitsCategoryMapper()
        category_path = mapper.map_category(raw_category, raw_gender, title)
        
        brand_clicked = False
        cat_clicked = False
        if d(resourceId="uploadProductTitle").exists(timeout=5):
            d(resourceId="uploadProductTitle").clear_text()
            set_ime_safe(d, True)
            d(resourceId="uploadProductTitle").set_text(title)
            
            print("[Python] 브랜드/카테고리 추천 태그 로딩 대기 3초...")
            time.sleep(3)

            # --- 브랜드 추천 첫 번째 태그 클릭 ---
            # 좌표 빗나감 문제를 원천 차단하기 위해 UI 계층을 탐색하여 버튼을 직접 찾아 클릭
            try:
                brand_label = d(text="브랜드 추천")
                if not brand_label.exists(timeout=1.5):
                    brand_label = d(description="브랜드 추천")
                if brand_label.exists:
                    scroll_view = brand_label.down(className="android.widget.HorizontalScrollView")
                    if scroll_view.exists:
                        # 클릭 가능한 첫 번째 태그 객체를 가져옴
                        first_tag = scroll_view.child(className="android.view.ViewGroup", clickable=True)
                        if first_tag.exists:
                            # ⭐️ 대표님의 날카로운 지적 반영: 
                            # 커서가 아직 제목 입력창에 있어서 첫 클릭이 포커스 해제용으로 씹히는 현상 방지
                            brand_label.click()
                            time.sleep(0.5)
                            
                            # click()을 객체에 직접 수행
                            first_tag[0].click()
                            print("[Python] 브랜드 추천 첫 번째 태그(UI 객체) 클릭 성공!")
                            brand_clicked = True
                            time.sleep(0.5)
                        else:
                            print("[Python] 클릭 가능한 브랜드 추천 태그를 찾지 못했습니다.")
                    else:
                        print("[Python] 브랜드 추천 하위 스크롤뷰를 찾지 못했습니다.")
                else:
                    print("[Python] '브랜드 추천' 라벨을 찾지 못했습니다.")
            except Exception as e:
                print(f"[Python] 브랜드 추천 태그 클릭 중 에러: {str(e)}")

            # --- 카테고리 추천 첫 번째 태그 클릭 ---
            cat_clicked = False
            try:
                cat_label = d(text="카테고리 추천")
                if not cat_label.exists(timeout=1.5):
                    cat_label = d(description="카테고리 추천")
                if not cat_label.exists:
                    cat_label = d(textContains="카테고리 추천")
                if cat_label.exists:
                    scroll_view = cat_label.down(className="android.widget.HorizontalScrollView")
                    if scroll_view.exists:
                        first_tag = scroll_view.child(className="android.view.ViewGroup", clickable=True)
                        if first_tag.exists:
                            cat_label.click() # 혹시 모를 포커스 뺏기
                            time.sleep(0.5)
                            
                            first_tag[0].click()
                            print("[Python] 카테고리 추천 첫 번째 태그(UI 객체) 클릭 성공!")
                            cat_clicked = True
                            time.sleep(0.5)
                        else:
                            print("[Python] 클릭 가능한 카테고리 추천 태그를 찾지 못했습니다.")
                    else:
                        print("[Python] 카테고리 추천 하위 스크롤뷰를 찾지 못했습니다.")
                else:
                    print("[Python] '카테고리 추천' 라벨을 찾지 못했습니다.")
            except Exception as e:
                print(f"[Python] 카테고리 추천 태그 클릭 중 에러: {str(e)}")

            set_ime_safe(d, False)
        else:
            raise Exception("후르츠패밀리 상품 등록 폼(제목 입력창 'uploadProductTitle')을 찾을 수 없어 업로드를 중단합니다.")
            
        print("[Python] 제품 설명 입력 시도...")
        if d(resourceId="uploadProductDesc").exists:
            d(resourceId="uploadProductDesc").clear_text()
            d(resourceId="uploadProductDesc").set_text(desc)
        elif d(textContains="설명").exists:
            d(textContains="설명").clear_text()
            d(textContains="설명").set_text(desc)
        elif len(d(className="android.widget.EditText")) >= 2:
            d(className="android.widget.EditText")[1].clear_text()
            d(className="android.widget.EditText")[1].set_text(desc)
        else:
            print("[Python] [WARN] 제품 설명 입력창을 찾을 수 없습니다!")
            
        # 카테고리 추천 태그를 성공적으로 클릭했으면, 수동 카테고리 진입을 스킵하고
        # 메인 화면에서 사이즈·실측, 상태를 직접 선택
        if cat_clicked:
            print("[Python] 카테고리 추천 태그가 클릭되었으므로 수동 카테고리 진입을 스킵합니다.")
            print("[Python] 사이즈/상태 선택을 위해 스크롤합니다...")
            d.swipe(80, 800, 80, 300)
            time.sleep(0.5)
            d.swipe(80, 800, 80, 300)
            time.sleep(0.5)
            
            # --- 사이즈·실측 선택 ---
            raw_size = data.get('size', 'OS')
            mapped_size = mapper.map_size(raw_size, category_path[1] if len(category_path) > 1 else "")
            print(f"[Python] 엑셀 사이즈 '{raw_size}' -> 맵핑: [{mapped_size}]")
            
            # 설명란 텍스트와 혼동을 피하기 위해 textStartsWith 사용 (UI 텍스트는 "사이즈∙ 실측")
            if d(textStartsWith="사이즈").exists(timeout=3):
                print("[Python] '사이즈·실측' 필드 클릭하여 사이즈 선택 화면 진입...")
                d(textStartsWith="사이즈").click()
                time.sleep(1.5)
                
                # 사이즈 선택 화면에서 매핑된 사이즈 클릭
                if d(text=mapped_size).exists(timeout=3):
                    d(text=mapped_size).click()
                    print(f"[Python] 사이즈 '{mapped_size}' 선택 완료!")
                elif d(scrollable=True).exists:
                    try:
                        d(scrollable=True).scroll.to(text=mapped_size)
                    except:
                        pass
                    if d(text=mapped_size).exists(timeout=2):
                        d(text=mapped_size).click()
                        print(f"[Python] 사이즈 '{mapped_size}' 선택 완료! (스크롤 후)")
                    elif d(text="OS").exists(timeout=2):
                        d(text="OS").click()
                        print("[Python] 사이즈 OS 대체 선택")
                else:
                    print(f"[Python] [WARN] 사이즈 '{mapped_size}' 버튼을 찾지 못했습니다.")
                
                time.sleep(1)
                # 실측 사이즈 입력 화면이 나오면 '다음' 클릭으로 스킵
                # 왜 조건부로 클릭하는가: 이미 '다음' 클릭으로 화면이 넘어갔는데 하단을 강제 클릭하면
                # 메인 화면이나 다음 모달의 엉뚱한 버튼을 오클릭할 수 있으므로, '다음' 버튼이 남아있을 때만 폴백 클릭합니다.
                if d(text="다음").exists(timeout=2):
                    d(text="다음").click()
                    time.sleep(0.8)
                elif d(description="다음").exists(timeout=1):
                    d(description="다음").click()
                    time.sleep(0.8)

                if d(text="다음").exists or d(textContains="실측").exists:
                    width, height = d.window_size()
                    d.click(width // 2, height - 70)
                    time.sleep(0.5)
            else:
                print("[Python] [WARN] '사이즈·실측' 필드를 찾지 못했습니다.")
            
            # --- 상태 선택 ---
            raw_condition = data.get('condition', '').strip()
            condition_map = {
                "새 상품(미사용)": "새상품",
                "새상품": "새상품",
                "사용감 없음": "아주 좋은 상태",
                "사용감 적음": "약간의 사용감",
                "사용감 많음": "사용감 있음",
                "고장/파손 제품": "사용감 있음"
            }
            mapped_cond = condition_map.get(raw_condition, "약간의 사용감")
            print(f"[Python] 엑셀 상태 '{raw_condition}' -> 맵핑: [{mapped_cond}]")
            
            # "상태" 텍스트가 빨간색으로 "선택 >"로 되어있음 → 클릭하여 선택 화면 진입
            if d(text="상태").exists(timeout=3):
                print("[Python] '상태' 필드 클릭하여 상태 선택 화면 진입...")
                d(text="상태").click()
                time.sleep(1.5)
                
                if d(textContains=mapped_cond).exists(timeout=3):
                    d(textContains=mapped_cond).click()
                    print(f"[Python] 상태 '{mapped_cond}' 선택 완료!")
                else:
                    print(f"[Python] [WARN] '{mapped_cond}' 버튼을 찾지 못해 기본값 '약간의 사용감'으로 대체합니다.")
                    if d(textContains="약간의 사용감").exists(timeout=2):
                        d(textContains="약간의 사용감").click()
                
                time.sleep(0.5)
                # 선택완료 버튼이 있으면 클릭
                if d(text="선택완료").exists(timeout=2):
                    d(text="선택완료").click()
                elif d(textContains="선택완료").exists(timeout=1):
                    d(textContains="선택완료").click()
                elif d(textContains="완료").exists(timeout=1):
                    d(textContains="완료").click()
                time.sleep(0.5)
            else:
                print("[Python] [WARN] '상태' 필드를 찾지 못했습니다.")
        else:
            # 추천 태그를 못 클릭한 경우에만 기존 수동 카테고리 선택 로직 실행
            # 왜 반복 스크롤을 수행하는가: 상세 설명(desc)이 길어지면 1회 스와이프만으로 '카테고리' 버튼이
            # 화면에 노출되지 않을 수 있으므로 최대 4회까지 안전하게 스크롤하며 탐색합니다.
            print("[Python] 카테고리를 찾기 위해 스크롤합니다...")
            cat_entry_found = False
            for _ in range(4):
                if (d(resourceId="uploadOptionCategory").exists or
                    d(description="Category").exists or
                    d(text="Category").exists or
                    d(text="카테고리").exists or
                    d(description="카테고리").exists):
                    cat_entry_found = True
                    break
                d.swipe(80, 800, 80, 300)
                time.sleep(0.6)
                
            if cat_entry_found: 
                print("[Python] 카테고리 메뉴 진입...")
                if d(resourceId="uploadOptionCategory").exists:
                    d(resourceId="uploadOptionCategory").click()
                elif d(description="Category").exists:
                    d(description="Category").click()
                elif d(text="Category").exists:
                    d(text="Category").click()
                elif d(text="카테고리").exists:
                    d(text="카테고리").click()
                else:
                    d(description="카테고리").click()
                time.sleep(1.2)
                    
                gender = category_path[0]
                gender_ui_text = f"{gender}의류"
                gender_el = find_category_element(d, gender_ui_text) or find_category_element(d, gender)
                if gender_el and gender_el.exists:
                    print(f"[Python] 성별 선택: {gender_ui_text}")
                    gender_el.click()
                    time.sleep(1.5)
                else:
                    print(f"[Python] [WARN] '{gender_ui_text}' 또는 '{gender}' 버튼을 찾을 수 없습니다.")
                    
                main_cat = category_path[1]
                main_el = find_category_element(d, main_cat)
                if not main_el:
                    for _ in range(5):
                        d.swipe(360, 900, 360, 350)
                        time.sleep(0.6)
                        main_el = find_category_element(d, main_cat)
                        if main_el:
                            break

                if main_el and main_el.exists:
                    main_el.click()
                    print(f"[Python] 대분류 선택 완료! ({main_cat})")
                    time.sleep(1.5)
                else:
                    raise Exception(f"대분류 '{main_cat}' 버튼을 찾을 수 없습니다.")
                    
                sub_cat = category_path[2]
                # 왜 find_category_element를 사용하는가: '반팔티셔츠' vs '반팔 티셔츠'처럼 띄어쓰기 차이가 있어도
                # 불필요한 8회 헛스크롤 없이 첫 화면에서 즉시 찾아 클릭하기 위함입니다.
                sub_el = find_category_element(d, sub_cat)
                if not sub_el:
                    for _ in range(5):
                        d.swipe(360, 900, 360, 350)
                        time.sleep(0.5)
                        sub_el = find_category_element(d, sub_cat)
                        if sub_el:
                            break

                if sub_el and sub_el.exists:
                    sub_el.click()
                    print(f"[Python] 소분류 선택 완료! ({sub_cat})")
                    time.sleep(1.2)
                else:
                    # 만약 앱 업데이트로 소분류명이 변경되었더라도 업로드 전체가 죽지 않도록 '기타' 항목으로 폴백
                    print(f"[Python] [WARN] 소분류 '{sub_cat}' 버튼을 찾지 못해 '기타' 항목으로 우회 시도합니다.")
                    fallback_el = find_category_element(d, f"기타({main_cat})") or find_category_element(d, "기타")
                    if fallback_el and fallback_el.exists:
                        fallback_el.click()
                        print(f"[Python] 소분류 기타 항목으로 우회 선택 완료!")
                        time.sleep(1.2)
                    else:
                        raise Exception(f"소분류 '{sub_cat}' 버튼을 찾을 수 없습니다.")
                    
                # 사이즈 선택 (카테고리 메뉴 안에서)
                raw_size = data.get('size', 'OS')
                mapped_size = mapper.map_size(raw_size, main_cat)
                print(f"[Python] 엑셀 사이즈 '{raw_size}' -> 스마트 사이즈 맵핑: [{mapped_size}]")
                
                if not d(text=mapped_size).exists(timeout=1.5):
                    if d(scrollable=True).exists:
                        try:
                            d(scrollable=True).scroll.to(text=mapped_size)
                        except:
                            pass
                
                if d(text=mapped_size).exists(timeout=2):
                    d(text=mapped_size).click()
                else:
                    print(f"[Python] 화면에 {mapped_size} 버튼이 없어 OS로 우회합니다.")
                    if d(scrollable=True).exists:
                        try:
                            d(scrollable=True).scroll.to(text="OS")
                        except:
                            pass
                    if d(text="OS").exists(timeout=2):
                        d(text="OS").click()
                    
                # 실측 사이즈 입력창 (스킵)
                # 왜 무조건 3연사 클릭을 제거했는가: '다음' 버튼이 정상 클릭되어 이미 '상태 선택' 화면으로 넘어갔는데도
                # 하단(height - 70)을 3번 연타하면 상태 선택 화면이 멋대로 닫히거나 오클릭될 위험이 있기 때문입니다.
                print("[Python] 실측 사이즈 패스(다음) 버튼 확인 및 클릭...")
                time.sleep(1.0)
                
                next_clicked = False
                if d(text="다음").exists(timeout=2):
                    d(text="다음").click()
                    next_clicked = True
                elif d(description="다음").exists(timeout=1):
                    d(description="다음").click()
                    next_clicked = True
                
                time.sleep(0.8)
                # 아직 상태 선택 화면('새상품', '아주 좋은 상태', '약간의 사용감')으로 넘어가지 않았을 때만 하단 폴백 클릭 수행
                width, height = d.window_size()
                for _ in range(2):
                    if (d(textContains="새상품").exists or
                        d(textContains="아주 좋은 상태").exists or
                        d(textContains="약간의 사용감").exists or
                        d(textContains="선택완료").exists):
                        break
                    print("[Python] 실측 화면 잔류 감지 -> 하단 중앙 '다음' 좌표 폴백 클릭")
                    d.click(width // 2, height - 70)
                    time.sleep(0.6)

                # 상품 상태 선택
                raw_condition = data.get('condition', '').strip()
                condition_map = {
                    "새 상품(미사용)": "새상품",
                    "새상품": "새상품",
                    "사용감 없음": "아주 좋은 상태",
                    "사용감 적음": "약간의 사용감",
                    "사용감 많음": "사용감 있음",
                    "고장/파손 제품": "사용감 있음"
                }
                mapped_cond = condition_map.get(raw_condition, "약간의 사용감")
                print(f"[Python] 엑셀 상태 '{raw_condition}' -> 맵핑: [{mapped_cond}]")
                
                if d(textContains=mapped_cond).exists(timeout=2):
                    d(textContains=mapped_cond).click()
                else:
                    print(f"[Python] {mapped_cond} 버튼을 찾지 못해 기본값(약간의 사용감)으로 대체합니다.")
                    if d(textContains="약간의 사용감").exists(timeout=2):
                        d(textContains="약간의 사용감").click()

                time.sleep(0.5)
                print("[Python] 상태 선택완료 클릭 시도...")
                if d(text="선택완료").exists(timeout=2):
                    d(text="선택완료").click()
                elif d(textContains="선택완료").exists(timeout=1):
                    d(textContains="선택완료").click()
                elif d(textContains="완료").exists(timeout=1):
                    d(textContains="완료").click()
                    
            else:
                raise Exception("카테고리 진입 메뉴(카테고리 버튼)를 찾을 수 없습니다.")
            
        print("[Python] 사이즈 선택 완료, 다음 단계 진입")
            
        # 5단계: 실측 사이즈 입력창 (스킵)
        
        # 메인 화면 복귀 대기
        time.sleep(0.8)
        
        # 7단계: 가격 입력 및 무료배송 설정
        d.swipe(80, 1000, 80, 300) # 설명창 내부 스크롤을 피하기 위해 가장자리(X=80) 사용 (X=10은 뒤로가기 트리거 위험)
        time.sleep(0.5)
        
        print("[Python] 가격 설정 진입...")
        for _ in range(2):
            if d(text="가격").exists or d(description="가격").exists:
                break
            d.swipe(80, 950, 80, 350)
            time.sleep(0.5)

        if d(text="가격").exists or d(description="가격").exists:
            if d(text="가격").exists:
                d(text="가격").click()
            else:
                d(description="가격").click()
            time.sleep(0.8)
            
            price = data.get('price', 0)
            clean_price_str = str(price or '').strip()
            if not clean_price_str or int(_re.sub(r"[^0-9]", "", clean_price_str) or "0") <= 0:
                raise Exception(f"유효하지 않은 판매 가격입니다: {price}")
            if d(className="android.widget.EditText").exists:
                d(className="android.widget.EditText")[0].set_text(clean_price_str)
                print(f"[Python] 가격 {clean_price_str}원 입력 완료")
                time.sleep(0.5)
                d.press("enter")
                time.sleep(0.5)
            else:
                raise Exception("후르츠패밀리 가격 설정 화면에서 가격 입력창(EditText)을 찾을 수 없습니다.")
                
            if d(text="무료배송").exists:
                is_checked = False
                
                # 안전한 방식: 배송비 입력창(두 번째 EditText)이 비활성화 되어 있는지 체크
                edits = d(className="android.widget.EditText")
                if len(edits) >= 2:
                    # 두번째 입력창(제주/도서산간 배송비 등)이 disabled 라면 무료배송이 체크된 것
                    if not edits[1].info.get('enabled', True):
                        is_checked = True

                if not is_checked:
                    print("[Python] 무료배송 체크되어 있지 않아 체크를 시도합니다.")
                    bounds = d(text="무료배송").info['bounds']
                    click_x = bounds['left'] - 40
                    click_y = (bounds['top'] + bounds['bottom']) // 2
                    safe_shell(d, ld_port, f"input tap {click_x} {click_y}", timeout=10.0, retries=1)
                    time.sleep(0.5)
            else:
                width, height = d.window_size()
                safe_shell(d, ld_port, f"input tap {width // 2} {int(height * 0.3)}", timeout=10.0, retries=1)
                time.sleep(1)
            
            print("[Python] '완료' 버튼 클릭 시도 (adb input tap 사용)...")
            width, height = d.window_size()
            done_x, done_y = scale_xy(width, height, 360, 1192)
            if d(description="완료").exists(timeout=3):
                info = d(description="완료").info
                bounds = info['bounds']
                cx = (bounds['left'] + bounds['right']) // 2
                cy = (bounds['top'] + bounds['bottom']) // 2
                print(f"[Python] '완료' 버튼 발견! 좌표: ({cx}, {cy})")
                safe_shell(d, ld_port, f"input tap {cx} {cy}", timeout=10.0, retries=1)
            elif d(text="완료").exists(timeout=1):
                bounds = d(text="완료").info['bounds']
                cx = (bounds['left'] + bounds['right']) // 2
                cy = (bounds['top'] + bounds['bottom']) // 2
                safe_shell(d, ld_port, f"input tap {cx} {cy}", timeout=10.0, retries=1)
            else:
                print(f"[Python] '완료' 버튼 못 찾음, 비율 좌표 ({done_x}, {done_y}) 사용")
                safe_shell(d, ld_port, f"input tap {done_x} {done_y}", timeout=10.0, retries=1)

            time.sleep(1.6)
            if d(description="완료").exists or d(text="완료").exists:
                print("[Python] [WARN] 아직 가격 화면! 재시도...")
                safe_shell(d, ld_port, f"input tap {done_x} {done_y}", timeout=10.0, retries=1)
                time.sleep(1.5)
            print("[Python] 가격 설정 완료!")
        else:
            raise Exception("후르츠패밀리 등록 화면에서 '가격' 설정 메뉴를 찾을 수 없어 업로드를 중단합니다.")
            
        # 8단계: 최종 상품 등록 (메인 화면에서)
        print("[Python] 모든 정보 입력 완료, 최종 상품 등록을 위해 스크롤을 맨 밑으로 내립니다.")
        width, height = d.window_size()
        # 주의: X=10은 안드로이드 좌측 엣지 '뒤로가기' 제스처를 유발할 위험이 있으므로 안전한 X=80 사용
        d.swipe(80, int(height * 0.8), 80, int(height * 0.2))
        time.sleep(0.5)
        
        if d(description="상품 등록").exists(timeout=3):
            info = d(description="상품 등록").info
            bounds = info['bounds']
            cx = (bounds['left'] + bounds['right']) // 2
            cy = (bounds['top'] + bounds['bottom']) // 2
            print(f"[Python] '상품 등록' 버튼 발견! 좌표: ({cx}, {cy})")
            safe_shell(d, ld_port, f"input tap {cx} {cy}", timeout=10.0, retries=1)
            print("[Python] [OK] '상품 등록' 버튼 클릭 성공!")
        elif d(text="상품 등록").exists(timeout=2):
            info = d(text="상품 등록").info
            bounds = info['bounds']
            cx = (bounds['left'] + bounds['right']) // 2
            cy = (bounds['top'] + bounds['bottom']) // 2
            safe_shell(d, ld_port, f"input tap {cx} {cy}", timeout=10.0, retries=1)
            print("[Python] [OK] '상품 등록' 버튼 클릭 성공! (text)")
        else:
            print("[Python] [WARN] '상품 등록' 버튼을 못 찾아 고정 좌표 클릭 시도...")
            safe_shell(d, ld_port, f"input tap {width // 2} {int(height * 0.93)}", timeout=10.0, retries=1)
            
        if d(description="상품 등록").exists or d(text="상품 등록").exists:
            print("[Python] [WARN] 여전히 상품 등록 화면입니다. 재시도...")
            safe_shell(d, ld_port, f"input tap {width // 2} {int(height * 0.88)}", timeout=10.0, retries=1)
            print("[Python] [OK] 상품 등록 화면에서 벗어남 - 등록 성공으로 판단!")
        
        real_pid = "f_dummy_" + prodCode
        
        # 9단계: 진짜 PID 추출 시도 (상세 페이지에서 공유 -> 링크 복사)
        print("[Python] 업로드 대기 중... 상세 페이지가 열릴 때까지 기다립니다 (최대 15초)")
        
        try:
            # 1. 상세 페이지 로딩 완료 확인 ('수정' 또는 '상단업' 버튼이 나타날 때까지 대기, 돌발 팝업 방어 병행)
            page_loaded = False
            for _ in range(18):
                snap_det = SnapshotUI.capture(d, ld_port)
                if dismiss_known_popups(d, ld_port, package_name, snap=snap_det):
                    time.sleep(0.7)
                    continue
                if snap_det.find_first("Instagram"):
                    print("[Python] Instagram 프로필 팝업 감지! 닫기 시도...")
                    d.press("back")
                    time.sleep(0.8)
                    if d(textContains="Instagram").exists():
                        width, height = d.window_size()
                        safe_tap(d, ld_port, int(width * 0.15), int(height * 0.15))
                        time.sleep(0.8)

                if snap_det.find_any(["수정", "상단업", "끌어올리기"], exact=True):
                    page_loaded = True
                    break
                time.sleep(0.9)

            if not page_loaded:
                print("[Python] [WARN] 상세 페이지 미진입 -> 상품 등록 버튼은 눌렸으므로 PID 2차 복구 신호를 포함해 반환합니다.")
                return {
                    "success": False,
                    "needsPidRecovery": True,
                    "prodCode": clean_prod_code,
                    "error": "상세 페이지 로딩 지연 (PID 추출 불가) - 재시도 요망",
                }

            print("[Python] 상세 페이지 진입 확인 완료! 상품코드 일치 확인 및 공유 버튼 정밀 타격을 시작합니다.")
            time.sleep(1.0)

            snap_header = SnapshotUI.capture(d, ld_port)
            if clean_prod_code and clean_prod_code != '0000':
                if f"no-{clean_prod_code}".lower() not in snap_header.xml_raw.lower():
                    print(f"[Python] [INFO] 첫 화면 XML에서 'No-{clean_prod_code}' 미노출 -> 공유 링크 실물 URL 검증으로 확정 진행")

            # 왜 클립보드를 먼저 비우는가: 공유 링크 복사 실패 시 직전 상품 URL이 오독되는 버그를 차단하기 위함입니다.
            try:
                d.set_clipboard("")
            except Exception:
                pass

            # 2. 공유 버튼 클릭 (1순위: XML 상단 우측 클릭 가능 아이콘 정밀 탐색 -> 2순위: 해상도 비례 좌표 폴백)
            width, height = d.window_size()
            share_success = False
            candidate_points = []

            for n in snap_header.nodes:
                if not n.bounds:
                    continue
                bx, by = n.bounds["cx"], n.bounds["cy"]
                # 상단 앱바 우측 공유 아이콘 영역 (가로 72% 이상, 세로 3%~15% 사이)
                if bx >= int(width * 0.72) and int(height * 0.03) <= by <= int(height * 0.15):
                    lbl_low = (n.desc + " " + n.res_id).lower()
                    if "share" in lbl_low or "공유" in lbl_low:
                        candidate_points.insert(0, (bx, by))
                    elif n.clickable or "ImageView" in n.cls or "ViewGroup" in n.cls:
                        candidate_points.append((bx, by))

            # 중복 제거 후 비율 기반 폴백 좌표 추가
            fallback_scaled = [
                scale_xy(width, height, 670, 100),
                scale_xy(width, height, 640, 120),
                scale_xy(width, height, 620, 100),
                scale_xy(width, height, 660, 140),
            ]
            hit_points = []
            for pt in candidate_points + fallback_scaled:
                if all(abs(pt[0] - ex[0]) > 14 or abs(pt[1] - ex[1]) > 14 for ex in hit_points):
                    hit_points.append(pt)

            for px, py in hit_points[:6]:
                print(f"[Python] 공유 버튼 타격 시도 (X:{px}, Y:{py})")
                safe_tap(d, ld_port, px, py)

                if d(text="링크 복사").exists(timeout=2.2):
                    d(text="링크 복사").click()
                    print("[Python] '링크 복사' 클릭 완료. 클립보드 분석 중...")
                    share_success = True
                    time.sleep(1.2)
                    break

            if share_success:
                try:
                    clipboard_text = d.clipboard
                except Exception as e:
                    print(f"[Python] uiautomator2 클립보드 읽기 실패, PC 클립보드 폴백 시도: {str(e)}")
                    try:
                        import tkinter as tk
                        r = tk.Tk()
                        r.withdraw()
                        clipboard_text = r.clipboard_get()
                        r.destroy()
                    except Exception:
                        clipboard_text = ""
                if clipboard_text:
                    print(f"[Python] 클립보드 내용: {clipboard_text}")
                    parts = clipboard_text.rstrip('/').split('/')
                    if len(parts) > 0 and "fruitsfamily" in clipboard_text.lower():
                        extracted_id = parts[-1].split('?')[0].strip()
                        if len(extracted_id) >= 2 and extracted_id.lower() not in ("product", "fruitsfamily.com"):
                            real_pid = "f_" + extracted_id
                            print(f"[Python] [SUCCESS] 진짜 PID 추출 성공: {real_pid}")
            else:
                print("[Python] [WARN] 우측 상단 타격 후 '링크 복사' 바텀시트가 열리지 않았습니다.")

        except Exception as ex:
            print(f"[Python] PID 추출 중 에러 발생 (무시됨): {ex}")

        if real_pid.startswith("f_dummy_"):
            print("[Python] [WARN] 앱 내 공유 링크 추출 실패 -> Electron 웹 내 상점 2차 PID 회수 플래그 반환")
            return {
                "success": False,
                "needsPidRecovery": True,
                "prodCode": clean_prod_code,
                "error": "PID 추출 실패 (공유 링크 미확인) - 재시도 요망",
            }
        
        return {"success": True, "pid": real_pid}
        
    except Exception as e:
        import traceback
        err_detail = traceback.format_exc()
        print(f"[Python] [ERROR] 에러 발생: {type(e).__name__}: {e}")
        print(f"[Python] [ERROR] Traceback:\n{err_detail}")
        return {"success": False, "error": f"업로드 실패: {type(e).__name__}: {str(e)}"}

if __name__ == '__main__':
    sys.stdin.reconfigure(encoding='utf-8')
    sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)
    input_data = sys.stdin.read()
    try:
        parsed_data = json.loads(input_data)
        result = upload_to_fruits(parsed_data)
        print("RESULT_JSON:" + json.dumps(result))
    except Exception as e:
        import traceback
        err_msg = traceback.format_exc()
        err_out = {"success": False, "error": f"Invalid input or run failure: {str(e)}\n\nTraceback:\n{err_msg}"}
        print("RESULT_JSON:" + json.dumps(err_out))
        with open("python_debug.log", "a", encoding="utf-8") as f:
            f.write(f"\n[{time.strftime('%Y-%m-%d %H:%M:%S')}] FATAL ERROR:\n{err_msg}\n")
