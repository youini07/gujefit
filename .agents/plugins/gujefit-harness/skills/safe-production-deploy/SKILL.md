---
name: safe-production-deploy
description: >-
  구제핏(GUJEFIT)의 PostgreSQL + 로컬 JSON 듀얼 DB 마이그레이션, Cloudflare R2(img.gujefit.com) 스토리지 점검, 그리고 GitHub 푸시 및 Railway(www.gujefit.com) 프로덕션 배포·검증을 수행할 때 사용하는 매뉴얼입니다.
---

# 🚀 구제핏 듀얼 DB 마이그레이션 & 실서비스 안전 배포 매뉴얼 (`safe-production-deploy`)

## 1. 듀얼 DB 스키마 변경 체크리스트
구제핏은 로컬 무설정 개발(`data/gujefit_local_db.json`)과 Railway 프로덕션(`PostgreSQL`)을 동시에 지원합니다. 컬럼 하나를 추가할 때도 아래 3곳을 **반드시 한 세트로** 수정하십시오:
1. `shared/types.ts`: 인터페이스 필드 정의
2. `server/src/db/schema.ts`: `CREATE TABLE` 본문 + 기존 운영 DB 무중단 반영용 `ALTER TABLE ... ADD COLUMN IF NOT EXISTS ...` 추가
3. `server/src/db/store.ts`: `mapPgRowTo...`, PostgreSQL `INSERT`/`UPDATE` 파라미터 번호(`$1..$N`), 그리고 로컬 JSON 객체 기본값 동시 반영

## 2. 실서비스 인프라 정보 (`www.gujefit.com`)
- **GitHub 저장소**: `https://github.com/youini07/gujefit.git` (`main` 브랜치 푸시 시 Railway 자동 빌드·배포)
- **Railway 대상**: 프로젝트 `gujefit` (`7053eabf-fc30-4ddf-80c2-e6514f55e5ea`) / 웹 서비스 `gujefit-web` (`0341f772-18ac-4411-8440-e307501a908b`) / 환경 `production` (`5bf028e3-ceac-4fbb-acbf-3215afdd15d0`)
- **Cloudflare R2**: 버킷 `gujefit-images` / 공개 이미지 도메인 `https://img.gujefit.com`

## 3. 배포 전·후 필수 검증 절차
1. **배포 전 로컬 풀 검증**:
   ```powershell
   npm run verify:full
   ```
2. **보안 확인**: `git status` 및 `git ls-files .env`로 `.env`, `data/`, `uploads/`가 커밋에 포함되지 않았는지 확인.
3. **배포 후 완료 판정 (절대 규칙)**:
   - `git push origin main` 종료만으로 배포 완료라 보고하지 마십시오.
   - 반드시 Railway `list-deployments`로 해당 커밋의 배포 상태가 **`[SUCCESS]`**가 된 것을 확인하고, `https://www.gujefit.com/api/health` 응답(`ok: true`, `dbMode: "postgres"`, `storage: "cloudflare_r2"`)까지 검증한 뒤 보고하십시오.
