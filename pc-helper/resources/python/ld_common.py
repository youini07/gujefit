# -*- coding: utf-8 -*-
"""
[ld_common.py]
후르츠패밀리(com.fruitsfamily) 및 차란(com.userapp.charan) 등 LDPlayer 안드로이드 자동화 스크립트가
공통으로 사용하는 초고속 UI 스냅샷 파서 · 비례 스크롤 · 돌발 팝업 방어 · Play 스토어 자동 업데이트 ·
Gemini Vision 자가 치유(Self-Healing) 코어 모듈입니다.

설계 의도(Why):
1. 속도 및 정확도 혁신:
   - 매 요소마다 uiautomator2 개별 RPC 호출을 반복하면 수 초의 ADB 왕복 지연이 누적되므로,
     1회 XML 계층 덤프(Single-Dump)로 화면 전체 노드·좌표·모달을 메모리에 파싱하여 0.03초 내에 판별합니다.
   - 에뮬레이터 시스템 애니메이션 3종을 0배속으로 자동 튜닝하여 화면 전환 지연과 오클릭을 제거합니다.
   - 고정 거리 스와이프 대신 현재 좌표와 안전 목표 좌표의 차이(delta_y)만큼 드래그하여 지나침(Overshoot)을 막습니다.
2. 돌발 변수(신규 이벤트 팝업 & 오랜만에 켰을 때 앱 강제 업데이트) 유연 대처:
   - 무분별한 back 키 연타(앱 강제 종료 유발)를 금지하고, 안전한 닫기 문구/아이콘 타격 -> Play 스토어 자동 업데이트 ->
     미지 화면 시 Electron Gemini Vision AI 자문(3계층 방어막)으로 무중단 작업을 보장합니다.
"""
import json
import os
import re
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
import uiautomator2 as u2

BASE_WIDTH = 720.0
BASE_HEIGHT = 1280.0

# 이미 애니메이션 튜닝을 마친 포트 캐시 (매 호출마다 중복 shell 실행 방지)
_TUNED_PORTS = set()

# 동일 세션 내 Vision AI 과다 호출 방지 카운터 (최대 3회까지만 허용)
_VISION_CALL_COUNT = 0
_MAX_VISION_CALLS_PER_RUN = 3

PLAYSTORE_LOGIN_REQUIRED_PREFIX = "PLAYSTORE_LOGIN_REQUIRED:"


class DummyShellResponse:
    def __init__(self, output="", exit_code=-1):
        self.output = output
        self.exit_code = exit_code


def emit_orchestrator_event(event_type: str, payload: str = ""):
    """
    왜 표준 출력 이벤트 프로토콜을 사용하는가:
    Electron의 ldplayerOrchestrator.ts가 stdout 라인을 실시간 감시하므로,
    Play 스토어 앱 업데이트처럼 시간이 더 걸리는 상황에서 Watchdog 타임아웃을 동적으로 연장하거나
    사용자에게 진행 상황을 즉시 로그로 보여주기 위함입니다.
    """
    clean_payload = str(payload or "").replace("\r", " ").replace("\n", " ").strip()
    print(f"EVENT:{event_type}:{clean_payload}", flush=True)


def emit_user_log(message: str):
    """오픈마켓 업로드 화면의 실시간 로그창으로 안내 문구를 중계합니다."""
    emit_orchestrator_event("USER_LOG", message)


def safe_shell(d_obj, ld_port: int, cmd: str, timeout: float = 10.0, retries: int = 1, ignore_error: bool = False):
    """
    LDPlayer 콜드 부팅 직후 MediaProvider 바인더 경합이나 일시적 ADB 소켓 지연 시
    기본 60초 블로킹으로 전체 작업이 멈추는 현상을 방지합니다.
    """
    last_err = None
    cur_d = d_obj
    for attempt in range(retries + 1):
        try:
            return cur_d.shell(cmd, timeout=timeout)
        except Exception as e:
            last_err = e
            print(f"[LDCommon] [WARN] shell 타임아웃/예외 ({attempt + 1}/{retries + 1}): {cmd[:80]} -> {e}")
            if attempt < retries:
                cur_d = reconnect_u2(d_obj, ld_port)
    if ignore_error:
        return DummyShellResponse(output="", exit_code=-1)
    raise last_err


def configure_u2_fast_idle(d_obj):
    """
    왜 waitForIdleTimeout을 0으로 설정하는가:
    차란(Flutter)이나 후르츠패밀리의 로딩 스피너/배너 애니메이션이 재생 중일 때
    UIAutomator가 유휴 상태를 기다리느라 10초씩 멈추는 현상을 원천 제거하기 위함입니다.
    """
    try:
        d_obj.settings["wait_for_idle_timeout"] = 0
    except Exception:
        pass
    try:
        d_obj.jsonrpc.setConfigurator({"waitForIdleTimeout": 0, "waitForSelectorTimeout": 0})
    except Exception:
        pass


def reconnect_u2(d_obj, ld_port: int):
    """UiAutomation 접근성 바인더 끊김(SecurityException / DeadObjectException) 발생 시 세션을 즉시 복구합니다."""
    try:
        time.sleep(0.4)
        new_d = u2.connect(f"127.0.0.1:{ld_port}")
        new_d.implicitly_wait(8.0)
        configure_u2_fast_idle(new_d)
        if hasattr(d_obj, "__dict__") and hasattr(new_d, "__dict__"):
            d_obj.__dict__.update(new_d.__dict__)
        return new_d
    except Exception as conn_err:
        print(f"[LDCommon] [WARN] u2 재연결 실패: {conn_err}")
        return d_obj


def tune_emulator_for_speed(d_obj, ld_port: int):
    """
    부팅된 LDPlayer의 창/전환 애니메이션을 0배속으로 끄고 u2 고속 모드를 활성화합니다.
    - 왜 animator_duration_scale은 1.0으로 유지하는가:
      후르츠패밀리(React Native) 등 일부 앱의 스플래시 화면 해제 로직이 ValueAnimator 완료 콜백에 의존하여,
      animator_duration_scale을 0으로 두면 흰 스플래시 화면에서 멈추는 현상이 발생하기 때문입니다.
      창/화면 전환(window/transition)만 0으로 꺼도 모달 열림·닫힘 딜레이는 즉시 제거됩니다.
    """
    configure_u2_fast_idle(d_obj)
    if ld_port in _TUNED_PORTS:
        return
    tune_cmd = (
        "settings put global window_animation_scale 0.0; "
        "settings put global transition_animation_scale 0.0; "
        "settings put global animator_duration_scale 1.0"
    )
    safe_shell(d_obj, ld_port, tune_cmd, timeout=5.0, retries=0, ignore_error=True)
    _TUNED_PORTS.add(ld_port)


def get_display_size(d_obj) -> tuple[int, int]:
    """디바이스 현재 해상도를 안전하게 조회합니다 (기본 폴백 720x1280)."""
    try:
        w, h = d_obj.window_size()
        if w > 0 and h > 0:
            return int(w), int(h)
    except Exception:
        pass
    try:
        info = d_obj.info
        w = int(info.get("displayWidth") or 720)
        h = int(info.get("displayHeight") or 1280)
        return w, h
    except Exception:
        return 720, 1280


