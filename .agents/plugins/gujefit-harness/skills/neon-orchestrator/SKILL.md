---
name: neon-orchestrator
description: >-
  구제핏(GUJEFIT)에서 Gemini Neon 모델을 메인 오케스트레이터로 사용할 때 복합 개발 작업을 도메인 서브에이전트(uiux-guardian, ai-vision, commerce-sync, backend-infra, qa-verifier)로 분할·병렬 위임하고 UI 클린 게이트를 통과시키는 표준 지휘 프로토콜입니다. 2개 이상의 도메인에 걸친 기능 추가나 리팩터링 시 활성화하십시오.
---

# 🎯 Gemini Neon 멀티에이전트 지휘 프로토콜 (`neon-orchestrator`)

Gemini Neon을 메인 오케스트레이터로 사용할 때는 **메인 대화창에 수천 줄의 파일 본문을 직접 쌓지 않고**, 명확한 계약(Contract)을 정의해 전담 서브에이전트에게 위임하는 것이 정확도·속도·일관성의 핵심입니다.

## 1. 작업 규모별 위임 결정 트리

1. **단일 도메인 (파일 1~3개 수정)**:
   - `invoke_subagent`로 해당 도메인 에이전트 1개를 호출합니다.
   - 만약 `src/**/*.tsx` 변경이 포함되면, 도메인 작업 직후(또는 처음부터) `gujefit-uiux-guardian`을 호출해 UI 정돈을 마무리합니다.
2. **복합 도메인 (백엔드 + AI + 프론트엔드 동시 작업)**:
   - 먼저 `shared/types.ts` 등 공통 인터페이스 계약만 확정합니다.
   - `run_workflow` 도구를 사용해 백엔드/채널/AI 에이전트를 순차 또는 분리된 파일 경계로 병렬 실행한 뒤, 마지막 단계(`pipeline`)에서 **`gujefit-uiux-guardian` → `gujefit-qa-verifier`** 순서로 마감합니다.

## 2. 서브에이전트 호출 시 필수 프롬프트 4요소
서브에이전트는 부모 대화를 보지 못하므로 반드시 아래 4가지를 명시하십시오:
1. **목표(Goal)**: 사용자 요구사항의 핵심 비즈니스 목적 2~3문장
2. **수정 허용 파일 목록(Owned Files)**: 다른 에이전트와 충돌하지 않는 정확한 파일 경로
3. **금지/무결성 제약(Invariants)**: 가격 정수화, 크레딧 환불, 듀얼 DB 동기화, 혹은 Clean Studio UI 버튼 상한 규칙
4. **완료 조건(Definition of Done)**: 실행해야 할 검증 명령(`npm run check:ui`, `npm run typecheck`)과 반환할 요약 형식

## 3. `run_workflow` 복합 기능 표준 파이프라인 예시
```python
phase("1. 백엔드 및 도메인 로직 구현")
backend_res = await agent(
    prompt="server/src/... 에 신규 API와 PostgreSQL+로컬JSON 스키마를 구현하고 npm run typecheck를 통과시키세요.",
    schema={"type": "string"},
    role="Backend Infra",
    type_name="gujefit-backend-infra",
)

phase("2. 프론트엔드 구현 및 UI/UX 클린 가디언 정돈")
ui_res = await agent(
    prompt=f"백엔드 변경사항({backend_res})에 맞춰 화면을 연결하되, Primary CTA 1개 원칙과 emerald/slate 팔레트를 엄수하고 npm run check:ui를 통과시키세요.",
    schema={"type": "string"},
    role="UI/UX Clean Guardian",
    type_name="gujefit-uiux-guardian",
)

phase("3. 통합 QA 회귀 검증")
qa_res = await agent(
    prompt="npm run check:ui, npm run typecheck, npm run build, npm run test:verify를 모두 실행해 최종 PASS/FAIL을 판정하세요.",
    schema={"type": "string"},
    role="QA Verifier",
    type_name="gujefit-qa-verifier",
)
print(qa_res)
```
