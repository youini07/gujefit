"""
[gpu-worker/cloudrun/app.py]
구제핏(GUJEFIT) Track 1 — Google Cloud Run 서버리스 NVIDIA L4 GPU (FASHN VTON v1.5 · Apache 2.0) 착샷 추론 워커

왜 Cloud Run 서버리스 L4 GPU + FastAPI 구조로 설계했는가:
1) 요청이 없을 때는 Cloud Run이 인스턴스를 0개(--min-instances=0)로 완전 절전해 대기 비용 $0을 유지하고,
   요청이 들어오면 도커 이미지에 사전 내장된 /opt/fashn_weights(~2GB)를 외부 다운로드 없이 GPU VRAM으로 즉시 적재합니다.
2) 기존 Modal 워커(gpu-worker/modal_fashn_vton.py) 및 구제핏 백엔드(serverlessVtonService.ts)와
   입출력 JSON 계약 · Bearer 시크릿 인증 · EXIF 회전 보정 · 2배 Lanczos+Unsharp 업스케일링을 100% 동일하게 호환합니다.
3) Railway의 VTON_WORKER_URL에 루트 URL(https://...run.app)을 넣든 /tryon 경로를 넣든 동일하게 동작하도록
   POST / 와 POST /tryon 두 엔드포인트를 모두 같은 핸들러에 연결합니다.
4) 동기 GPU 추론을 별도 스레드풀(run_in_threadpool) + threading.Lock()으로 직렬 실행해
   추론 중에도 Cloud Run의 GET /health 헬스체크가 이벤트 루프 블로킹 없이 즉시 응답하도록 보장합니다.
"""

from __future__ import annotations

import base64
import ctypes
import glob
import hmac
import inspect
import io
import os
import site
import subprocess
import sys
import threading
import time
import traceback
from contextlib import asynccontextmanager
from typing import Any

import requests
import torch
from fastapi import FastAPI, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from PIL import Image, ImageEnhance, ImageFilter, ImageOps

SERVICE_NAME = "gujefit-vton-cloudrun"
WEIGHTS_DIR = (
    os.environ.get("FASHN_WEIGHTS_DIR", "/opt/fashn_weights").strip()
    or "/opt/fashn_weights"
)
REPO_DIR = (
    os.environ.get("FASHN_REPO_DIR", "/opt/fashn-vton-1.5").strip()
    or "/opt/fashn-vton-1.5"
)


class _VtonRuntimeState:
    """앱 수명 주기 동안 선로딩된 VTON 파이프라인 · 누끼 세션과 스레드 안전 락을 보관합니다."""

    def __init__(self) -> None:
        self.pipeline: Any = None
        self.sig_params: set[str] = set()
        self.gpu_name: str = "initializing"
        self.load_lock = threading.Lock()
        # GPU VRAM 초과(OOM)를 원천 차단하기 위해 VTON/누끼 추론 호출을 직렬화합니다.
        self.inference_lock = threading.Lock()
        # birefnet-general 누끼(배경제거) 세션 지연 초기화 상태 및 락
        self.nukki_session: Any = None
        self.nukki_lock = threading.Lock()
        self.nukki_engine: str = "uninitialized"
        self.nukki_providers: list[str] = []
        self.nukki_cuda_warning: str = ""
        self.cuda_libs_preloaded: bool = False


_state = _VtonRuntimeState()


def _ensure_weights_present() -> None:
    """
    컨테이너 이미지에 내장된 가중치(/opt/fashn_weights/model.safetensors)를 확인합니다.
    로컬 테스트 등 가중치가 누락된 예외 환경에서만 공식 다운로드 스크립트로 안전 폴백합니다.
    """
    os.makedirs(WEIGHTS_DIR, exist_ok=True)
    model_file = os.path.join(WEIGHTS_DIR, "model.safetensors")

    if os.path.exists(model_file):
        print(f"[GujefitVTON] 내장 가중치 확인 완료(외부 다운로드 0초): {WEIGHTS_DIR}")
        return

    print(
        f"[GujefitVTON] 가중치 미감지({model_file}) — 폴백 다운로드를 시작합니다..."
    )
    download_script = os.path.join(REPO_DIR, "scripts", "download_weights.py")
    if not os.path.exists(download_script):
        raise FileNotFoundError(
            f"가중치 파일({model_file})과 다운로드 스크립트({download_script})를 모두 찾을 수 없습니다."
        )

    subprocess.run(
        [sys.executable, download_script, "--weights-dir", WEIGHTS_DIR],
        check=True,
    )
    print(f"[GujefitVTON] 폴백 가중치 다운로드 완료: {WEIGHTS_DIR}")