def scale_xy(w: int, h: int, x_720: float, y_1280: float) -> tuple[int, int]:
    """
    왜 비율 변환 헬퍼를 사용하는가:
    720x1280 기준으로 측정된 폴백 좌표를 1080x1920 등 다른 해상도의 LDPlayer에서도
    오차 없이 동일한 위치로 클릭할 수 있도록 자동 스케일링하기 위함입니다.
    """
    return int(round(w * (float(x_720) / BASE_WIDTH))), int(round(h * (float(y_1280) / BASE_HEIGHT)))


def safe_tap(d_obj, ld_port: int, x: int, y: int):
    """u2 click 예외 시 커널 레벨 adb input tap으로 즉시 폴백하는 안전 터치 함수입니다."""
    ix, iy = int(x), int(y)
    try:
        d_obj.click(ix, iy)
    except Exception as e:
        print(f"[LDCommon] [WARN] d.click({ix}, {iy}) 예외 -> adb input tap 폴백: {e}")
        safe_shell(d_obj, ld_port, f"input tap {ix} {iy}", timeout=8.0, retries=1, ignore_error=True)
        reconnect_u2(d_obj, ld_port)


def safe_drag_scroll(d_obj, ld_port: int, x1: int, y1: int, x2: int, y2: int, duration: float = 0.45):
    """
    왜 빠른 swipe 대신 일정 시간 이상의 drag/swipe를 사용하는가:
    빠른 스와이프는 관성 가속(Fling)을 발생시켜 목표 입력창이나 버튼을 화면 위로 훌쩍 지나쳐버리지만,
    0.45초 이상의 완만한 드래그는 손가락을 떼는 위치 인근에서 정지하므로 비례 이동이 정확히 먹힙니다.
    """
    ix1, iy1, ix2, iy2 = int(x1), int(y1), int(x2), int(y2)
    dur_ms = max(250, int(float(duration) * 1000))
    try:
        d_obj.swipe(ix1, iy1, ix2, iy2, duration=max(0.25, float(duration)))
    except Exception as e:
        print(f"[LDCommon] [WARN] d.swipe 예외 -> adb input swipe 폴백: {e}")
        safe_shell(d_obj, ld_port, f"input swipe {ix1} {iy1} {ix2} {iy2} {dur_ms}", timeout=8.0, retries=1, ignore_error=True)
        reconnect_u2(d_obj, ld_port)


def set_ime_safe(d_obj, enable: bool):
    """uiautomator2 신/구버전 모두 호환되는 FastInputIME 제어 헬퍼입니다."""
    try:
        if hasattr(d_obj, "set_input_ime"):
            d_obj.set_input_ime(enable)
        elif hasattr(d_obj, "set_fastinput_ime"):
            d_obj.set_fastinput_ime(enable)
    except Exception:
        pass


def safe_input_text(d_obj, ld_port: int, el_or_none, text: str = None, clear_first: bool = True) -> bool:
    """
    한글·특수문자·공백·줄바꿈이 포함된 텍스트를 깨짐이나 PC 호스트 클립보드 오염 없이 안전하게 입력합니다.
    - safe_input_text(d, port, el, "텍스트") 및 safe_input_text(d, port, "텍스트") 두 호출 형식을 모두 지원합니다.
    - 왜 adb shell input text를 절대 쓰지 않는가:
      안드로이드 기본 input text 명령어는 비ASCII(한글)와 특수문자에서 에러를 던지거나 글자가 누락되기 때문입니다.
    """
    if text is None and isinstance(el_or_none, str):
        text = el_or_none
        el_or_none = None
    clean_text = str(text or "")
    # 1순위: uiautomator2 FastInputIME 기반 set_text / send_keys
    try:
        set_ime_safe(d_obj, True)
        if el_or_none is not None and getattr(el_or_none, "exists", False):
            if clear_first:
                try:
                    el_or_none.clear_text()
                except Exception:
                    pass
            el_or_none.set_text(clean_text)
            return True
        else:
            if clear_first:
                try:
                    d_obj.clear_text()
                except Exception:
                    pass
            d_obj.send_keys(clean_text, clear=clear_first)
            return True
    except Exception as e:
        print(f"[LDCommon] [WARN] IME 텍스트 입력 예외 -> 안드로이드 내부 클립보드 붙여넣기 폴백: {e}")

    # 2순위: 안드로이드 내부 클립보드(PC 클립보드 비건드림) + KEYCODE_PASTE(279)
    try:
        if clear_first:
            safe_shell(d_obj, ld_port, "input keyevent 123", timeout=4.0, retries=0, ignore_error=True)
            # 길이에 비례해 기존 글자 삭제
            del_keys = " ".join(["67"] * 24)
            safe_shell(d_obj, ld_port, f"input keyevent {del_keys}", timeout=5.0, retries=0, ignore_error=True)
        d_obj.set_clipboard(clean_text)
        time.sleep(0.15)
        safe_shell(d_obj, ld_port, "input keyevent 279", timeout=5.0, retries=1, ignore_error=True)
        time.sleep(0.25)
        # 다음 작업에 잔류 텍스트가 남지 않도록 안드로이드 클립보드 정리
        try:
            d_obj.set_clipboard("")
        except Exception:
            pass
        return True
    except Exception as paste_err:
        print(f"[LDCommon] [ERROR] 클립보드 붙여넣기 폴백마저 실패: {paste_err}")
        # 순수 ASCII 영숫자(예: 가격 숫자, NO-1234)인 경우에 한해서만 최후 커널 입력 허용
        if re.match(r"^[A-Za-z0-9_.\-]+$", clean_text):
            safe_shell(d_obj, ld_port, f'input text "{clean_text}"', timeout=6.0, retries=0, ignore_error=True)
            return True
        return False
    finally:
        set_ime_safe(d_obj, False)


_BOUNDS_RE = re.compile(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]")


def parse_bounds_str(bounds_str: str):
    if not bounds_str:
        return None
    m = _BOUNDS_RE.search(bounds_str)
    if not m:
        return None
    left, top, right, bottom = int(m.group(1)), int(m.group(2)), int(m.group(3)), int(m.group(4))
    return {
        "left": left,
        "top": top,
        "right": right,
        "bottom": bottom,
        "width": max(0, right - left),
        "height": max(0, bottom - top),
        "cx": (left + right) // 2,
        "cy": (top + bottom) // 2,
    }


class SnapshotNode:
    """단일 XML 덤프에서 파싱된 개별 UI 노드 객체"""

    __slots__ = ("text", "desc", "res_id", "cls", "pkg", "clickable", "enabled", "selected", "bounds")

    def __init__(self, attrib: dict):
        self.text = (attrib.get("text") or "").strip()
        self.desc = (attrib.get("content-desc") or "").strip()
        self.res_id = (attrib.get("resource-id") or "").strip()
        self.cls = (attrib.get("class") or "").strip()
        self.pkg = (attrib.get("package") or "").strip()
        self.clickable = attrib.get("clickable") == "true"
        self.enabled = attrib.get("enabled") != "false"
        self.selected = attrib.get("selected") == "true"
        self.bounds = parse_bounds_str(attrib.get("bounds") or "")

    @property
    def label(self) -> str:
        return self.desc or self.text


