# 구제핏(GUJEFIT) Track 1 스탠다드 VTON — Google Cloud Run L4 GPU 3분 배포 가이드

내 PC에 파이썬·도커·CLI를 **아무것도 설치하지 않고**, 웹 브라우저의 **Google Cloud Console Cloud Shell (`>_`)**에 명령어를 복사·붙여넣기 한 번만 하면 NVIDIA L4 서버리스 GPU 워커(`FASHN VTON v1.5 · Apache 2.0`)가 바로 배포됩니다.

- **무중단 서버리스**: 요청이 들어올 때만 NVIDIA L4 GPU가 켜지고, 사용하지 않을 때는 인스턴스가 0개(`--min-instances=0`)로 완전 절전되어 **대기 요금이 0원**입니다.
- **초고속 콜드스타트**: 약 2GB 모델 가중치가 도커 이미지 안에 사전 내장되어 있어 기동 시 외부 다운로드 시간이 0초입니다.
- **철통 보안**: 서비스 엔드포인트는 구제핏 서버만 호출할 수 있도록 랜덤 **`VTON_WORKER_SECRET` (Bearer 토큰)**으로 보호됩니다.

---

## 1단계: Google Cloud Shell 열기

1. 브라우저에서 [Google Cloud Console (https://console.cloud.google.com)](https://console.cloud.google.com)에 접속합니다.
2. 상단 프로젝트 선택 드롭다운에서 **이미 결제가 연결된 Google Cloud 프로젝트**를 선택합니다.
3. 화면 우측 상단 툴바의 **`Cloud Shell 활성화 (>_)`** 아이콘을 클릭합니다.
4. 화면 하단에 검은색 터미널 창이 열리면 준비 완료입니다.

---

## 2단계: 한 번에 복붙해서 L4 GPU 워커 배포하기

아래 명령어 블록을 통째로 복사해 Cloud Shell에 붙여넣고 **Enter**를 누르세요.  
*(중간에 `Cloud Shell 승인` 팝업이 뜨면 **`승인(Authorize)`**을 눌러 주세요. 최초 이미지 빌드는 약 5~8분 정도 소요됩니다.)*

```bash
# 1) 최신 구제핏 Cloud Run 워커 소스 다운로드
rm -rf ~/gujefit-vton-deploy
git clone --depth 1 https://github.com/youini07/gujefit.git ~/gujefit-vton-deploy
cd ~/gujefit-vton-deploy/gpu-worker/cloudrun

# 2) Cloud Run / Cloud Build / Artifact Registry API 활성화 (최초 1회)
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com

# 3) 구제핏 서버 전용 랜덤 보안 시크릿 자동 생성
SECRET=$(openssl rand -hex 24)

# 4) 싱가포르(asia-southeast1) NVIDIA L4 GPU 서버리스 배포 (한국·태국 초저지연)
gcloud run deploy gujefit-vton \
  --source . \
  --region=asia-southeast1 \
  --gpu=1 \
  --gpu-type=nvidia-l4 \
  --no-gpu-zonal-redundancy \
  --cpu=4 \
  --memory=16Gi \
  --concurrency=1 \
  --min-instances=0 \
  --max-instances=3 \
  --timeout=180 \
  --allow-unauthenticated \
  --set-env-vars="VTON_WORKER_SECRET=$SECRET" \
  --quiet

# 5) 배포 완료 후 Railway에 넣을 주소와 시크릿 출력
SERVICE_URL=$(gcloud run services describe gujefit-vton --region=asia-southeast1 --format='value(status.url)')
echo "========================================================"
echo "VTON_WORKER_URL=${SERVICE_URL}"
echo "VTON_WORKER_SECRET=${SECRET}"
echo "========================================================"
```

> **참고 (리전 GPU 쿼터 오류가 날 경우 — `us-central1` 대체 배포)**  
> 만약 `asia-southeast1`에서 `Quota exceeded` 또는 GPU 할당량 부족 메시지가 나오면, 기본 GPU 쿼터가 가장 넉넉한 미국 중부(`us-central1`) 리전으로 아래 명령어를 실행해 주세요. (동작과 비용은 동일합니다.)
>
> ```bash
> cd ~/gujefit-vton-deploy/gpu-worker/cloudrun
> SECRET=$(openssl rand -hex 24)
> gcloud run deploy gujefit-vton \
>   --source . \
>   --region=us-central1 \
>   --gpu=1 \
>   --gpu-type=nvidia-l4 \
>   --no-gpu-zonal-redundancy \
>   --cpu=4 \
>   --memory=16Gi \
>   --concurrency=1 \
>   --min-instances=0 \
>   --max-instances=3 \
>   --timeout=180 \
>   --allow-unauthenticated \
>   --set-env-vars="VTON_WORKER_SECRET=$SECRET" \
>   --quiet
> SERVICE_URL=$(gcloud run services describe gujefit-vton --region=us-central1 --format='value(status.url)')
> echo "VTON_WORKER_URL=${SERVICE_URL}"
> echo "VTON_WORKER_SECRET=${SECRET}"
> ```

> **정상 작동 즉시 확인 (선택)**  
> 배포가 끝난 뒤 아래 명령어를 실행해 `"ok": true, "pipelineLoaded": true`가 출력되면 GPU 워커가 완벽히 준비된 상태입니다.
>
> ```bash
> curl -s "${SERVICE_URL}/health"
> ```

---

## 3단계: Railway (`gujefit-web`)에 연결하기

배포가 끝나면 터미널 맨 아래에 출력된 2줄(`VTON_WORKER_URL`, `VTON_WORKER_SECRET`)을 Railway에 등록하면 즉시 Track 1 스탠다드 VTON이 활성화됩니다.

### 방법 A. 가장 간편한 방법 (Antigravity 자동 등록)
출력된 아래 2줄을 그대로 복사해 **Antigravity 채팅창에 붙여넣어 주세요.** AI가 Railway `gujefit-web` 환경변수에 자동 등록하고 재배포·연동 확인까지 한 번에 처리해 드립니다.

```text
VTON_WORKER_URL=https://gujefit-vton-xxxxxxxxxx.a.run.app
VTON_WORKER_SECRET=여기에_출력된_48자리_랜덤_시크릿
```

### 방법 B. Railway 대시보드에서 직접 등록
1. [Railway 대시보드](https://railway.app) → `gujefit` 프로젝트 → **`gujefit-web`** 서비스 → **Variables** 탭으로 이동합니다.
2. 아래 변수를 추가하고 저장하면 자동으로 재배포됩니다.

| 변수명 | 입력값 | 필수 여부 | 설명 |
|---|---|---|---|
| `VTON_WORKER_URL` | `https://gujefit-vton-...run.app` | **필수** | 2단계에서 출력된 `Service URL` (루트 URL과 `/tryon` 모두 100% 호환) |
| `VTON_WORKER_SECRET` | `2단계에서 출력된 랜덤 시크릿` | **필수 권장** | 구제핏 서버만 GPU 워커를 호출하도록 보호하는 Bearer 토큰 |
| `FITTING_CREDITS_STANDARD` | `1` | 선택 | Track 1 스탠다드 VTON 1회 차감 크레딧 (기본 `1`) |
| `FITTING_CREDITS_PREMIUM` | `2` | 선택 | Track 2 프리미엄 실사 1회 차감 크레딧 (기본 `2`) |

---

## 4단계: 예상 비용 안내 (초저가 서버리스 과금)

Google Cloud Run GPU는 **실제 요청을 처리하는 초(second) 단위로만 과금**됩니다.

- **NVIDIA L4 실행 단가**: **초당 약 0.3원** (4 vCPU + 16GiB RAM + L4 GPU 1장 합산 기준)
- **대기(유휴) 비용**: **`$0` (완전 무료)** — `--min-instances=0` 설정으로 요청이 없으면 자동 절전 종료
- **착샷 1장당 예상 원가**: 추론 약 10~20초 기준 **약 6~15원**
- **테스트 100장 생성 시**: **약 1,000원 내외** (실제 작업이 몰려도 `--max-instances=3` 상한으로 과금 폭주 방지)

---

## 운영 참고 (FAQ)

1. **왜 `--allow-unauthenticated` 옵션을 쓰나요? 보안에 문제없나요?**
   - Cloud Run IAM 대신 구제핏 서버(`serverlessVtonService.ts`)가 매 요청 헤더에 `Authorization: Bearer <VTON_WORKER_SECRET>`을 실어 보내고, 워커(`app.py`)가 `hmac.compare_digest` 상수 시간 비교로 검증합니다. 시크릿이 없으면 즉시 HTTP 401로 차단되므로 외부에서 무단 호출할 수 없습니다.
2. **비공개 GitHub 저장소라 `git clone` 시 비밀번호를 물어보면 어떻게 하나요?**
   - Cloud Shell 우측 상단 점 세 개(`⋮`) → **파일 업로드** 메뉴로 `app.py`와 `Dockerfile` 2개 파일만 폴더에 올린 뒤, 해당 폴더에서 2단계의 `gcloud services enable ...` 이하 명령어만 실행하시면 동일하게 배포됩니다.

---

## 기존 시크릿 유지하며 `birefnet-general` 누끼 기능 업데이트 (1줄 복붙)

이미 Cloud Run에 `gujefit-vton` 워커와 Railway 환경변수(`VTON_WORKER_URL`, `VTON_WORKER_SECRET`)가 연결되어 있다면, **기존 `VTON_WORKER_SECRET`을 전혀 건드리지 않고 새 컨테이너 이미지만 교체**하면 됩니다. Railway 설정은 **0건 수정**으로 기존 VTON 착샷과 신규 L4 GPU `birefnet-general` 누끼(`/nukki`)가 즉시 함께 활성화됩니다.

*(미국 중부 `us-central1`에 배포하셨다면 첫 줄의 `REGION=asia-southeast1`만 `REGION=us-central1`로 바꿔 실행하세요. 신규 `birefnet-general` 약 973MB 가중치가 이미지에 내장되므로 Cloud Build 타임아웃을 여유 있게 20분으로 지정합니다.)*

```bash
REGION=asia-southeast1 && PROJECT_ID=$(gcloud config get-value project) && rm -rf ~/gujefit-vton-deploy && git clone --depth 1 https://github.com/youini07/gujefit.git ~/gujefit-vton-deploy && cd ~/gujefit-vton-deploy/gpu-worker/cloudrun && { gcloud artifacts repositories describe cloud-run-source-deploy --location="$REGION" >/dev/null 2>&1 || gcloud artifacts repositories create cloud-run-source-deploy --repository-format=docker --location="$REGION"; } && IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/cloud-run-source-deploy/gujefit-vton:nukki-$(date +%Y%m%d%H%M)" && gcloud builds submit --tag "$IMAGE" --timeout=20m . && gcloud run deploy gujefit-vton --image="$IMAGE" --region="$REGION" --gpu=1 --gpu-type=nvidia-l4 --no-gpu-zonal-redundancy --cpu=4 --memory=16Gi --concurrency=1 --min-instances=0 --max-instances=3 --timeout=180 --allow-unauthenticated --quiet && SERVICE_URL=$(gcloud run services describe gujefit-vton --region="$REGION" --format='value(status.url)') && echo "업데이트 완료 (기존 VTON_WORKER_SECRET 유지): ${SERVICE_URL}" && curl -s "${SERVICE_URL}/health"
```

- **왜 Railway를 다시 설정할 필요가 없나요?**
  - `gcloud run deploy --image="$IMAGE"`에 `--set-env-vars`나 `--clear-env-vars`를 넣지 않으면 Cloud Run이 기존에 저장된 `VTON_WORKER_SECRET`을 100% 그대로 유지합니다.
  - 구제핏 백엔드(`serverlessNukkiService.ts`)는 별도의 `NUKKI_WORKER_URL`이 없어도 기존 `VTON_WORKER_URL`의 경로를 `/nukki`로 자동 치환하고 동일한 `VTON_WORKER_SECRET`으로 인증하므로 즉시 연동됩니다.
  - 마지막 `curl -s "${SERVICE_URL}/health?warmup_nukki=1"` 응답에 `"nukkiEngine": "birefnet-general-gpu"`, `"nukkiProviders": ["CUDAExecutionProvider", ...]`가 출력되면 L4 GPU 가속 배포 성공입니다.

---

## 초고속 1~2분 패치 (이미 빌드된 가중치 이미지 재사용 — 15분 전체 재빌드 생략)

이미 `birefnet-general` + `FASHN VTON` 가중치가 구워진 컨테이너 이미지가 Artifact Registry에 있는 상태에서 `app.py`나 `ldconfig` CUDA 설정만 빠르게 패치할 때 사용합니다. 현재 실행 중인 Cloud Run 이미지를 자동으로 베이스(`FROM`)로 삼아 **약 1~2분** 만에 업데이트합니다.

```bash
REGION=asia-southeast1 && PROJECT_ID=$(gcloud config get-value project) && BASE_IMAGE=$(gcloud run services describe gujefit-vton --region="$REGION" --format='value(spec.template.spec.containers[0].image)') && echo "베이스 이미지: $BASE_IMAGE" && rm -rf ~/gujefit-vton-patch && git clone --depth 1 https://github.com/youini07/gujefit.git ~/gujefit-vton-patch && cd ~/gujefit-vton-patch/gpu-worker/cloudrun && printf 'FROM %s\nRUN pip install --no-cache-dir --force-reinstall --no-deps "onnxruntime-gpu==1.22.0" && python -c '\''import glob, site; dirs=sorted(set(d for sp in site.getsitepackages() for d in glob.glob(sp + "/nvidia/*/lib"))); open("/etc/ld.so.conf.d/nvidia-pip.conf","w").write(chr(10).join(dirs)+chr(10)); print("ldconfig dirs:", len(dirs))'\'' && ldconfig && (ldd /usr/local/lib/python3.11/site-packages/onnxruntime/capi/libonnxruntime_providers_cuda.so || true)\nCOPY app.py /app/app.py\n' "$BASE_IMAGE" > Dockerfile && IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/cloud-run-source-deploy/gujefit-vton:ort122-$(date +%Y%m%d%H%M)" && gcloud builds submit --tag "$IMAGE" --timeout=10m . && gcloud run deploy gujefit-vton --image="$IMAGE" --region="$REGION" --gpu=1 --gpu-type=nvidia-l4 --no-gpu-zonal-redundancy --cpu=4 --memory=16Gi --concurrency=1 --min-instances=0 --max-instances=3 --timeout=180 --allow-unauthenticated --quiet && SERVICE_URL=$(gcloud run services describe gujefit-vton --region="$REGION" --format='value(status.url)') && echo "패치 완료: ${SERVICE_URL}" && curl -s "${SERVICE_URL}/health?warmup_nukki=1"
```
