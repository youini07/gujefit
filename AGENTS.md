# 구제핏 (GUJEFIT) 아키텍처 맵 & 에이전트 라우팅 가이드

이 문서는 메인 오케스트레이터(Gemini Neon)와 서브에이전트가 최소한의 토큰으로 정확한 모듈을 찾고 일관된 규칙을 지키기 위한 프로젝트 지도입니다.

## 1. 디렉터리 책임 경계 (Directory Map)
- `src/pages/` & `src/components/`: PC 클라우드 스튜디오 UI (`AnalysisStudioView`, `ProductUploadModal`, `ProductListPage`, `ChannelExportPage`, `ShippingPage`, `AdminPage`)
- `src/mobile/`: QR 페어링 모바일 전용 PWA (`/m`, `MobileApp`, `UniversalQuickUploadModal`)
- `src/lib/`: 브라우저 이미지 리사이즈·HEIC 변환·무과금 누끼(`imageTools.ts`), 대량 사진 자동 그룹핑(`smartPhotoGrouper.ts`), API 클라이언트(`api.ts`, `cache: 'no-store'`)
- `shared/`: 프론트·백엔드 공유 타입(`types.ts`), 42종 표준 카테고리(`categories.ts`), 가격 무결성 유틸(`priceUtils.ts`), 5대 택배사 규격(`courierFormats.ts`)
- `server/src/db/`: 듀얼 데이터 레이어 (`schema.ts` PostgreSQL 자동 마이그레이션 + `store.ts` 로컬 JSON 폴백)
- `server/src/services/ai/`: Gemini Vision 상품분석·그룹핑(`productAiService.ts`), 백그라운드 순차 큐(`analysisQueue.ts`), 실측 비례 착샷(`aiFittingEngine.ts`)
- `server/src/services/image/`: 무과금 8부위 2단 합본 디테일컷(`detailCutService.ts`)
- `server/src/services/platforms/`: 번장·스마트스토어·카페24 엑셀(`excelExportService.ts`), 구제로 실시간 연동(`gujeroService.ts`), 오픈마켓 API 어댑터(`platformAdapters.ts`)
- `server/src/storage/`: Cloudflare R2(`gujefit-images` / `https://img.gujefit.com`) + 로컬 `uploads/` 폴백(`storageService.ts`)
- `scripts/`: 개발 실행기(`dev.mjs`), UI 위생 검사기(`check_ui_hygiene.mjs`), 6단계 통합 검증(`verify_all.ts`)

## 2. 작업 유형별 전담 에이전트 & 스킬 매핑
- **화면 추가/수정 · 스타일 정리 · 버튼/모달 개선**:
  - 에이전트: `gujefit-uiux-guardian` | 스킬: `ui-ux-audit` | 검증: `npm run check:ui`
- **AI 프롬프트 · 대량 사진 그룹 분류 · 모델 착샷 · 디테일컷/누끼**:
  - 에이전트: `gujefit-ai-vision` | 스킬: `ai-pipeline-tuning`
- **오픈마켓 엑셀 양식 · 구제로 동기화 · 택배 운송장 · 가격/할인 계산**:
  - 에이전트: `gujefit-commerce-sync` | 스킬: `openmarket-channel-ops`
- **DB 컬럼 추가 · REST API · 인증/QR · Cloudflare R2 · Railway 실서비스 배포**:
  - 에이전트: `gujefit-backend-infra` | 스킬: `safe-production-deploy`
- **3개 이상 도메인에 걸친 대형 작업 지휘**:
  - 스킬: `neon-orchestrator` (`run_workflow` 병렬/순차 파이프라인 활용)
- **배포 전 최종 품질 게이트**:
  - 에이전트: `gujefit-qa-verifier` | 명령: `npm run verify:full`

## 3. Windows PowerShell & 실서비스 주의사항
- PowerShell 5.1 환경이므로 명령어 체이닝 시 `&&` 대신 `; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }`를 사용합니다.
- 실서비스 도메인은 `https://www.gujefit.com` (Railway 프로젝트 `gujefit` / 서비스 `gujefit-web`)이며, 배포 완료 보고 전 반드시 Railway 배포 상태 `SUCCESS`와 `/api/health` 응답을 확인합니다.