class SnapshotUI:
    """
    1회 d.dump_hierarchy() 호출만으로 현재 화면의 모든 텍스트, 버튼, 입력창, 모달 여부를
    초고속 인메모리 탐색하는 스냅샷 엔진입니다.
    """

    def __init__(self, xml_raw: str):
        self.xml_raw = xml_raw or ""
        self.nodes: list[SnapshotNode] = []
        if not self.xml_raw:
            return
        try:
            root = ET.fromstring(self.xml_raw)
            for elem in root.iter():
                b = parse_bounds_str(elem.attrib.get("bounds") or "")
                if b and b["width"] > 0 and b["height"] > 0:
                    self.nodes.append(SnapshotNode(elem.attrib))
        except Exception as parse_err:
            print(f"[LDCommon] [WARN] XML 파싱 예외: {parse_err}")

    @classmethod
    def capture(cls, d_obj, ld_port: int):
        try:
            xml_str = d_obj.dump_hierarchy(compressed=False)
            return cls(xml_str)
        except Exception as e:
            print(f"[LDCommon] [WARN] dump_hierarchy 실패 -> 재연결 후 재시도: {e}")
            d_obj = reconnect_u2(d_obj, ld_port)
            try:
                return cls(d_obj.dump_hierarchy(compressed=False))
            except Exception:
                return cls("")

    def find_first(
        self,
        keyword: str,
        exact: bool = False,
        normalize_space: bool = False,
        cls_filter: str = "",
        clickable_only: bool = False,
        min_y: int = 0,
        max_y: int = 99999,
    ):
        if not keyword:
            return None
        kw = keyword.replace(" ", "").lower() if normalize_space else keyword.lower()
        for n in self.nodes:
            if not n.bounds:
                continue
            if n.bounds["cy"] < min_y or n.bounds["cy"] > max_y:
                continue
            if cls_filter and cls_filter not in n.cls:
                continue
            if clickable_only and not n.clickable:
                continue
            for val in (n.desc, n.text):
                if not val:
                    continue
                cmp_val = val.replace(" ", "").lower() if normalize_space else val.lower()
                if exact:
                    if cmp_val == kw:
                        return n
                else:
                    if kw in cmp_val:
                        return n
        return None

    def find_any(self, keywords: list[str], exact: bool = False):
        for kw in keywords:
            hit = self.find_first(kw, exact=exact)
            if hit:
                return hit
        return None

    def find_by_res_id(self, res_id_substr: str):
        needle = res_id_substr.lower()
        for n in self.nodes:
            if needle in n.res_id.lower() and n.bounds:
                return n
        return None

    def summarize(self, max_items: int = 6) -> str:
        seen = []
        for n in self.nodes:
            lbl = (n.desc or n.text).replace("\n", " ").strip()
            if len(lbl) >= 2 and lbl not in seen:
                seen.append(lbl[:40])
                if len(seen) >= max_items:
                    break
        return " / ".join(seen) if seen else "화면 텍스트 미감지"


