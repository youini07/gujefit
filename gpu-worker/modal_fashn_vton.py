"""
[gpu-worker/modal_fashn_vton.py]
구제핏(GUJEFIT) Track 1 — Modal 서버리스 GPU (FASHN VTON v1.5 · Apache 2.0) 착샷 추론 워커

왜 서버리스 GPU(Modal) 아키텍처로 설계했는가:
1) Google Colab은 브라우저 탭이 닫히거나 12시간이 지나면 런타임이 끊어져 운영 자동화에 취약하지만,
   Modal은 요청이 들어올 때만 L4 GPU를 자동 기동하고 3분(scaledown_window=180) 유휴 후 자동 종료되어
   미사용 시간 과금 $0 · 장당 약 5~15원의 초저비용으로 24시간 무중단 운영이 가능합니다.
2) 약 2GB의 FASHN VTON v1.5 가중치는 Modal 영구 볼륨(gujefit-fashn-vton-weights -> /weights)에
   최초 1회만 저장해 두어 이후 콜드 스타트 시 재다운로드 없이 즉시 파이프라인을 적재합니다.
3) 기존 밴드어드민 Colab 워커(bandadmin_fashn_vton_worker.ipynb)의 inspect.signature 기반
   TryOnPipeline 파라미터 자동 매핑을 그대로 유지해 상위 버전 호환성을 보장합니다.
4) FASHN VTON 기본 출력(~576x864)이 가로 900px 미만일 경우 PIL LANCZOS 2배 업스케일 +
   UnsharpMask(radius=1.2, percent=115, threshold=3) 후처리를 적용해 ~1152x1728 고화질 착샷을 제공합니다.
"""

from __future__ import annotations

import base64
import hmac
import inspect
import io
import os
import subprocess
import sys
import time
import traceback
from typing import Any

import modal

APP_NAME = "gujefit-fashn-vton"
WEIGHTS_VOLUME_NAME = "gujefit-fashn-vton-weights"
WEIGHTS_DIR = "/weights"
REPO_DIR = "/opt/fashn-vton-1.5"

app = modal.App(APP_NAME)

# 최초 1회 다운로드한 ~2GB 모델 가중치를 영구 보관하는 Modal 네트워크 볼륨
weights_vol = modal.Volume.from_name(WEIGHTS_VOLUME_NAME, create_if_missing=True)

# FASHN VTON v1.5 실행에 필요한 시스템 라이브러리·CUDA PyTorch·FastAPI 컨테이너 이미지
image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git", "libgl1", "libglib2.0-0")
    .pip_install(
        "torch",
        "torchvision",
        "fastapi[standard]",
        "requests",
        "pillow",
        "onnxruntime-gpu",
    )
    .run_commands(
        f"git clone https://github.com/fashn-AI/fashn-vton-1.5.git {REPO_DIR}",
        f"pip install --no-build-isolation -e {REPO_DIR}",
    )
)

# 로컬 PC에는 torch/fastapi/PIL 등이 설치되어 있지 않아도 `modal deploy`가 100% 성공하도록
# 컨테이너 런타임 내부에서만 무거운 라이브러리를 임포트합니다.
with image.imports():
    import requests
    import torch
    from fastapi import Request
    from fastapi.responses import JSONResponse
    from fashn_vton import TryOnPipeline
    from PIL import Image, ImageFilter, ImageOps

# ---------------------------------------------------------------------------
# 배포 실패 0%를 위한 Optional Secret 주입 분기
# - Modal은 존재하지 않는 Secret 이름을 @app.cls(secrets=[...])에 지정하면 deploy 자체가 실패합니다.
# - 따라서 아래 3가지 모드 중 환경에 맞게 자동 선택되도록 안전 분기합니다:
#   1) 기본 배포 (`modal deploy gpu-worker/modal_fashn_vton.py`): Secret 없이 즉시 배포 성공
#   2) 사전 생성된 Modal Secret 사용 (`GUJEFIT_USE_SECRET=1 modal deploy ...`): `gujefit-vton-secret` 연결
#   3) 배포 시 로컬 환경변수 직주입 (`VTON_WORKER_SECRET=... modal deploy ...`): from_dict로 즉시 주입
# ---------------------------------------------------------------------------
USE_MODAL_SECRET = os.environ.get("GUJEFIT_USE_SECRET", "0").strip() == "1"
INLINE_WORKER_SECRET = os.environ.get("VTON_WORKER_SECRET", "").strip()

CLASS_SECRETS: list[modal.Secret] = []
if USE_MODAL_SECRET:
    CLASS_SECRETS.append(modal.Secret.from_name("gujefit-vton-secret"))
elif INLINE_WORKER_SECRET:
    CLASS_SECRETS.append(modal.Secret.from_dict({"VTON_WORKER_SECRET": INLINE_WORKER_SECRET}))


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
        headers={"User-Agent": "GujefitModalVtonWorker/1.5"},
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