def _load_pipeline() -> None:
    """FASHN VTON v1.5 TryOnPipeline을 GPU 메모리에 1회 선로딩하고 시그니처를 자동 매핑합니다."""
    if _state.pipeline is not None:
        return

    with _state.load_lock:
        if _state.pipeline is not None:
            return

        t0 = time.time()
        _ensure_weights_present()

        _state.gpu_name = (
            torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU"
        )
        print(
            f"[GujefitVTON] GPU 감지: {_state.gpu_name} | TryOnPipeline 선로딩 시작..."
        )

        # 컨테이너 내부 패키지를 로드 시점에 임포트해 로컬 문법 검증 및 부팅 로그 가독성을 확보합니다.
        from fashn_vton import TryOnPipeline

        pipeline = TryOnPipeline(weights_dir=WEIGHTS_DIR)
        # TryOnPipeline 버전별 인자명 차이(person_image vs person 등)를 런타임 시그니처로 자동 흡수합니다.
        sig_params = set(inspect.signature(pipeline.__call__).parameters.keys())

        _state.sig_params = sig_params
        _state.pipeline = pipeline

        elapsed = round(time.time() - t0, 2)
        print(
            f"[GujefitVTON] 파이프라인 준비 완료 ({elapsed}s) | 지원 인자: {sorted(_state.sig_params)}"
        )


def _preload_nvidia_cuda_libs() -> None:
    """
    python:3.11-slim 컨테이너에서 onnxruntime-gpu가 PyTorch 내장 CUDA/cuDNN 공유 라이브러리(.so)를
    찾지 못해 CPUExecutionProvider로 조용히 폴백하는 문제를 방지하기 위해 사전에 전역 로드합니다.
    """
    if _state.cuda_libs_preloaded:
        return
    _state.cuda_libs_preloaded = True

    warnings: list[str] = []

    # 1) onnxruntime 공식 DLL/SO 선로드 API 우선 시도 (1.20+ 지원)
    try:
        import onnxruntime as ort

        preload_fn = getattr(ort, "preload_dlls", None)
        if callable(preload_fn):
            try:
                preload_fn(cuda=True, cudnn=True)
            except TypeError:
                preload_fn()
            print("[GujefitNukki] onnxruntime.preload_dlls() 호출 완료")
    except Exception as exc:
        warnings.append(f"preload_dlls:{exc}")

    # 2) site-packages/nvidia/*/lib 하위 핵심 .so를 의존성 순서대로 RTLD_GLOBAL 선로드
    preferred_subpkgs = [
        "nvjitlink",
        "cuda_runtime",
        "cublas",
        "cufft",
        "curand",
        "cusparse",
        "cusolver",
        "cuda_nvrtc",
        "cudnn",
    ]
    search_roots = list(dict.fromkeys([*site.getsitepackages(), "/usr/local/lib/python3.11/site-packages"]))
    loaded_count = 0
    seen_realpaths: set[str] = set()

    for subpkg in preferred_subpkgs:
        for root in search_roots:
            lib_dir = os.path.join(root, "nvidia", subpkg, "lib")
            if not os.path.isdir(lib_dir):
                continue
            for so_path in sorted(glob.glob(os.path.join(lib_dir, "*.so*"))):
                real = os.path.realpath(so_path)
                if real in seen_realpaths or not os.path.isfile(real):
                    continue
                seen_realpaths.add(real)
                try:
                    ctypes.CDLL(so_path, mode=ctypes.RTLD_GLOBAL)
                    loaded_count += 1
                except OSError:
                    # 일부 선택 라이브러리/심볼릭 링크 실패는 무시하고 다음 파일 진행
                    pass

    print(f"[GujefitNukki] NVIDIA CUDA/cuDNN 공유 라이브러리 선로드 완료: {loaded_count}개")
    if warnings:
        _state.nukki_cuda_warning = "; ".join(warnings)