def proportional_scroll_to_safe_zone(
    d_obj,
    ld_port: int,
    node_bounds: dict,
    w: int,
    h: int,
    safe_top_ratio: float = 0.18,
    safe_bottom_ratio: float = 0.60,
    target_y_ratio: float = 0.40,
    edge_x_ratio: float = 0.975,
) -> bool:
    """
    요소가 화면 하단(또는 상단) 안전 영역 바깥에 걸쳐 있을 때,
    현재 Y좌표와 목표 중앙 Y좌표의 정확한 픽셀 차이(delta_y)만큼만 비례 드래그하여 1회에 중앙 정렬합니다.
    """
    if not node_bounds:
        return False
    cy = node_bounds.get("cy", (node_bounds["top"] + node_bounds["bottom"]) // 2)
    safe_top = int(h * safe_top_ratio)
    safe_bottom = int(h * safe_bottom_ratio)

    if safe_top <= node_bounds["top"] and node_bounds["bottom"] <= safe_bottom:
        return False

    target_y = int(h * target_y_ratio)
    delta_y = cy - target_y
    if abs(delta_y) < int(h * 0.05):
        return False

    # 1회 최대 드래그 폭을 화면 높이의 52% 이내로 제한하여 안정적인 스크롤 보장
    max_drag = int(h * 0.52)
    clamped_delta = max(-max_drag, min(max_drag, delta_y))

    drag_x = int(w * edge_x_ratio)
    start_y = int(h * 0.68) if clamped_delta > 0 else int(h * 0.30)
    end_y = max(int(h * 0.14), min(int(h * 0.86), start_y - clamped_delta))

    safe_drag_scroll(d_obj, ld_port, drag_x, start_y, drag_x, end_y, duration=0.48)
    time.sleep(0.55)
    return True


def detect_app_update_prompt(snap: SnapshotUI) -> bool:
    """
    오랜만에 실행했을 때 차란/후르츠패밀리에 뜨는 앱 강제 업데이트 유도 팝업인지 판별합니다.
    - 주의: 일반 게시글 설명에 '업데이트' 단어가 있을 수 있으므로 반드시 업데이트 유도 문구 조합으로 엄격히 판별합니다.
    """
    strong_phrases = [
        "업데이트가 필요",
        "최신 버전으로 업데이트",
        "최신버전으로 업데이트",
        "업데이트 하러",
        "업데이트하러",
        "스토어로 이동",
        "플레이스토어로 이동",
        "필수 업데이트",
        "새로운 버전이 출시",
        "새 버전이 출시",
        "버전을 업데이트",
        "앱을 업데이트",
    ]
    if snap.find_any(strong_phrases, exact=False):
        return True

    # '업데이트' 단일 버튼과 '최신 버전' / '스토어' 문구가 동시에 떠 있는 모달인 경우
    has_update_btn = snap.find_first("업데이트", exact=True) is not None or snap.find_first("지금 업데이트") is not None
    has_version_ctx = snap.find_any(["최신 버전", "신규 버전", "Google Play", "플레이 스토어", "원활한 서비스 이용"]) is not None
    return bool(has_update_btn and has_version_ctx)


def ensure_app_up_to_date(d_obj, ld_port: int, app_pkg: str, app_label: str) -> bool:
    """
    앱 강제 업데이트 상황(모달 감지 또는 Play 스토어 리다이렉트) 발생 시,
    Google Play 스토어에서 자동으로 업데이트를 설치 완료한 뒤 원래 앱을 다시 띄워 작업을 이어갑니다.
    Play 스토어 로그인이 되어 있지 않다면 무한 대기하지 않고 즉시 명확한 안내 에러를 발생시킵니다.
    반환값: 업데이트를 수행하고 앱을 재실행했으면 True, 업데이트 불필요 상태면 False
    """
    try:
        fg_pkg = (d_obj.app_current() or {}).get("package", "")
    except Exception:
        fg_pkg = ""

    snap = SnapshotUI.capture(d_obj, ld_port)
    if fg_pkg != "com.android.vending" and not detect_app_update_prompt(snap):
        return False

    # Electron 러너의 Watchdog 타임아웃을 +210초 연장하고 UI 로그창에 즉시 안내
    emit_orchestrator_event("EXTEND_TIMEOUT", "210")
    emit_user_log(f"🔄 [{app_label}] 앱 신규 업데이트가 감지되었습니다! Google Play 스토어에서 자동 업데이트 후 작업을 이어갑니다...")
    print(f"[LDCommon] [{app_label}] 강제 업데이트 감지 -> Play 스토어(market://details?id={app_pkg}) 자동 진입...")

    # Play 스토어 앱 상세 화면으로 직접 이동
    safe_shell(
        d_obj,
        ld_port,
        f'am start -a android.intent.action.VIEW -d "market://details?id={app_pkg}" -p com.android.vending',
        timeout=10.0,
        retries=1,
        ignore_error=True,
    )
    time.sleep(3.5)

    w, h = get_display_size(d_obj)
    update_clicked = False
    install_started = False
    deadline = time.time() + 185.0
    last_log_ts = 0.0

    while time.time() < deadline:
        ps_snap = SnapshotUI.capture(d_obj, ld_port)

        # 1) Play 스토어 미로그인 상태 즉시 감지 (사용자 요청 반영: 로그인 풀림 예외 시 즉시 안내)
        login_node = ps_snap.find_any(
            ["로그인", "Sign in", "Google Play 로그인", "계정을 추가하여"],
            exact=False,
        )
        if login_node and ps_snap.find_any(["Google Play", "계정", "로그인하여", "Sign in"], exact=False):
            # 단, 앱 설명 본문이 아닌 실제 상단/중앙 버튼 영역인지 확인
            exact_sign_in = ps_snap.find_first("로그인", exact=True) or ps_snap.find_first("Sign in", exact=True)
            if exact_sign_in:
                msg = (
                    f"{PLAYSTORE_LOGIN_REQUIRED_PREFIX} {app_label} 앱 업데이트가 필요하지만 "
                    f"LDPlayer의 Google Play 스토어 로그인이 되어 있지 않습니다. "
                    f"LDPlayer에서 플레이스토어 로그인을 완료한 뒤 다시 실행해 주세요."
                )
                emit_user_log(f"⚠️ {msg.replace(PLAYSTORE_LOGIN_REQUIRED_PREFIX, '').strip()}")
                raise RuntimeError(msg)

        # Play 스토어 자체 약관/알림 팝업 방어
        dismiss_btn = ps_snap.find_any(["나중에", "괜찮습니다", "아니요", "Not now", "No thanks"], exact=True)
        if dismiss_btn and dismiss_btn.bounds:
            safe_tap(d_obj, ld_port, dismiss_btn.bounds["cx"], dismiss_btn.bounds["cy"])
            time.sleep(1.0)
            continue

        # 2) 아직 '업데이트' 버튼을 누르기 전이라면 찾아서 클릭
        if not update_clicked:
            upd_btn = (
                ps_snap.find_first("업데이트", exact=True)
                or ps_snap.find_first("Update", exact=True)
                or ps_snap.find_first("업데이트", exact=False, clickable_only=True, max_y=int(h * 0.70))
            )
            if upd_btn and upd_btn.bounds:
                print(f"[LDCommon] Play 스토어 '업데이트' 버튼 클릭: {upd_btn.bounds}")
                safe_tap(d_obj, ld_port, upd_btn.bounds["cx"], upd_btn.bounds["cy"])
                update_clicked = True
                install_started = True
                emit_user_log(f"⬇️ [{app_label}] Play 스토어 업데이트 다운로드 및 설치를 시작했습니다...")
                time.sleep(4.0)
                continue

            # 이미 최신 상태여서 '열기' 버튼만 있는 경우 바로 완료 처리
            open_only = ps_snap.find_first("열기", exact=True) or ps_snap.find_first("Open", exact=True)
            cancel_btn = ps_snap.find_first("취소", exact=True) or ps_snap.find_first("Cancel", exact=True)
            if open_only and not cancel_btn and not ps_snap.find_any(["설치 중", "다운로드", "대기 중", "Installing"]):
                print(f"[LDCommon] Play 스토어 확인 결과 이미 '열기' 가능 상태입니다.")
                break

        # 3) 업데이트 클릭 후 다운로드/설치 진행 감시
        else:
            is_busy = ps_snap.find_any(
                ["취소", "대기 중", "다운로드", "설치 중", "확인 중", "Pending", "Downloading", "Installing"],
                exact=False,
            )
            open_btn = ps_snap.find_first("열기", exact=True) or ps_snap.find_first("Open", exact=True)

            if open_btn and open_btn.enabled and not is_busy:
                emit_user_log(f"✅ [{app_label}] 최신 버전 자동 업데이트가 완료되었습니다! 원래 작업을 이어서 진행합니다.")
                print(f"[LDCommon] [{app_label}] 업데이트 완료 확인 ('열기' 버튼 활성화)!")
                break

            now = time.time()
            if now - last_log_ts >= 12.0:
                last_log_ts = now
                remain = int(max(0, deadline - now))
                emit_user_log(f"⏳ [{app_label}] 앱 업데이트 설치 중... (남은 최대 대기 {remain}초)")

        time.sleep(2.0)
    else:
        if install_started:
            raise RuntimeError(
                f"{app_label} 앱 자동 업데이트가 180초 내에 완료되지 않았습니다. "
                f"LDPlayer의 네트워크 상태나 Play 스토어 설치 진행 화면을 확인해 주세요."
            )

    # 업데이트 완료 후 대상 앱 깨끗하게 재시작
    d_obj.app_stop(app_pkg)
    time.sleep(1.8)
    safe_shell(
        d_obj,
        ld_port,
        f"monkey -p {app_pkg} -c android.intent.category.LAUNCHER 1",
        timeout=8.0,
        retries=1,
        ignore_error=True,
    )
    time.sleep(3.5)
    return True


def find_modal_close_icon_bounds(snap: SnapshotUI, w: int, h: int, app_pkg: str = "") -> dict | None:
    """
    후르츠패밀리 '판매된 상품을 구매자에게 보내주세요!' 모달이나 통이미지 공지 모달처럼
    닫기(X) 버튼에 text/content-desc가 전혀 없고 순수 SVG(com.horcrux.svg.SvgView) 또는 ImageView로만
    렌더링된 카드 우상단 닫기 버튼을 구조적으로 정밀 탐색합니다.

    - 왜 y 상한/하한(14%~58%)과 x 범위(64%~95%)를 제한하는가:
      상단 헤더(y < 14%)의 알림 벨·돋보기 아이콘이나 중앙 상품 썸네일 이미지를 모달 X 버튼으로 오인하는 것을
      원천 차단하고, 중앙 모달 카드의 우상단 모서리 닫기 아이콘(예: 720x1280 기준 [572,420][628,476])만 타격하기 위함입니다.
    """
    min_cx, max_cx = int(w * 0.64), int(w * 0.95)
    min_cy, max_cy = int(h * 0.14), int(h * 0.58)
    max_side = int(w * 0.16)

    # 1순위: SvgView / CircleView / PathView / ImageView 아이콘이 포함된 우상단 소형 정사각형 버튼 탐색
    icon_zones = []
    for n in snap.nodes:
        if not n.bounds:
            continue
        if app_pkg and n.pkg and n.pkg != app_pkg:
            continue
        b = n.bounds
        cls_low = n.cls.lower()
        if any(k in cls_low for k in ("svgview", "pathview", "circleview", "imageview")):
            if (
                min_cx <= b["cx"] <= max_cx
                and min_cy <= b["cy"] <= max_cy
                and 10 <= b["width"] <= max_side
                and 10 <= b["height"] <= max_side
            ):
                ratio = b["width"] / max(1.0, float(b["height"]))
                if 0.6 <= ratio <= 1.65:
                    icon_zones.append(b)

    if icon_zones:
        # 해당 아이콘을 감싸고 있는 clickable=True 무라벨 버튼 컨테이너가 있으면 중심 좌표를 우선 반환
        for iz in icon_zones:
            for n in snap.nodes:
                if not n.bounds or not n.clickable or n.label:
                    continue
                b = n.bounds
                if (
                    b["left"] <= iz["cx"] <= b["right"]
                    and b["top"] <= iz["cy"] <= b["bottom"]
                    and 20 <= b["width"] <= max_side
                    and 20 <= b["height"] <= max_side
                ):
                    return b
        return icon_zones[0]

    # 2순위: 전체 화면 딤(scrim) 오버레이 위에서 우상단에 위치한 무라벨 소형 정사각형 clickable 노드 탐색
    for n in snap.nodes:
        if not n.bounds or not n.clickable or n.label:
            continue
        if app_pkg and n.pkg and n.pkg != app_pkg:
            continue
        b = n.bounds
        if (
            min_cx <= b["cx"] <= max_cx
            and min_cy <= b["cy"] <= max_cy
            and 24 <= b["width"] <= max_side
            and 24 <= b["height"] <= max_side
        ):
            ratio = b["width"] / max(1.0, float(b["height"]))
            if 0.7 <= ratio <= 1.45:
                return b

    return None


def has_fullscreen_modal_scrim(snap: SnapshotUI, w: int, h: int, app_pkg: str = "") -> bool:
    """
    홈 화면 위에 전체 화면 딤(scrim) 레이어(clickable=True, text='', bounds≈전체화면)가 깔려 있고
    하단 메인 탭바('탐색'/'내 피드'/'마이차란')가 가려진 모달 오버레이 상태인지 판별합니다.
    """
    if snap.find_any(["탐색", "내 피드", "마이차란", "goToUploadButton"], exact=True) or snap.find_by_res_id("goToUploadButton"):
        return False
    for n in snap.nodes:
        if not n.bounds or not n.clickable or n.label:
            continue
        if app_pkg and n.pkg and n.pkg != app_pkg:
            continue
        b = n.bounds
        if b["width"] >= int(w * 0.95) and b["height"] >= int(h * 0.88):
            return True
    return False


def dismiss_known_popups(d_obj, ld_port: int, app_pkg: str, snap: SnapshotUI = None) -> bool:
    """
    돌발 이벤트 팝업 · 판매/발송 안내 모달 · 광고 배너 · 시스템 권한 요청을 안전하게 감지하여 닫습니다.
    - 왜 기존처럼 무조건 d.press('back')을 호출하지 않는가:
      단순 네트워크 로딩 지연 화면에서 back 키를 누르면 앱이 종료되거나 작성 중인 폼이 날아가기 때문입니다.
      실제 모달/팝업 시그니처 또는 딤 오버레이가 확인된 경우에만 정밀 타격합니다.
    """
    if snap is None:
        snap = SnapshotUI.capture(d_obj, ld_port)
    w, h = get_display_size(d_obj)

    # 1) 안드로이드 시스템 미디어/사진 접근 권한 팝업 -> 자동 허용 (갤러리 첨부 필수)
    for perm_allow in ["모두 허용", "앱 사용 중에만 허용", "항상 허용"]:
        p_node = snap.find_first(perm_allow, exact=True, cls_filter="Button")
        if p_node and p_node.bounds:
            print(f"[LDCommon] 시스템 권한 허용 팝업('{perm_allow}') 자동 수락")
            safe_tap(d_obj, ld_port, p_node.bounds["cx"], p_node.bounds["cy"])
            time.sleep(1.0)
            return True

    # 시스템 알림(Notification) 권한 팝업인 경우는 알림 폭주 방지를 위해 '허용 안함' 또는 '허용' 처리
    if snap.find_any(["알림을 보내도록 허용", "알림 권한"]):
        deny_or_allow = snap.find_any(["허용 안함", "허용 안 함", "허용"], exact=True)
        if deny_or_allow and deny_or_allow.bounds:
            safe_tap(d_obj, ld_port, deny_or_allow.bounds["cx"], deny_or_allow.bounds["cy"])
            time.sleep(0.8)
            return True

    # 2) App Links 열기 앱 선택 바텀시트 ('앱으로 열기' -> '항상' / '한 번만')
    if snap.find_any(["연결 프로그램", "열기 도구", " 기본 앱으로 "]):
        just_once = snap.find_any(["항상", "한 번만"], exact=True)
        if just_once and just_once.bounds:
            safe_tap(d_obj, ld_port, just_once.bounds["cx"], just_once.bounds["cy"])
            time.sleep(1.0)
            return True

    # 3) Braze 인앱 이벤트 웹뷰 팝업 (차란 등)
    braze_node = snap.find_by_res_id("com_braze_inappmessage")
    if braze_node:
        print("[LDCommon] Braze 이벤트 인앱 팝업 감지 -> 닫기 수행")
        close_btn = snap.find_by_res_id("com_braze_inappmessage_html_close_button") or snap.find_any(
            ["오늘 그만 보기", "닫기", "다시 보지 않기"]
        )
        if close_btn and close_btn.bounds:
            safe_tap(d_obj, ld_port, close_btn.bounds["cx"], close_btn.bounds["cy"])
        else:
            d_obj.press("back")
        time.sleep(1.0)
        return True

    # 4) 차란 성별 선택 유도 팝업 / 후르츠 Instagram 연동 유도 팝업
    if snap.find_first("성별을 선택해 주세요"):
        print("[LDCommon] '성별을 선택해 주세요' 팝업 감지 -> 닫기 수행")
        d_obj.press("back")
        time.sleep(0.9)
        snap_after = SnapshotUI.capture(d_obj, ld_port)
        if snap_after.find_first("성별을 선택해 주세요"):
            safe_tap(d_obj, ld_port, int(w * 0.90), int(h * 0.20))
            time.sleep(0.8)
        return True

    if snap.find_first("Instagram") and snap.find_any(["프로필", "연동", "공유"]):
        print("[LDCommon] Instagram 연동 유도 팝업 감지 -> 닫기 수행")
        close_node = snap.find_any(["닫기", "나중에", "다음에", "건너뛰기"], exact=False)
        if close_node and close_node.bounds:
            safe_tap(d_obj, ld_port, close_node.bounds["cx"], close_node.bounds["cy"])
        else:
            x_bounds = find_modal_close_icon_bounds(snap, w, h, app_pkg)
            if x_bounds:
                safe_tap(d_obj, ld_port, x_bounds["cx"], x_bounds["cy"])
            else:
                d_obj.press("back")
        time.sleep(0.9)
        return True

    is_in_upload_form = (
        snap.find_any(["AI 상품 등록", "상품 등록", "상품 수정", "작성완료"]) is not None
        or snap.find_by_res_id("uploadProductTitle") is not None
    )

    # 5) 후르츠패밀리 판매 완료 / 발송 독촉 / 운송장 등록 / 정산 / 후기 안내 모달 정밀 닫기
    # 주의: 하단 버튼이 '판매내역 확인'이므로 절대 '확인' 부분 일치나 '판매' 부분 일치를 누르면 안 되며,
    # 반드시 모달 우상단의 SVG 닫기(X) 아이콘(예: [572,420][628,476])을 찾아 클릭해야 합니다!
    if not is_in_upload_form:
        fruits_notice_hit = snap.find_any(
            [
                "판매된 상품",
                "판매한 상품",
                "보내주세요",
                "운송장을 꼭 등록",
                "판매내역 확인",
                "발송 기한",
                "정산이 완료",
                "후기를 남겨",
            ],
            exact=False,
        )
        if fruits_notice_hit:
            print(f"[LDCommon] 후르츠 거래/발송 안내 모달('{fruits_notice_hit.label[:24]}') 감지 -> 닫기(X) 실행")
            safe_close_txt = snap.find_any(["닫기", "나중에", "다음에", "오늘 하루 보지 않기"], exact=True)
            if safe_close_txt and safe_close_txt.bounds:
                safe_tap(d_obj, ld_port, safe_close_txt.bounds["cx"], safe_close_txt.bounds["cy"])
                time.sleep(0.9)
                return True

            x_bounds = find_modal_close_icon_bounds(snap, w, h, app_pkg)
            if x_bounds:
                print(f"[LDCommon] 모달 우상단 SVG 닫기(X) 아이콘 정밀 타격: ({x_bounds['cx']}, {x_bounds['cy']}) bounds={x_bounds}")
                safe_tap(d_obj, ld_port, x_bounds["cx"], x_bounds["cy"])
                time.sleep(0.9)
                return True

            # 만약 아이콘 탐색에 실패한 예외 레이아웃이라면 상단 딤 여백(모달 바깥) 터치 후 back 폴백
            print("[LDCommon] SVG 닫기 아이콘 미탐색 -> 모달 바깥 상단 딤 영역 터치로 닫기 시도")
            safe_tap(d_obj, ld_port, int(w * 0.50), int(h * 0.12))
            time.sleep(0.8)
            snap_check = SnapshotUI.capture(d_obj, ld_port)
            if snap_check.find_any(["보내주세요", "판매내역 확인"]):
                d_obj.press("back")
                time.sleep(0.8)
            return True

    # 6) 명시적이고 안전한 이벤트 배너/모달 닫기 문구 탐색
    safe_event_dismiss_phrases = [
        "오늘 하루 보지 않기",
        "오늘 하루 그만 보기",
        "오늘 그만 보기",
        "다시 보지 않기",
        "일주일 동안 보지 않기",
        "7일간 보지 않기",
        "다음에 하기",
        "나중에 하기",
        "나중에 볼게요",
        "건너뛰기",
        "이벤트 닫기",
        "광고 닫기",
    ]
    evt_btn = snap.find_any(safe_event_dismiss_phrases, exact=False)
    if evt_btn and evt_btn.bounds:
        print(f"[LDCommon] 돌발 이벤트 모달 문구('{evt_btn.label}') 감지 -> 클릭하여 닫기")
        safe_tap(d_obj, ld_port, evt_btn.bounds["cx"], evt_btn.bounds["cy"])
        time.sleep(0.9)
        return True

    # 7) '닫기' 정확 일치 버튼 또는 전체 딤 오버레이 위의 우상단 SVG 닫기(X) 버튼 처리
    if not is_in_upload_form:
        exact_close = snap.find_first("닫기", exact=True) or snap.find_first("close", exact=True)
        if exact_close and exact_close.bounds:
            if exact_close.bounds["width"] <= int(w * 0.55) and exact_close.bounds["height"] <= int(h * 0.12):
                print(f"[LDCommon] 모달 '닫기' 버튼 감지 -> 클릭 ({exact_close.bounds})")
                safe_tap(d_obj, ld_port, exact_close.bounds["cx"], exact_close.bounds["cy"])
                time.sleep(0.9)
                return True

        # 텍스트 없는 신규 통이미지 이벤트/공지 모달이 전체 화면 딤(scrim)과 함께 뜬 경우 우상단 X 아이콘 자동 타격
        if has_fullscreen_modal_scrim(snap, w, h, app_pkg):
            x_bounds = find_modal_close_icon_bounds(snap, w, h, app_pkg)
            if x_bounds:
                print(f"[LDCommon] 전체 딤 모달 오버레이 감지 -> 우상단 닫기(X) 아이콘 클릭 ({x_bounds['cx']}, {x_bounds['cy']})")
                safe_tap(d_obj, ld_port, x_bounds["cx"], x_bounds["cy"])
                time.sleep(0.9)
                return True

    return False


def request_vision_assist(d_obj, ld_port: int, app_pkg: str, app_label: str, goal_desc: str) -> dict:
    """
    기존 XML 규칙만으로 판단할 수 없는 미지의 상태(통이미지 이벤트 팝업, 캔버스 광고, 앱 업데이트 후 UI 변경)에
    직면했을 때 스크린샷 1장을 캡처하여 Electron의 Gemini Vision 엔진에 자문을 요청합니다.
    """
    global _VISION_CALL_COUNT
    if _VISION_CALL_COUNT >= _MAX_VISION_CALLS_PER_RUN:
        return {"handled": False, "reason": "vision_quota_reached"}

    _VISION_CALL_COUNT += 1
    req_id = f"vis_{int(time.time() * 1000)}_{os.getpid()}_{_VISION_CALL_COUNT}"
    tmp_dir = tempfile.gettempdir()
    shot_path = os.path.join(tmp_dir, f"{req_id}.png")
    res_path = os.path.join(tmp_dir, f"{req_id}.json")

    try:
        w, h = get_display_size(d_obj)
        d_obj.screenshot(shot_path)
        if not os.path.exists(shot_path):
            return {"handled": False, "reason": "screenshot_failed"}

        req_payload = {
            "id": req_id,
            "imagePath": shot_path,
            "responsePath": res_path,
            "appPkg": app_pkg,
            "appLabel": app_label,
            "goal": goal_desc,
            "width": w,
            "height": h,
        }
        emit_user_log(f"🧠 [{app_label}] 미확인 화면/팝업 감지 — Gemini Vision 엔진으로 화면 분석 및 자가 복구 시도 중...")
        print("VISION_ASSIST_REQ:" + json.dumps(req_payload, ensure_ascii=False), flush=True)

        # Electron이 Gemini Vision 판독 결과를 파일로 기록할 때까지 최대 14초 대기
        wait_deadline = time.time() + 14.0
        vision_res = None
        while time.time() < wait_deadline:
            if os.path.exists(res_path):
                time.sleep(0.08)
                try:
                    with open(res_path, "r", encoding="utf-8") as rf:
                        vision_res = json.load(rf)
                    break
                except Exception:
                    pass
            time.sleep(0.25)

        if not vision_res or not isinstance(vision_res, dict):
            print("[LDCommon] [WARN] Gemini Vision 응답 대기 타임아웃 또는 비활성 상태")
            return {"handled": False, "reason": "timeout_or_unavailable"}

        screen_type = str(vision_res.get("screenType") or "").upper()
        action = str(vision_res.get("action") or "NONE").upper()
        reason = str(vision_res.get("reason") or "")
        print(f"[LDCommon] [Gemini Vision 응답] type={screen_type}, action={action}, reason={reason}")

        if screen_type == "APP_UPDATE":
            ensure_app_up_to_date(d_obj, ld_port, app_pkg, app_label)
            return {"handled": True, "screenType": screen_type}

        if screen_type == "LOGIN_REQUIRED":
            raise RuntimeError(f"{app_label} 앱 로그인이 필요합니다 (AI 화면 감지: {reason}). LDPlayer에서 로그인 상태를 확인해 주세요.")

        if action == "TAP":
            tx = int(vision_res.get("x") or 0)
            ty = int(vision_res.get("y") or 0)
            if 5 <= tx <= w - 5 and 5 <= ty <= h - 5:
                emit_user_log(f"✨ [{app_label}] Gemini Vision 돌발 화면 복구 터치 실행 ({tx}, {ty}: {reason[:30]})")
                safe_tap(d_obj, ld_port, tx, ty)
                time.sleep(1.3)

                # [오클릭 안전 가드레일] 만약 광고 배너 본문이 눌려 크롬 등 외부 브라우저로 이탈했다면 즉시 원래 앱으로 복귀!
                try:
                    after_pkg = (d_obj.app_current() or {}).get("package", "")
                    if after_pkg and after_pkg not in (app_pkg, "com.android.vending", "com.google.android.permissioncontroller"):
                        print(f"[LDCommon] [GUARDRAIL] 외부 패키지({after_pkg}) 이탈 감지 -> 즉시 {app_pkg} 포그라운드 복귀!")
                        d_obj.app_start(app_pkg, stop=False)
                        time.sleep(1.2)
                except Exception:
                    pass
                return {"handled": True, "screenType": screen_type, "x": tx, "y": ty}

        elif action == "BACK":
            d_obj.press("back")
            time.sleep(1.0)
            return {"handled": True, "screenType": screen_type}

        return {"handled": False, "screenType": screen_type}
    finally:
        for fp in (shot_path, res_path):
            try:
                if os.path.exists(fp):
                    os.remove(fp)
            except Exception:
                pass


def guard_screen_obstacles(
    d_obj,
    ld_port: int,
    app_pkg: str,
    app_label: str,
    goal_desc: str = "",
    use_vision_if_stuck: bool = False,
) -> bool:
    """
    1단계(앱 강제 업데이트 체크) -> 2단계(알려진 돌발 이벤트/권한 팝업 닫기) ->
    3단계(필요시 Gemini Vision 자가 치유)를 순차 실행하는 통합 화면 보호기입니다.
    """
    if ensure_app_up_to_date(d_obj, ld_port, app_pkg, app_label):
        return True
    if dismiss_known_popups(d_obj, ld_port, app_pkg):
        return True
    if use_vision_if_stuck:
        v_res = request_vision_assist(d_obj, ld_port, app_pkg, app_label, goal_desc or f"{app_label} 기본 화면 진입")
        if v_res.get("handled"):
            return True
    return False


def open_fruits_product_detail_reliably(d_obj, ld_port: int, real_pid: str) -> dict:
    """
    사업자 웹 업로드 슬러그(5~6자리 Base36)와 앱 업로드 해시(8자리 OneLink) 모두에 대해,
    오랜만에 LDPlayer를 켰을 때 발생하는 '후르츠 앱 강제 업데이트', '돌발 이벤트 팝업',
    '크롬 브릿지/앱 열기 선택창' 변수를 모두 자동으로 돌파하여 상품 상세 화면에 진입합니다.
    """
    app_pkg = "com.fruitsfamily"
    app_label = "후르츠패밀리"
    tune_emulator_for_speed(d_obj, ld_port)

    d_obj.app_stop(app_pkg)
    time.sleep(1.5)

    if len(real_pid) <= 6:
        candidate_urls = [
            f"fruitsfamily://product/{real_pid}",
            f"https://fruitsfamily.com/product/{real_pid}",
        ]
    else:
        candidate_urls = [
            f"https://fruitsfamilyapp.onelink.me/Agm2/{real_pid}",
            f"fruitsfamily://product/{real_pid}",
        ]

    vision_tried = False
    for idx, url in enumerate(candidate_urls):
        print(f"[FruitsDetail] 딥링크 진입 시도 ({idx + 1}/{len(candidate_urls)}): {url}")
        safe_shell(
            d_obj,
            ld_port,
            f'am start -a android.intent.action.VIEW -d "{url}"',
            timeout=10.0,
            retries=1,
            ignore_error=True,
        )

        wait_sec = 16 if idx == 0 and len(candidate_urls) > 1 else 24
        deadline = time.time() + wait_sec

        while time.time() < deadline:
            # 1) 앱 강제 업데이트가 감지되면 Play 스토어 자동 업데이트 수행 후 현재 딥링크를 즉시 재호출!
            if ensure_app_up_to_date(d_obj, ld_port, app_pkg, app_label):
                print(f"[FruitsDetail] 앱 자동 업데이트 완료 -> 딥링크 재호출: {url}")
                safe_shell(
                    d_obj,
                    ld_port,
                    f'am start -a android.intent.action.VIEW -d "{url}"',
                    timeout=10.0,
                    retries=1,
                    ignore_error=True,
                )
                deadline = time.time() + 20
                time.sleep(1.5)
                continue

            snap = SnapshotUI.capture(d_obj, ld_port)

            # 2) 이미 삭제되었거나 존재하지 않는 상품인지 확인
            if snap.find_any(["존재하지 않는 상품", "삭제된 상품", "찾을 수 없는 상품", "상품이 존재하지 않"]):
                return {"loaded": False, "alreadyDeleted": True, "error": "이미 삭제되었거나 존재하지 않는 상품입니다."}

            # 3) 상세 화면 도착 확인 ('수정' / '상단업' / '끌어올리기' / '판매완료' 중 하나 노출)
            if snap.find_any(["수정", "상단업", "끌어올리기", "판매완료"], exact=True):
                # 상세 화면 위에 늦게 뜬 이벤트 팝업이 없는지 1회 추가 정리
                dismiss_known_popups(d_obj, ld_port, app_pkg, snap=snap)
                return {"loaded": True, "alreadyDeleted": False}

            # 4) 비로그인 상태 확인 (내 상품인데 '수정' 대신 '구매하기'만 뜨거나 로그인 유도창이 뜬 경우 방어)
            login_hit = snap.find_any(["카카오로 시작하기", "Apple로 시작하기", "휴대폰 번호로", "로그인하고"])
            if login_hit:
                return {
                    "loaded": False,
                    "error": f"LDPlayer 후르츠패밀리 앱 로그인이 되어 있지 않습니다 ('{login_hit.label}' 감지). 앱에서 로그인해 주세요.",
                }

            # 5) 크롬/웹뷰 브릿지 버튼 ('앱에서 보기', '앱에서 열기', '후르츠패밀리 앱으로 보기') 처리
            bridge_btn = snap.find_any(["앱에서 보기", "앱에서 열기", "앱으로 보기", "앱으로 열기"])
            if bridge_btn and bridge_btn.bounds:
                safe_tap(d_obj, ld_port, bridge_btn.bounds["cx"], bridge_btn.bounds["cy"])
                time.sleep(1.2)
                continue

            # 6) 알려진 돌발 이벤트/권한 팝업 닫기
            if dismiss_known_popups(d_obj, ld_port, app_pkg, snap=snap):
                time.sleep(0.8)
                continue

            # 7) 대기 시간이 절반 이상 지났는데도 미진입 상태면 1회 Gemini Vision 자가 복구 시도
            if not vision_tried and (deadline - time.time()) < 6.0:
                vision_tried = True
                v_res = request_vision_assist(
                    d_obj,
                    ld_port,
                    app_pkg,
                    app_label,
                    f"후르츠패밀리 상품 상세 화면({real_pid}) 진입 중 가로막는 팝업 닫기",
                )
                if v_res.get("handled"):
                    deadline += 8.0
                    continue

            time.sleep(0.85)

    snap_last = SnapshotUI.capture(d_obj, ld_port)
    if snap_last.find_any(["구매하기", "장바구니"]) and not snap_last.find_any(["수정", "상단업"]):
        return {
            "loaded": False,
            "error": "상품 상세 화면에는 진입했으나 판매자 본인 계정이 아닙니다. LDPlayer 후르츠 앱에 동일한 계정(사업자/일반)으로 로그인되어 있는지 확인해 주세요.",
        }

    return {
        "loaded": False,
        "error": f"상품 상세 페이지 진입 실패 (현재 화면: {snap_last.summarize()})",
    }


def matches_exact_prod_code_text(text: str, prod_code: str) -> bool:
    """
    텍스트 안에 '(No-상품코드)' 또는 독립된 'No-상품코드'가 정확히 일치하는지 판별합니다.
    - 왜 단순 문자열 포함('no-12' in text)을 쓰면 안 되는가:
      상품코드 '12'를 찾을 때 기존에 등록된 '(No-120)', '(No-12-A)' 카드까지 일치로 오판하여
      엉뚱한 상품을 삭제하거나 가격을 변경하는 사고가 발생하기 때문입니다.
    """
    clean_code = re.sub(r"^[#c_]+", "", str(prod_code or "").strip(), flags=re.IGNORECASE).strip()
    if not clean_code or not text:
        return False
    pattern = rf"(?:^|[\(\[\s])no-\s*{re.escape(clean_code)}(?=$|[\)\]\s,/|.\u3000]|[^0-9a-zA-Z_-])"
    return bool(re.search(pattern, str(text), flags=re.IGNORECASE))


def find_exact_charan_card_in_snapshot(snap: SnapshotUI, prod_code: str, w: int, h: int) -> dict:
    """
    차란 '직접 판매 관리' 화면 스냅샷에서 검색 입력창(EditText)과 루트 컨테이너를 제외하고,
    정확히 '(No-상품코드)'가 포함된 상품 카드의 bounds 및 우측 메뉴(⋮)·끌어올리기 좌표를 계산합니다.
    """
    clean_code = re.sub(r"^[#c_]+", "", str(prod_code or "").strip(), flags=re.IGNORECASE).strip()
    if not clean_code or not snap or not snap.nodes:
        return {"found": False}

    matched_candidates = []
    for n in snap.nodes:
        if not n.bounds:
            continue
        if "EditText" in (n.cls or ""):
            continue
        # 화면 전체를 덮는 최상위 루트 컨테이너는 개별 카드가 아니므로 제외
        if n.bounds["height"] > int(h * 0.72) and n.bounds["width"] > int(w * 0.90):
            continue
        if n.bounds["bottom"] < int(h * 0.24) or n.bounds["top"] > int(h * 0.92):
            continue
        for raw_val in (n.desc, n.text):
            if raw_val and matches_exact_prod_code_text(raw_val, clean_code):
                area = max(1, n.bounds["width"] * n.bounds["height"])
                matched_candidates.append((area, n))
                break

    if not matched_candidates:
        return {"found": False}

    # 가장 구체적인(면적이 가장 작은) 개별 카드 노드를 선택
    matched_candidates.sort(key=lambda item: item[0])
    card_node = matched_candidates[0][1]
    cb = card_node.bounds

    # 1) 해당 카드 영역 우측(x > 78%)에 위치한 점3개(⋮) 버튼 탐색
    dots_xy = None
    y_min = max(int(h * 0.24), cb["top"] - int(h * 0.05))
    y_max = min(int(h * 0.92), cb["bottom"] + int(h * 0.05))
    dots_candidates = []
    for n in snap.nodes:
        if not n.bounds or not n.clickable:
            continue
        if not ("Button" in n.cls or "ImageView" in n.cls):
            continue
        ib = n.bounds
        if ib["left"] > int(w * 0.78) and y_min <= ib["cy"] <= y_max:
            target_pref_y = cb["top"] + max(24, int(cb["height"] * 0.22))
            dots_candidates.append((abs(ib["cy"] - target_pref_y), ib["cx"], ib["cy"]))

    if dots_candidates:
        dots_candidates.sort(key=lambda item: item[0])
        dots_xy = (dots_candidates[0][1], dots_candidates[0][2])
    else:
        fallback_dots_x = int(w * (658.0 / 720.0))
        fallback_dots_y = min(cb["bottom"] - 16, cb["top"] + max(36, int(h * 0.048)))
        dots_xy = (fallback_dots_x, max(cb["top"] + 12, fallback_dots_y))

    # 2) 해당 카드 하단(또는 내부)의 '끌어올리기' 버튼 탐색
    bump_xy = None
    bump_y_max = min(int(h * 0.94), cb["bottom"] + int(h * 0.14))
    bump_candidates = []
    for n in snap.nodes:
        if not n.bounds:
            continue
        lbl = (n.desc or n.text or "").strip()
        if lbl == "끌어올리기" and (cb["top"] - 10) <= n.bounds["cy"] <= bump_y_max:
            bump_candidates.append((abs(n.bounds["top"] - cb["bottom"]), n.bounds["cx"], n.bounds["cy"]))

    if bump_candidates:
        bump_candidates.sort(key=lambda item: item[0])
        bump_xy = (bump_candidates[0][1], bump_candidates[0][2])
    else:
        bump_xy = (w // 2, min(int(h * 0.90), cb["bottom"] - max(24, int(h * 0.03))))

    return {
        "found": True,
        "cardBounds": cb,
        "dotsXY": dots_xy,
        "bumpXY": bump_xy,
        "label": (card_node.desc or card_node.text or "")[:80],
    }


def locate_exact_charan_card_with_scroll(d_obj, ld_port: int, prod_code: str, w: int, h: int, max_scrolls: int = 2) -> dict:
    """
    'NO-12' 검색 시 상단에 'NO-120' 등이 먼저 노출되어 실제 'NO-12' 카드가 아래쪽에 있을 수 있으므로,
    최대 max_scrolls회 스크롤하며 정확한 '(No-상품코드)' 카드를 찾습니다.
    """
    for attempt in range(max_scrolls + 1):
        snap = SnapshotUI.capture(d_obj, ld_port)
        hit = find_exact_charan_card_in_snapshot(snap, prod_code, w, h)
        if hit.get("found"):
            return hit
        if attempt < max_scrolls:
            drag_x = int(w * 0.975)
            safe_drag_scroll(d_obj, ld_port, drag_x, int(h * 0.74), drag_x, int(h * 0.34), duration=0.45)
            time.sleep(1.0)
    return {"found": False}


