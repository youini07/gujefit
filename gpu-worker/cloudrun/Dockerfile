# [gpu-worker/cloudrun/Dockerfile]
# 구제핏(GUJEFIT) Track 1 — Google Cloud Run 서버리스 NVIDIA L4 GPU (FASHN VTON v1.5) 컨테이너 이미지
#
# 왜 빌드 시점에 ~2GB 모델 가중치를 이미지에 사전 내장하는가:
# - Cloud Run 서버리스(--min-instances=0)는 유휴 시 인스턴스를 0개로 완전 절전하므로,
#   런타임에 외부에서 가중치를 매번 받으면 콜드스타트가 2~3분으로 길어지고 네트워크 장애 위험이 생깁니다.
# - 이미지 빌드 단계에서 /opt/fashn_weights에 미리 구워두면 콜드스타트 시 외부 다운로드 0초로
#   L4 GPU VRAM에 즉시 적재되어 안정적으로 빠른 응답을 보장합니다.

FROM python:3.11-slim

ENV FASHN_WEIGHTS_DIR=/opt/fashn_weights \
    FASHN_REPO_DIR=/opt/fashn-vton-1.5 \
    PORT=8080 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

# OpenCV / Pillow / Git 실행에 필요한 최소 시스템 라이브러리 설치
RUN apt-get update && apt-get install -y --no-install-recommends \
    git \
    libgl1 \
    libglib2.0-0 \
    libgomp1 \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# --no-build-isolation 편집 모드 설치 안정성을 위해 빌드 도구 선설치
RUN pip install --no-cache-dir --upgrade pip setuptools wheel

# Google Cloud Run L4 GPU (CUDA 12.4 호환) PyTorch 설치
RUN pip install --no-cache-dir \
    torch \
    torchvision \
    --index-url https://download.pytorch.org/whl/cu124

# FastAPI 웹 서버 및 ONNX GPU (CUDA 12.x + cuDNN 9.x 매칭 1.22.0 고정) / 이미지 처리 라이브러리 설치
# - 1.32+ 최신 버전은 CUDA 13(libcublasLt.so.13)을 요구해 PyTorch cu124와 충돌하므로 1.22.0으로 버전 고정합니다.
RUN pip install --no-cache-dir \
    "onnxruntime-gpu==1.22.0" \
    fastapi \
    "uvicorn[standard]" \
    requests \
    pillow

# 공식 FASHN VTON v1.5 (Apache 2.0) 저장소 클론 및 패키지 설치
RUN git clone --depth 1 https://github.com/fashn-AI/fashn-vton-1.5.git /opt/fashn-vton-1.5 \
    && pip install --no-cache-dir --no-build-isolation -e /opt/fashn-vton-1.5

# 약 2GB 모델 가중치를 이미지에 사전 내장 (콜드스타트 외부 다운로드 0초)
RUN mkdir -p /opt/fashn_weights \
    && python /opt/fashn-vton-1.5/scripts/download_weights.py --weights-dir /opt/fashn_weights

# 배경 제거(누끼) 최상급 모델(rembg + birefnet-general) 설치
# - rembg 설치 과정에서 CPU용 onnxruntime이 덮어쓰이지 않도록 제거 후 CUDA 12.4 매칭 onnxruntime-gpu==1.22.0을 100% 보존합니다.
ENV U2NET_HOME=/opt/u2net
RUN pip install --no-cache-dir "rembg" \
    && (pip uninstall -y onnxruntime || true) \
    && pip install --no-cache-dir --force-reinstall --no-deps "onnxruntime-gpu==1.22.0"

# 약 973MB birefnet-general 가중치를 /opt/u2net에 사전 다운로드 내장 (콜드스타트 외부 다운로드 0초)
# - 빌드 머신에는 GPU가 없으므로 CPUExecutionProvider로 가중치 파일만 캐싱하고, 런타임 L4 GPU에서는 CUDAExecutionProvider로 기동합니다.
# - python:3.11-slim 환경에서 onnxruntime-gpu가 PyTorch 내장 CUDA/cuDNN(.so)을 찾지 못해 CPU로 조용히 폴백하는 현상을 원천 차단하기 위해
#   site-packages/nvidia/*/lib 경로를 /etc/ld.so.conf.d/nvidia-pip.conf에 등록하고 ldconfig 및 ldd 의존성 검증을 실행합니다.
RUN python -c "import glob, site; dirs = sorted(set(d for sp in site.getsitepackages() for d in glob.glob(sp + '/nvidia/*/lib'))); open('/etc/ld.so.conf.d/nvidia-pip.conf', 'w').write('\n'.join(dirs) + '\n'); print('[DockerBuild] registered nvidia lib dirs:', len(dirs), dirs)" \
    && ldconfig \
    && (ldd /usr/local/lib/python3.11/site-packages/onnxruntime/capi/libonnxruntime_providers_cuda.so || true) \
    && python -c "import onnxruntime as ort; print('[DockerBuild] onnxruntime:', ort.__version__, ort.get_available_providers())" \
    && mkdir -p /opt/u2net \
    && python -c "from rembg import new_session; new_session('birefnet-general', providers=['CPUExecutionProvider']); print('birefnet-general cached')"

# 앱 코드는 마지막에 복사해 코드만 수정할 때 무거운 가중치 레이어 캐시를 재사용
COPY app.py /app/app.py

EXPOSE 8080

# L4 GPU VRAM 안전성을 위해 단일 워커 프로세스(--workers 1)로 실행
CMD ["sh", "-c", "uvicorn app:app --host 0.0.0.0 --port ${PORT:-8080} --workers 1"]