def _get_nukki_session() -> Any:
    """
    birefnet-general 배경 제거(누끼) 세션을 최초 요청 시 1회 지연 초기화합니다.
    - ONNX Runtime이 L4 GPU(CUDAExecutionProvider)를 실제 사용 중인지 inner_session.get_providers()로 검증합니다.
    - CUDA 초기화에 실패하는 예외 환경에서도 CPUExecutionProvider로 안전 폴백합니다.
    """
    if _state.nukki_session is not None:
        return _state.nukki_session

    with _state.nukki_lock:
        if _state.nukki_session is not None:
            return _state.nukki_session

        t0 = time.time()
        _preload_nvidia_cuda_libs()

        import onnxruntime as ort
        from rembg import new_session

        use_cuda = torch.cuda.is_available()
        providers = (
            ["CUDAExecutionProvider", "CPUExecutionProvider"]
            if use_cuda
            else ["CPUExecutionProvider"]
        )
        try:
            session = new_session("birefnet-general", providers=providers)
        except Exception as cuda_exc:
            _state.nukki_cuda_warning = f"CUDA 세션 초기화 예외: {cuda_exc}"
            print(
                f"[GujefitNukki] CUDA 세션 초기화 실패, CPUExecutionProvider로 폴백합니다: {cuda_exc}"
            )
            session = new_session(
                "birefnet-general", providers=["CPUExecutionProvider"]
            )

        # onnxruntime이 조용히 CPU로 폴백했는지 실제 활성 프로바이더로 엄격히 판별
        inner_session = getattr(session, "inner_session", None)
        active_providers: list[str] = []
        if inner_session is not None and hasattr(inner_session, "get_providers"):
            try:
                active_providers = list(inner_session.get_providers())
            except Exception:
                active_providers = []

        cuda_active = "CUDAExecutionProvider" in active_providers
        _state.nukki_providers = active_providers
        _state.nukki_engine = (
            "birefnet-general-gpu" if cuda_active else "birefnet-general-cpu"
        )
        if use_cuda and not cuda_active:
            avail = []
            try:
                avail = list(ort.get_available_providers())
            except Exception:
                pass
            _state.nukki_cuda_warning = (
                f"CUDAExecutionProvider 미활성(실제={active_providers}, 가용={avail}, ort={getattr(ort, '__version__', '?')})"
            )
            print(f"[GujefitNukki] ⚠️ {_state.nukki_cuda_warning}")
        elif cuda_active:
            _state.nukki_cuda_warning = ""

        _state.nukki_session = session
        elapsed = round(time.time() - t0, 2)
        print(
            f"[GujefitNukki] birefnet-general 세션 준비 완료 ({elapsed}s) | engine={_state.nukki_engine} | providers={_state.nukki_providers}"
        )
        return _state.nukki_session


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """
    Cloud Run 컨테이너 기동 시점에 무거운 2GB FASHN VTON 가중치를 블로킹 선로딩하지 않고
    GPU 장치 이름만 경량 확인한 뒤 즉시 서버를 기동합니다.
    - `/nukki` 요청이 VTON 2GB 적재를 기다리지 않도록 콜드스타트를 단축합니다.
    - 2GB VTON 모델은 `/tryon` 첫 요청 시 `_run_tryon_sync()` 내부의 `_load_pipeline()`에서 지연 로딩됩니다.
    """
    _state.gpu_name = (
        torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU"
    )
    print(
        f"[GujefitVTON] 경량 기동 완료 (VTON 지연로딩 활성화) | GPU={_state.gpu_name}"
    )
    yield
    if torch.cuda.is_available():
        torch.cuda.empty_cache()


app = FastAPI(
    title="Gujefit Standard VTON Worker (Cloud Run L4)",
    version="1.5.0",
    lifespan=lifespan,
)


