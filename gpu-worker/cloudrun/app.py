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
import hmac
import inspect
import io
import os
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
from PIL import Image, ImageFilter, ImageOps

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
    """앱 수명 주기 동안 선로딩된 VTON 파이프라인과 스레드 안전 락을 보관합니다."""

    def __init__(self) -> None:
        self.pipeline: Any = None
        self.sig_params: set[str] = set()
        self.gpu_name: str = "initializing"
        self.load_lock = threading.Lock()
        # GPU VRAM 초과(OOM)를 원천 차단하기 위해 추론 호출을 직렬화합니다.
        self.inference_lock = threading.Lock()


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


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """
    Cloud Run 컨테이너 기동 시점에 가중치를 GPU로 선로딩합니다.
    선로딩이 끝난 뒤 Uvicorn이 요청 수신을 시작하므로 첫 사용자 요청 지연을 최소화합니다.
    """
    _load_pipeline()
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

        # 4) 예외적으로 lifespan 밖에서 호출된 경우에도 파이프라인이 준비되도록 보장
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


@app.get("/health")
@app.get("/")
async def health_check() -> dict[str, Any]:
    """Google Cloud Run Startup/Liveness 헬스체크 및 브라우저 상태 확인용 엔드포인트입니다."""
    return {
        "ok": True,
        "service": SERVICE_NAME,
        "gpu": _state.gpu_name,
        "pipelineLoaded": bool(_state.pipeline is not None),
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


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        app,
        host="0.0.0.0",
        port=int(os.environ.get("PORT", "8080")),
    )
