# 구제핏(GUJEFIT) 서버리스 GPU 착샷 워커 배포 가이드 (Modal · FASHN VTON v1.5)

구제핏의 **Track 1 (스피드 VTON)** 착샷 엔진을 3분 만에 내 계정의 무료 서버리스 GPU로 배포하는 안내서입니다.
한 번만 배포해 두면 요청이 들어올 때만 NVIDIA L4 GPU가 자동으로 켜지고, **3분간 요청이 없으면 자동 절전되어 대기 비용이 0원**입니다.

---

## 예상 비용 및 무료 크레딧 안내

- **Modal 기본 혜택**: 가입만 하면 **매달 $30 무료 크레딧**이 지급됩니다. (한국 계정·카드 등록 정상 지원)
- **GPU 단가**: NVIDIA L4 기준 초당 **$0.000222** (약 0.3원/초)
- **착샷 1장당 예상 원가**: 추론 10~20초 기준 **약 5~15원**
- **월 무료 생성량**: 매달 $30 무료 크레딧만으로 **월 약 3,000 ~ 6,000장 무료** 생성 가능!
- **유휴 시간 요금**: `scaledown_window=180` 설정으로 3분 미사용 시 GPU가 완전 종료되어 고정비 $0입니다.

---

## 3분 초간단 배포 절차

### 1단계: Modal 무료 가입
1. [https://modal.com](https://modal.com)에 접속해 GitHub 또는 Google 계정으로 무료 가입합니다.
2. 대시보드에서 무료 크레딧($30/월) 활성화를 확인합니다.

### 2단계: 로컬 PC에 Modal CLI 설치 및 로그인
터미널(Windows PowerShell 또는 Mac 터미널)에서 프로젝트 폴더로 이동한 뒤 아래 명령을 실행합니다.
*(로컬 PC에는 GPU나 PyTorch가 설치되어 있지 않아도 됩니다. `modal` 패키지 1개만 있으면 됩니다.)*

```bash
pip install modal
modal setup
```

- `modal setup`을 실행하면 브라우저가 자동으로 열립니다. 로그인 승인 버튼을 누르면 터미널 인증이 끝납니다.

### 3단계: 워커 배포 (보안 시크릿 포함 권장)

#### 방법 A. 보안 시크릿을 함께 등록해서 배포 (실서비스 권장)
먼저 원하시는 비밀키(예: 긴 랜덤 문자열)를 Modal Secret으로 저장합니다.

```bash
modal secret create gujefit-vton-secret VTON_WORKER_SECRET=여기에_본인만의_긴_시크릿키_입력
```

그다음 시크릿 연동 플래그(`GUJEFIT_USE_SECRET=1`)를 켜고 배포합니다.

- **Windows PowerShell:**
```powershell
$env:GUJEFIT_USE_SECRET="1"
modal deploy gpu-worker/modal_fashn_vton.py
```

- **Mac / Linux:**
```bash
GUJEFIT_USE_SECRET=1 modal deploy gpu-worker/modal_fashn_vton.py
```

#### 방법 B. 시크릿 없이 10초 만에 먼저 테스트 배포하기
시크릿을 미리 만들지 않았더라도 아래 한 줄만으로 배포 실패 없이 바로 배포됩니다.

```bash
modal deploy gpu-worker/modal_fashn_vton.py
```

> 배포가 완료되면 터미널 하단에 아래와 같은 **HTTPS 엔드포인트 URL**이 출력됩니다. 이 주소를 복사해 두세요!
> ```
> Created web function FashnVtonWorker.tryon => https://<내계정>--gujefit-fashn-vton-fashnvtonworker-tryon.modal.run
> ```

### 4단계: Railway(`gujefit-web`) 환경변수 등록
1. Railway 대시보드 -> `gujefit` 프로젝트 -> **`gujefit-web`** 서비스 -> **Variables** 탭으로 이동합니다.
2. 아래 환경변수를 추가하고 저장(재배포)합니다.

| 변수명 | 값 (예시) | 필수 여부 | 설명 |
|---|---|---|---|
| `VTON_WORKER_URL` | `https://...modal.run` | **필수** | 3단계에서 복사한 Modal 엔드포인트 전체 URL |
| `VTON_WORKER_SECRET` | `3단계에서 설정한 시크릿키` | 선택(권장) | 방법 A로 시크릿을 건 경우 동일 값을 입력 |
| `FITTING_CREDITS_STANDARD` | `1` | 선택 | Track 1 (스피드 VTON) 1회 차감 크레딧 (기본 `1`) |
| `FITTING_CREDITS_PREMIUM` | `2` | 선택 | Track 2 (프리미엄 Gemini) 1회 차감 크레딧 (기본 `2`) |

*(로컬 개발 시에는 프로젝트 루트 `.env` 파일에 `VTON_WORKER_URL`을 넣으면 바로 테스트할 수 있습니다.)*

---

## 자주 묻는 질문 (운영 참고)

1. **맨 처음 1회 실행이 2~3분 정도 걸리나요?**
   - 네, 최초 1회 요청 시에만 FASHN VTON v1.5 모델 가중치(약 2GB)를 Modal 영구 볼륨(`gujefit-fashn-vton-weights`)에 다운로드합니다.
   - 두 번째 요청부터는 볼륨 캐시와 메모리 스냅샷이 동작해 콜드 스타트 약 15~25초, 연속 생성 시 **장당 8~15초** 만에 고화질(`~1152x1728`) 착샷이 완성됩니다.
2. **모델 뱅크에 베이스 모델이 0장이라고 나와요.**
   - Track 1(스피드 VTON)은 기존 모델 사진 위에 새 옷을 입히는 방식입니다.
   - 먼저 구제핏 착샷 스튜디오에서 **Track 2(프리미엄 실사)**로 마음에 드는 착샷을 1장 생성한 뒤 **[베이스 모델로 저장]**을 누르면, 그 모델로 수백 벌의 옷을 초저가로 계속 갈아입힐 수 있습니다.
3. **관리자(admin) 계정으로 공용 모델 뱅크를 만들 수 있나요?**
   - 네, `admin` 계정이 베이스 모델 저장 시 공용 모델 옵션을 체크하면 전체 셀러가 Track 1에서 해당 공용 베이스 모델을 바로 사용할 수 있습니다.
