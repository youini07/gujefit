# 구제핏 (GUJEFIT) 플러그인 상시 가드레일 (Gemini Neon Harness Rules)

1. **사전 계획 승인 필수**: 사용자의 명시적인 승인(`implementation_plan.md` Proceed) 전에는 어떠한 소스 코드 파일도 수정하지 마십시오.
2. **Gemini Neon 경량 지휘 원칙**: 2개 이상 도메인 또는 3개 이상 파일 수정이 필요한 작업은 메인 컨텍스트에서 직접 비대하게 처리하지 말고 `gujefit-uiux-guardian`, `gujefit-ai-vision`, `gujefit-commerce-sync`, `gujefit-backend-infra`, `gujefit-qa-verifier` 서브에이전트에 역할을 분리해 위임하십시오.
3. **UI 지저분함 및 AI Slop 원천 차단 (Clean Studio Contract)**:
   - **Zero AI Slop**: 버튼·제목·배지·안내문 앞 장식용 이모지(`✨`, `🚀`, `🤖`, `💡`, `🕺` 등) 도배, `bg-gradient-to-*` 그라데이션 배너, 컬러 글로우 그림자(`shadow-emerald-600/*`), 과장된 홍보성 미사여구, 제목 위 불필요한 알약 배지 중첩을 전면 금지합니다. 아이콘은 `lucide-react` 선형 아이콘만 사용하십시오.
   - 팔레트 고정: `slate-*` (배경·텍스트·보더) + `emerald-600/700` (단일 메인 포인트) + `amber-*`/`rose-*` (상태 배지 전용). `indigo`, `purple`, `violet`, `pink`, `orange`, `blue-600` 등 이질적인 원색 버튼 추가를 금지합니다.
   - 버튼 밀도 제한: 한 화면/모달 헤더·푸터에 `bg-emerald-600` 메인 CTA는 1개만 두며, 보조 기능은 접기(Disclosure)·드롭다운·드로어 안에 수납해 첫 화면을 항상 심플하게 유지하십시오.
   - 모달 & 파일 인풋 안전 패턴: 모달 외부 클릭 닫기는 반드시 `if (e.target === e.currentTarget)`을 검사하고, `<input type="file">`은 `<label>` 직결 + `Array.from(e.target.files || [])` 선복사 후 `e.target.value = ''` 초기화를 준수하십시오.
4. **완료 전 필수 검증**: 프론트엔드 변경 시 `npm run check:ui`, 전체 코드 변경 시 `npm run verify:full`을 통과해야만 작업을 종료할 수 있습니다.