def _strip_data_url_prefix(raw_b64: str) -> str:
    """data:image/...;base64, 프리픽스가 포함된 문자열에서 순수 base64 페이로드만 추출합니다."""
    text = str(raw_b64 or "").strip()
    if "," in text and text.lower().startswith("data:image"):
        return text.split(",", 1)[1].strip()
    return text


def _decode_base64_rgb(raw_b64: str) -> Image.Image:
    """base64 이미지를 EXIF 회전 보정 후 RGB PIL Image로 디코딩합니다."""
    clean_b64 = _strip_data_url_prefix(raw_b64)
    if not clean_b64:
        raise ValueError("base64 이미지 데이터가 비어 있습니다.")
    img_bytes = base64.b64decode(clean_b64)
    img = Image.open(io.BytesIO(img_bytes))
    return ImageOps.exif_transpose(img).convert("RGB")


def _fetch_url_rgb(url: str) -> Image.Image:
    """외부 HTTPS URL(Cloudflare R2 등)에서 이미지를 다운로드해 EXIF 회전 보정 후 RGB로 변환합니다."""
    resp = requests.get(
        url,
        timeout=30,
        headers={"User-Agent": "GujefitCloudRunVtonWorker/1.5"},
    )
    resp.raise_for_status()
    img = Image.open(io.BytesIO(resp.content))
    return ImageOps.exif_transpose(img).convert("RGB")


def _clamp_int(value: Any, default: int, min_val: int, max_val: int) -> int:
    try:
        num = int(value)
    except (TypeError, ValueError):
        return default
    return max(min_val, min(max_val, num))


def _clamp_float(value: Any, default: float, min_val: float, max_val: float) -> float:
    try:
        num = float(value)
    except (TypeError, ValueError):
        return default
    return max(min_val, min(max_val, num))


def _parse_bool(value: Any, default: bool = True) -> bool:
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in ("false", "0", "no", "off"):
            return False
        if lowered in ("true", "1", "yes", "on"):
            return True
        return default
    return bool(value)


def _verify_bearer_secret(request: Request) -> JSONResponse | None:
    """
    VTON_WORKER_SECRET 환경변수가 설정된 경우 Authorization: Bearer 토큰을 상수 시간 비교로 검증합니다.
    Cloud Run 서비스 자체는 --allow-unauthenticated로 열어 두고 애플리케이션 레벨에서 구제핏 서버만 허용합니다.
    """
    expected_secret = os.environ.get("VTON_WORKER_SECRET", "").strip()
    if not expected_secret:
        return None

    auth_header = request.headers.get("authorization", "").strip()
    provided_token = ""
    if auth_header.lower().startswith("bearer "):
        provided_token = auth_header[7:].strip()

    if not provided_token or not hmac.compare_digest(provided_token, expected_secret):
        return JSONResponse(
            status_code=401,
            content={
                "success": False,
                "error": "워커 인증에 실패했습니다. Authorization Bearer 시크릿을 확인해 주세요.",
            },
        )
    return None


