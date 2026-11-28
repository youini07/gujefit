---
name: ui-ux-audit
description: >-
  구제핏(GUJEFIT)의 Clean Studio 디자인 시스템 및 Anti-AI-Slop(장식 이모지·그라데이션·컬러 글로우·과장 문구·중첩 박스·버튼 난립) 자동 감사·정돈 매뉴얼입니다. 프론트엔드 화면(src/**/*.tsx)을 추가·수정하거나 UI 최적화를 수행할 때 반드시 활성화하십시오.
---

# 구제핏 Clean Studio UI/UX & Anti-AI-Slop 스킬 (`ui-ux-audit`)

기능이 늘어날수록 화면이 어수선해지거나 "AI가 대충 찍어낸 티(AI Slop)"가 나는 것을 막기 위한 **구제핏 공식 프론트엔드 정돈 규격서**입니다.

## 1. AI Slop vs Clean SaaS 교체 기준표

| 구분 | 금지 (전형적인 AI Slop 패턴) | 권장 (구제핏 Clean SaaS 표준) |
| :--- | :--- | :--- |
| **아이콘/기호** | `✨ 샘플 이미지`, `🚀 업로드 시작`, `🕺 AI 모델착샷`, `⚡ 번개장터` 등 텍스트 앞 이모지 도배 | `<Upload className="w-4 h-4" />`, `<UserCheck className="w-4 h-4" />` 등 정갈한 `lucide-react` 선형 아이콘만 사용 |
| **배경/그림자** | `bg-gradient-to-br from-emerald-50 via-white...`, `shadow-lg shadow-emerald-600/25` 컬러 네온 광택 | 플랫 `bg-white` / `bg-slate-50` + `border border-slate-200` + 무채색 `shadow-2xs` |
| **헤더 구성** | 제목마다 위에 알약 배지(`rounded-full bg-emerald-50`) + 큰 제목 + 2~3줄 홍보 설명문 반복 | 깔끔한 `h2`/`h3` 제목 + 필요한 경우에만 1줄(55자 이내) 실무 안내문 |
| **문구 어투** | `"인식률이 극대화됩니다!"`, `"한 번에 완벽하게 해결하세요"` 등 과장된 홍보 카피 | `"정면·브랜드택·소재 라벨 포함 시 정확도가 높아집니다."` 등 담백하고 짧은 실무 문장 |
| **액션 배치** | 한 줄에 초록·검정·빨강·회색 버튼 5~6개 나열 | 화면당 `bg-emerald-600` Primary CTA 1개 + 보조 아웃라인 버튼 1~2개, 나머지는 접이식 패널로 수납 |

## 2. 컬러 & 컴포넌트 규격
- **허용 팔레트**: `slate-*` (중립 배경·텍스트·보더), `emerald-600/700` (단일 메인 포인트), `amber-*`/`rose-*`/`sky-*` (상태·삭제 배지 전용).
- **금지 팔레트**: `indigo-*`, `purple-*`, `violet-*`, `fuchsia-*`, `pink-*`, `orange-*`, `lime-*`, `cyan-*`, `blue-500/600/700`.
- **모달 & 파일 인풋 안전 규칙**:
  - 모달 외부 클릭 닫기: `onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}`
  - 파일 선택 인풋: `<label>` 내부 직결 + `const picked = Array.from(e.target.files || []); e.target.value = '';`

## 3. 자동 검증 실행
모든 UI 수정 직후 아래 스크립트를 실행하여 AI Slop 및 UI 위반 **0건**을 확인하십시오:
```powershell
npm run check:ui
```
