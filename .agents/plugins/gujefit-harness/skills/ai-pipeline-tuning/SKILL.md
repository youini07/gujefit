---
name: ai-pipeline-tuning
description: >-
  구제핏(GUJEFIT)의 Gemini Vision 상품분석 프롬프트, 대량 촬영 사진 스마트 그룹핑(브라우저 비전 + 서버 Gemini 청크 병합), 가상 모델 착샷(aiFittingEngine), HEIC/누끼 및 8부위 디테일컷 합본 파이프라인 수정 시 사용하는 기술 매뉴얼입니다.
---

# 🤖 구제핏 AI 비전 & 이미지 파이프라인 매뉴얼 (`ai-pipeline-tuning`)

## 1. Gemini 상품분석 모델 체인 및 출력 스키마 불변 계약 (`productAiService.ts`)
- **최신 프로덕션 모델 폴백 체인** (단종된 `gemini-2.0-flash` 사용 금지):
  - 상품분석(`analyzeProductOnServer`) & 대량 사진 AI 그룹핑(`aiGroupPhotosOnServer`): `gemini-3.8-flash` → `gemini-3.6-flash` → `process.env.GEMINI_MODEL` → `gemini-2.5-flash`.
  - 가상 모델 착샷(`bandadminAiFittingCore.ts` / `aiFittingEngine.ts`): 이미지 생성 `process.env.GEMINI_IMAGE_MODEL` → `gemini-nano-banana-2.1` → `gemini-2.5-flash-image` (`thinkingBudget: 0` 우선 적용), 상의/개폐 사전 판별(`verifyGarmentImageIsTopOnly`)은 `gemini-3.8-flash` 사용.
- 필수 반환 JSON 키: `Gender`, `TargetGroup`(`여성`|`남성`|`유니섹스`|`키즈`), `Color`, `Material`(케어라벨 혼용률 최우선 판독), `Name`, `Name_EN`, `Name_TH`, `Brand`, `Category`(42종 표준 풀), `Size`, `Market_Description_KR`, `Description_EN`, `Description_TH`, `Hashtags`, `SNS`, `OriginalPrice`, `Defect_KR`, `MainImageIndex`, `CodePrefix`.
- **성별·특수 카테고리 판별 규칙**: 대한민국 기준 남자M=95, 여자M=90, 애매하면 `Gender`는 무조건 `'남성'`, 확실한 여성 제품만 `'여성'`. 특수 카테고리: `트랙탑 -> 아우터 > 져지`, `아노락/나일론자켓 -> 아우터 > 바람막이 / 윈드브레이커`, `후드집업 -> 상의 > 후드티`.
- **신장/체형 추천 문장 완전 차단**: `stripHeightRecommendationSentences()` 정규식을 우회하는 착용 키(`165~175cm 추천` 등) 문구가 절대 남지 않아야 합니다.
- **하단 안내문 중복 방지**: `stripRepeatedFooterAndNotices()`를 통해 재분석·재저장 시에도 `[구매전 필독]` 문구가 2번 이상 중첩되지 않아야 합니다.

## 2. 대량 사진 2단계 자동 그룹 분류 (`smartPhotoGrouper.ts` & `/api/products/ai-group-photos`)
- **1단계 (브라우저 0.1초 즉시 분류)**:
  - 하위 폴더 2개 이상 드래그 시 폴더 경계 100% 유지.
  - 낱장 선택 시 좌·우 상단 벽면 코너 여백(`sideBgRatio`)과 중앙 고대비 텍스트 엣지(`textEdgeRatio`)로 `전체샷` vs `목택/케어라벨 접사`를 판별해 `[접사 → 전체샷]` 전환 지점에서 분리.
- **2단계 (서버 Gemini 자동 재분류)**:
  - 2장 이상 낱장 업로드 시 크레딧 차감 없이 `/api/products/ai-group-photos`가 자동 호출됩니다.
  - 28장 초과 시 1장 오버랩 슬라이딩 청크로 분할 호출 후 경계 그룹을 병합하며, 사용자가 이미 수동 편집(`userTouchedGroupsRef.current = true`)을 시작했다면 덮어쓰지 않습니다.

## 3. 크레딧 차감 · 자동 환불 무결성 (`analysisQueue.ts`, `fittingRoutes.ts`)
- 상품 분석(1크레딧) 및 모델 착샷(1크레딧)은 요청 시 원자적으로 차감하되, API 타임아웃이나 파싱 실패 시 `catch` 블록에서 **반드시 `+1` 자동 환불 로그(`credit_logs`)를 기록**해야 합니다.