def _run_tryon_sync(payload: dict[str, Any]) -> tuple[int, dict[str, Any]]:
    """
    실제 이미지 디코딩 · FASHN VTON v1.5 GPU 추론 · 2배 업스케일링을 수행합니다.
    스레드풀 내부에서 실행되며 _state.inference_lock으로 GPU 동시 접근을 안전하게 직렬화합니다.
    """
    t0 = time.time()
    try:
        # 1) 베이스 모델 이미지 로드 (로컬 개발용 base64와 프로덕션 R2 HTTPS URL 모두 지원)
        person_b64 = str(payload.get("personImageBase64") or "").strip()
        person_url = str(payload.get("personImageUrl") or "").strip()
        if person_b64:
            person_img = _decode_base64_rgb(person_b64)
        elif person_url:
            person_img = _fetch_url_rgb(person_url)
        else:
            return (
                400,
                {
                    "success": False,
                    "error": "베이스 모델 이미지(personImageUrl 또는 personImageBase64)가 필요합니다.",
                },
            )

        # 2) 신상품 의류 원본 이미지 로드
        garment_b64 = str(payload.get("garmentImageBase64") or "").strip()
        garment_url = str(payload.get("garmentImageUrl") or "").strip()
        if garment_b64:
            garment_img = _decode_base64_rgb(garment_b64)
        elif garment_url:
            garment_img = _fetch_url_rgb(garment_url)
        else:
            return (
                400,
                {
                    "success": False,
                    "error": "의류 원본 이미지(garmentImageBase64 또는 garmentImageUrl)가 필요합니다.",
                },
            )

        # 3) 추론 파라미터 정규화 및 안전 클램프
        raw_category = str(payload.get("category") or "tops").strip().lower()
        category = (
            raw_category
            if raw_category in ("tops", "bottoms", "one-pieces")
            else "tops"
        )

        raw_photo_type = str(payload.get("garmentPhotoType") or "flat-lay").strip().lower()
        garment_photo_type = (
            raw_photo_type if raw_photo_type in ("flat-lay", "model") else "flat-lay"
        )

        num_timesteps = _clamp_int(payload.get("numTimesteps"), 30, 15, 60)
        guidance_scale = _clamp_float(payload.get("guidanceScale"), 1.5, 0.5, 5.0)
        upscale_2x = _parse_bool(payload.get("upscale2x"), True)

        raw_seed = payload.get("seed")
        seed_val: int | None = None
        if raw_seed is not None and str(raw_seed).strip() != "":
            try:
                seed_val = int(raw_seed)
            except (TypeError, ValueError):
                seed_val = None

        # 4) VTON 지연 로딩 보장: /tryon 첫 요청 시 GPU VRAM에 1회 적재
        if _state.pipeline is None:
            _load_pipeline()

        # 5) TryOnPipeline 시그니처에 맞춘 파라미터 자동 매핑
        call_kwargs: dict[str, Any] = {"category": category}
        if "person_image" in _state.sig_params:
            call_kwargs["person_image"] = person_img
            call_kwargs["garment_image"] = garment_img
        else:
            call_kwargs["person"] = person_img
            call_kwargs["garment"] = garment_img

        if "garment_photo_type" in _state.sig_params:
            call_kwargs["garment_photo_type"] = garment_photo_type
        if "num_timesteps" in _state.sig_params:
            call_kwargs["num_timesteps"] = num_timesteps
        if "guidance_scale" in _state.sig_params:
            call_kwargs["guidance_scale"] = guidance_scale
        if "seed" in _state.sig_params and seed_val is not None:
            call_kwargs["seed"] = seed_val

        # 6) GPU 추론 실행 (inference_lock + torch.inference_mode로 메모리·동시성 보호)
        with _state.inference_lock:
            try:
                with torch.inference_mode():
                    out = _state.pipeline(**call_kwargs)
            finally:
                if torch.cuda.is_available():
                    torch.cuda.empty_cache()

        out_img: Image.Image = (
            out.images[0] if hasattr(out, "images") else out
        ).convert("RGB")

        # 7) 오픈마켓 썸네일 선명도 보강: 가로폭 900px 미만이면 2배 LANCZOS 업스케일 + 언샤프 마스크
        if upscale_2x and out_img.width < 900:
            target_size = (out_img.width * 2, out_img.height * 2)
            out_img = out_img.resize(target_size, Image.Resampling.LANCZOS)
            out_img = out_img.filter(
                ImageFilter.UnsharpMask(radius=1.2, percent=115, threshold=3)
            )

        buf = io.BytesIO()
        out_img.save(buf, format="JPEG", quality=93, optimize=True)
        result_b64 = base64.b64encode(buf.getvalue()).decode("utf-8")
        elapsed_sec = round(time.time() - t0, 2)

        return (
            200,
            {
                "success": True,
                "imageBase64": result_b64,
                "mimeType": "image/jpeg",
                "width": out_img.width,
                "height": out_img.height,
                "elapsedSec": elapsed_sec,
                "gpu": _state.gpu_name,
            },
        )
    except Exception as exc:
        traceback.print_exc()
        return (
            400,
            {
                "success": False,
                "error": f"FASHN VTON 추론 처리 중 오류가 발생했습니다: {exc}",
            },
        )