@app.cls(
    gpu="L4",
    image=image,
    volumes={WEIGHTS_DIR: weights_vol},
    secrets=CLASS_SECRETS,
    timeout=180,
    scaledown_window=180,
    enable_memory_snapshot=True,
)
class FashnVtonWorker:
    """
    L4 GPU 컨테이너에서 FASHN VTON v1.5 파이프라인을 메모리에 선로딩해 두고
    HTTP POST 요청마다 고속으로 가상 피팅을 수행하는 서버리스 클래스입니다.
    """

    @modal.enter()
    def load_pipeline(self) -> None:
        # 다른 컨테이너가 방금 가중치를 커밋했을 수 있으므로 볼륨 상태를 최신화합니다.
        try:
            weights_vol.reload()
        except Exception as vol_err:
            print(f"[GujefitVTON] 볼륨 reload 경고(무시하고 진행): {vol_err}")

        os.makedirs(WEIGHTS_DIR, exist_ok=True)
        model_file = os.path.join(WEIGHTS_DIR, "model.safetensors")

        # 최초 1회 실행 시에만 ~2GB 가중치를 다운로드하고 영구 볼륨에 커밋합니다.
        if not os.path.exists(model_file):
            print("[GujefitVTON] 최초 기동 감지 — FASHN VTON v1.5 모델 가중치를 다운로드합니다...")
            download_script = os.path.join(REPO_DIR, "scripts", "download_weights.py")
            subprocess.run(
                [sys.executable, download_script, "--weights-dir", WEIGHTS_DIR],
                check=True,
            )
            weights_vol.commit()
            print("[GujefitVTON] 모델 가중치 다운로드 및 영구 볼륨 커밋 완료.")
        else:
            print("[GujefitVTON] 영구 볼륨에 캐싱된 가중치를 즉시 재사용합니다.")

        self.gpu_name = (
            torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU"
        )
        print(f"[GujefitVTON] GPU 감지: {self.gpu_name} | TryOnPipeline 선로딩 시작...")
        self.pipeline = TryOnPipeline(weights_dir=WEIGHTS_DIR)
        # TryOnPipeline 버전별 인자명 차이(person_image vs person 등)를 런타임 시그니처로 자동 흡수합니다.
        self.sig_params = set(inspect.signature(self.pipeline.__call__).parameters.keys())
        print(
            f"[GujefitVTON] 파이프라인 준비 완료 | 지원 인자: {sorted(self.sig_params)}"
        )

    @modal.fastapi_endpoint(method="POST")
    def tryon(self, payload: dict[str, Any], request: Request) -> Any:
        """
        구제핏 Express 백엔드(serverlessVtonService.ts)에서 호출하는 VTON 합성 엔드포인트입니다.
        """
        # 1) 선택적 Bearer 시크릿 인증 검증 (VTON_WORKER_SECRET이 설정된 경우에만 강제)
        expected_secret = os.environ.get("VTON_WORKER_SECRET", "").strip()
        if expected_secret:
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

        if not isinstance(payload, dict):
            return JSONResponse(
                status_code=400,
                content={"success": False, "error": "유효한 JSON 요청 본문이 필요합니다."},
            )

        t0 = time.time()
        try:
            # 2) 베이스 모델 이미지 로드 (로컬 개발용 base64와 프로덕션 R2 URL 모두 지원)
            person_b64 = str(payload.get("personImageBase64") or "").strip()
            person_url = str(payload.get("personImageUrl") or "").strip()
            if person_b64:
                person_img = _decode_base64_rgb(person_b64)
            elif person_url:
                person_img = _fetch_url_rgb(person_url)
            else:
                return JSONResponse(
                    status_code=400,
                    content={
                        "success": False,
                        "error": "베이스 모델 이미지(personImageUrl 또는 personImageBase64)가 필요합니다.",
                    },
                )

            # 3) 신상품 의류 원본 이미지 로드
            garment_b64 = str(payload.get("garmentImageBase64") or "").strip()
            garment_url = str(payload.get("garmentImageUrl") or "").strip()
            if garment_b64:
                garment_img = _decode_base64_rgb(garment_b64)
            elif garment_url:
                garment_img = _fetch_url_rgb(garment_url)
            else:
                return JSONResponse(
                    status_code=400,
                    content={
                        "success": False,
                        "error": "의류 원본 이미지(garmentImageBase64)가 필요합니다.",
                    },
                )

            # 4) 추론 파라미터 정규화 및 안전 클램프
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
            upscale_2x = bool(payload.get("upscale2x", True))

            raw_seed = payload.get("seed")
            seed_val: int | None = None
            if raw_seed is not None and str(raw_seed).strip() != "":
                try:
                    seed_val = int(raw_seed)
                except (TypeError, ValueError):
                    seed_val = None

            # 5) TryOnPipeline 시그니처에 맞춘 파라미터 자동 매핑 (밴드어드민 워커 호환 유지)
            call_kwargs: dict[str, Any] = {"category": category}
            if "person_image" in self.sig_params:
                call_kwargs["person_image"] = person_img
                call_kwargs["garment_image"] = garment_img
            else:
                call_kwargs["person"] = person_img
                call_kwargs["garment"] = garment_img

            if "garment_photo_type" in self.sig_params:
                call_kwargs["garment_photo_type"] = garment_photo_type
            if "num_timesteps" in self.sig_params:
                call_kwargs["num_timesteps"] = num_timesteps
            if "guidance_scale" in self.sig_params:
                call_kwargs["guidance_scale"] = guidance_scale
            if "seed" in self.sig_params and seed_val is not None:
                call_kwargs["seed"] = seed_val

            # 6) 추론 실행 (inference_mode로 불필요한 autograd 메모리 점유 차단)
            with torch.inference_mode():
                out = self.pipeline(**call_kwargs)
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

            return {
                "success": True,
                "imageBase64": result_b64,
                "mimeType": "image/jpeg",
                "width": out_img.width,
                "height": out_img.height,
                "elapsedSec": elapsed_sec,
                "gpu": self.gpu_name,
            }
        except Exception as exc:
            traceback.print_exc()
            return JSONResponse(
                status_code=400,
                content={
                    "success": False,
                    "error": f"FASHN VTON 추론 처리 중 오류가 발생했습니다: {exc}",
                },
            )
        finally:
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
