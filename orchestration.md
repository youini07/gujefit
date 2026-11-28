# Project Specific Orchestration (구제핏 · GUJEFIT Supreme Authority)

이 파일은 전역 규칙(Global Rule) 4번에 의해 이 프로젝트의 **최우선 권위(Supreme Authority)**를 가지는 지침서입니다.
특히 **Gemini Neon** 모델을 메인 오케스트레이터로 사용할 때 컨텍스트 오염과 UI 붕괴를 막기 위해 아래 5대 규칙을 예외 없이 준수해야 합니다.

## 1. Plan Mode (사전 계획 및 승인 필수)
- **절대로 사용자의 명시적인 승인 없이 코드를 즉시 수정하지 마시오.**
- 새로운 기능 추가, UI 변경, 버그 수정을 지시받으면 먼저 파괴적이지 않은 조회 도구(`read_file` 등)로 원인을 분석하고 **`implementation_plan.md` (`RequestFeedback: true`) 아티팩트**를 작성하여 제출하시오.
- 계획에는 **'수정할 파일 목록'**, **'위임할 도메인 서브에이전트'**, **'UI/UX 복잡도 영향 및 예상 리스크'**가 포함되어야 합니다.
- 계획서를 제출한 뒤에는 도구 호출을 멈추고 사용자의 승인(`Proceed` 또는 긍정 답변)을 대기하시오.

## 2. Gemini Neon Subagent Delegation (분야별 전담 에이전트 위임)
- 메인 오케스트레이터(Gemini Neon)는 한 대화창에 모든 도메인 코드를 한꺼번에 읽고 직접 고치려 하지 말고, 작업 범위에 맞는 **전담 서브에이전트(`invoke_subagent` 또는 3개 이상 복합 도메인 시 `run_workflow`)**에 명확한 입출력 명세를 주어 위임하시오:
  - **프론트엔드 UI/UX 정돈 · 레이아웃 · 모바일(`/m`)**: `gujefit-uiux-guardian` (`ui-ux-audit` 스킬)
  - **AI 상품분석 · 스마트 그룹핑 · 모델착샷 · 누끼/디테일컷**: `gujefit-ai-vision` (`ai-pipeline-tuning` 스킬)
  - **번장/스마트스토어/카페24 엑셀 · 구제로 연동 · 5대 택배사**: `gujefit-commerce-sync` (`openmarket-channel-ops` 스킬)
  - **Express API · PostgreSQL/로컬DB 듀얼 스토어 · R2 · 배포**: `gujefit-backend-infra` (`safe-production-deploy` 스킬)
  - **최종 정적·통합 회귀 검증**: `gujefit-qa-verifier`
- 1~2개 파일의 아주 작은 단순 수정만 오케스트레이터가 직접 처리할 수 있으며, 그 경우에도 아래 3·4·5번 검증 규칙은 동일하게 강제됩니다.

## 3. Clean Studio UI/UX Gate (UI 오염 및 버튼 난립 절대 금지)
- `src/**/*.tsx` 또는 `src/**/*.css` 파일을 단 하나라도 생성·수정한 작업은 **반드시 완료 보고 전에 `npm run check:ui` 통과 및 `gujefit-uiux-guardian` 기준 검수**를 거쳐야 합니다.
- **절대 금지 사항**:
  1. 브랜드 팔레트(`slate` 중립 + `emerald` 주조 + `amber`/`rose` 상태 배지) 외 무지개 원색(`indigo`, `purple`, `pink`, `orange`, `blue-600` 등) 임의 혼용 금지.
  2. 한 화면/모달 구역 내 메인 초록 버튼(`bg-emerald-600` Primary CTA) 중복 배치 금지 및 단일 헤더/툴바 내 액션 버튼 과밀 나열 금지(보조 액션은 접이식 섹션·탭·드로어로 수납).
  3. 모달 바깥 배경 닫기는 반드시 `if (e.target === e.currentTarget)` 조건을 강제하고, `<input type="file">`은 순정 `<label>` 내부 또는 `stopPropagation()` 영역 안에 두며 `Array.from(e.target.files || [])` 선복사 후 `e.target.value = ''`를 실행할 것.

## 4. Financial & Channel Integrity (가격 · 크레딧 · 양식 무결성)
- 판매가·출고가·구제로 할인가 계산 시 소수점 문자열(`"35000.00"`)이 100배 폭등(`3,500,000원`)하거나 할인 반올림 과정에서 원가를 초과 역전하는 일이 절대 없도록 `parseSafeKrwInteger` 및 `computeSafeGujeroDiscountedPrice`를 강제하시오.
- AI 상품 분석 및 모델 착샷 실행 시 선차감된 크레딧은 API 최종 실패 시 반드시 **100% 자동 환불**되도록 원장 무결성을 유지하시오.
- DB 스키마 변경 시 반드시 **PostgreSQL(`server/src/db/schema.ts`)과 로컬 파일 DB(`server/src/db/store.ts`) 양쪽 모두** 동기화하시오.

## 5. Code Verification & Self-Correction (자체 검증 의무)
- 코드 수정 후에는 반드시 **`npm run verify:full` (`check:ui` + `typecheck` + `build` + `test:verify`)**을 실행하여 에러 0건을 확인하시오.
- 검증 중 에러나 UI 위생 경고가 발생하면 사용자에게 묻지 말고 에이전트 스스로 즉시 수정하여 통과한 뒤에만 최종 완료를 보고하시오.