def _parse_hex_rgb(
    raw_hex: Any, default: tuple[int, int, int] = (255, 255, 255)
) -> tuple[int, int, int]:
    """#FFFFFF / #FFF 형식의 HEX 배경색 문자열을 RGB 튜플로 안전하게 변환합니다."""
    text = str(raw_hex or "").strip().lstrip("#")
    if len(text) == 3:
        text = "".join(ch * 2 for ch in text)
    if len(text) != 6:
        return default
    try:
        return (int(text[0:2], 16), int(text[2:4], 16), int(text[4:6], 16))
    except ValueError:
        return default


def _run_nukki_sync(payload: dict[str, Any]) -> tuple[int, dict[str, Any]]:
    """
    밴드어드민 최상급 누끼 파이프라인(birefnet-general + post_process_mask + 다림질 SMOOTH + 명암 1.15x + 920×1240 꽉 찬 3:4 배치)을
    스레드풀 내부에서 실행하며, _state.inference_lock으로 VTON과 GPU VRAM 동시 충돌을 원천 차단합니다.
    """
    t0 = time.time()
    try:
        # 1) 입력 이미지 디코딩 (EXIF 회전 보정 후 RGB 로드 + 1280px 고속 리사이즈)
        img_b64 = str(payload.get("imageBase64") or payload.get("dataUrl") or "").strip()
        img_url = str(payload.get("imageUrl") or "").strip()
        if img_b64:
            main_img = _decode_base64_rgb(img_b64)
        elif img_url:
            main_img = _fetch_url_rgb(img_url)
        else:
            return (
                400,
                {
                    "success": False,
                    "error": "배경을 제거할 이미지(imageBase64 또는 imageUrl)가 필요합니다.",
                },
            )

        main_img.thumbnail((1280, 1280), Image.Resampling.LANCZOS)

        # 2) birefnet-general GPU 추론 (VTON과 동일 inference_lock으로 직렬화해 VRAM OOM 차단)
        from rembg import remove

        with _state.inference_lock:
            try:
                session = _get_nukki_session()
                nukki_img = remove(main_img, session=session, post_process_mask=True)
            finally:
                if torch.cuda.is_available():
                    torch.cuda.empty_cache()

        # 3) 알파 채널을 보존한 상태로 RGB에만 다림질(SMOOTH) + 명암(1.15x) 보정 적용
        nukki_rgba = nukki_img.convert("RGBA")
        rgb = nukki_rgba.convert("RGB")
        alpha = nukki_rgba.split()[3]
        rgb = rgb.filter(ImageFilter.SMOOTH)
        rgb = ImageEnhance.Contrast(rgb).enhance(1.15)
        nukki_rgba = Image.merge("RGBA", (*rgb.split(), alpha))

        # 4) 알파 > 18 마스크 기준 타이트 크롭 (미세 잔여 투명 여백 제거)
        bbox = alpha.point(lambda a: 255 if a > 18 else 0).getbbox()
        if bbox:
            nukki_rgba = nukki_rgba.crop(bbox)

        # 5) 배경색 파싱 + 960×1280 캔버스에 920×1240 (96% 꽉 채움) LANCZOS 정중앙 배치
        bg_rgb = _parse_hex_rgb(payload.get("bgColorHex"), (255, 255, 255))
        canvas_w, canvas_h = 960, 1280
        target_w, target_h = 920, 1240

        crop_w, crop_h = nukki_rgba.size
        scale = min(target_w / max(1, crop_w), target_h / max(1, crop_h))
        draw_w = max(1, round(crop_w * scale))
        draw_h = max(1, round(crop_h * scale))

        resized_fg = nukki_rgba.resize((draw_w, draw_h), Image.Resampling.LANCZOS)
        paste_x = (canvas_w - draw_w) // 2
        paste_y = (canvas_h - draw_h) // 2

        canvas = Image.new("RGB", (canvas_w, canvas_h), bg_rgb)
        canvas.paste(resized_fg, (paste_x, paste_y), mask=resized_fg.split()[3])

        # 6) 고화질 JPEG(quality=95) base64 인코딩 및 응답 반환
        buf = io.BytesIO()
        canvas.save(buf, format="JPEG", quality=95, optimize=True)
        result_b64 = base64.b64encode(buf.getvalue()).decode("utf-8")
        elapsed_sec = round(time.time() - t0, 2)

        return (
            200,
            {
                "success": True,
                "imageBase64": result_b64,
                "mimeType": "image/jpeg",
                "width": canvas_w,
                "height": canvas_h,
                "elapsedSec": elapsed_sec,
                "engine": _state.nukki_engine,
                "gpu": _state.gpu_name,
            },
        )
    except ValueError as val_exc:
        return (
            400,
            {
                "success": False,
                "error": f"누끼 입력 이미지 처리 오류: {val_exc}",
            },
        )
    except Exception as exc:
        traceback.print_exc()
        return (
            500,
            {
                "success": False,
                "error": f"birefnet-general GPU 누끼 처리 중 오류가 발생했습니다: {exc}",
            },
        )


@app.get("/health")
@app.get("/")
async def health_check(request: Request) -> dict[str, Any]:
    """
    Google Cloud Run Startup/Liveness 헬스체크 및 브라우저 상태 확인용 엔드포인트입니다.
    - `?warmup_nukki=1`을 전달하면 birefnet-general 세션을 즉시 로드해 실제 CUDAExecutionProvider 활성 여부를 검증합니다.
    """
    warmup_flag = str(request.query_params.get("warmup_nukki") or "").strip().lower()
    if warmup_flag in ("1", "true", "yes"):
        await run_in_threadpool(_get_nukki_session)

    return {
        "ok": True,
        "service": SERVICE_NAME,
        "gpu": _state.gpu_name,
        "vtonLazyLoad": True,
        "pipelineLoaded": bool(_state.pipeline is not None),
        "nukkiModel": "birefnet-general",
        "nukkiLoaded": bool(_state.nukki_session is not None),
        "nukkiEngine": _state.nukki_engine,
        "nukkiProviders": _state.nukki_providers,
        "nukkiCudaWarning": _state.nukki_cuda_warning or None,
    }


@app.post("/")
@app.post("/tryon")
async def tryon_endpoint(request: Request) -> JSONResponse:
    """
    구제핏 Express 백엔드(serverlessVtonService.ts)에서 호출하는 Track 1 VTON 합성 엔드포인트입니다.
    VTON_WORKER_URL에 루트 경로(/) 또는 /tryon 중 어느 쪽을 설정해도 동일하게 처리됩니다.
    """
    auth_error = _verify_bearer_secret(request)
    if auth_error is not None:
        return auth_error

    try:
        payload = await request.json()
    except Exception:
        return JSONResponse(
            status_code=400,
            content={
                "success": False,
                "error": "유효한 JSON 요청 본문이 필요합니다.",
            },
        )

    if not isinstance(payload, dict):
        return JSONResponse(
            status_code=400,
            content={
                "success": False,
                "error": "유효한 JSON 요청 본문이 필요합니다.",
            },
        )

    status_code, body = await run_in_threadpool(_run_tryon_sync, payload)
    return JSONResponse(status_code=status_code, content=body)


@app.post("/nukki")
async def nukki_endpoint(request: Request) -> JSONResponse:
    """
    구제핏 Express 백엔드(serverlessNukkiService.ts)에서 호출하는 L4 GPU 최상급 배경 제거(누끼) 엔드포인트입니다.
    기존 VTON과 동일한 Bearer 시크릿 인증 및 GPU 직렬화 락을 공유합니다.
    """
    auth_error = _verify_bearer_secret(request)
    if auth_error is not None:
        return auth_error

    try:
        payload = await request.json()
    except Exception:
        return JSONResponse(
            status_code=400,
            content={
                "success": False,
                "error": "유효한 JSON 요청 본문이 필요합니다.",
            },
        )

    if not isinstance(payload, dict):
        return JSONResponse(
            status_code=400,
            content={
                "success": False,
                "error": "유효한 JSON 요청 본문이 필요합니다.",
            },
        )

    status_code, body = await run_in_threadpool(_run_nukki_sync, payload)
    return JSONResponse(status_code=status_code, content=body)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        app,
        host="0.0.0.0",
        port=int(os.environ.get("PORT", "8080")),
    )
