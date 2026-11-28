---
name: openmarket-channel-ops
description: >-
  구제핏(GUJEFIT)의 번개장터·스마트스토어·카페24 대량등록 엑셀(.xlsx) 및 맞춤 템플릿 매핑, 구제로 실시간 자동 업로드·할인·품절 연동, 5대 택배사(한진 무헤더 0패딩 포함) 운송장 엑셀 및 가격 계산 로직을 다룰 때 사용하는 매뉴얼입니다.
---

# 📦 오픈마켓 채널 연동 & 택배/가격 무결성 매뉴얼 (`openmarket-channel-ops`)

## 1. 가격 및 할인 계산 무결성 (`shared/priceUtils.ts`)
- 모든 금액 입력은 반드시 `parseSafeKrwInteger(val)`을 통과시켜 `"35000.00"`이 `3,500,000`으로 100배 폭등하는 사고를 차단합니다.
- 구제로 할인가는 반드시 `computeSafeGujeroDiscountedPrice(salePrice, discountPercent)`를 사용하여 1,000원 단위 반올림 결과가 원가를 역전하지 않도록 보장합니다.

## 2. 오픈마켓 대량등록 엑셀 규격 (`excelExportService.ts`)
- **번개장터 프로상점**: 상품명 40자 제한(`formatMarketTitleWithCode`), 9자리 카테고리 코드, 해시태그 최대 5개(쉼표 구분), 추가 이미지 URL `||` 구분자, 모든 이미지는 Cloudflare R2 공개 `https://` URL 필수.
- **네이버 스마트스토어**: 판매가 10원 단위 반올림, 특수문자(`\ * ? " < >`) 제거, `buildRichProductDetailHtml` 상세 HTML 내 색상(`color`) 및 소재(`material`), 실측표 자동 표기.
- **카페24 자사몰**: 신규 등록 시 `상품코드` 열은 공란(`""`), `자체상품코드` 열에 구제핏 코드 기입.
- **맞춤 양식 자동 채우기 (`fillUploadedExcelTemplateBuffer`)**: 상단 1~6행 중 헤더 행을 자동 탐지해 원본 시트 구조를 보존한 채 매핑합니다.

## 3. 5대 택배사 엑셀 규격 (`shared/courierFormats.ts`)
- 지원 택배사: `CJ`(CJ대한통운), `HANJIN`(한진택배), `LOTTE`(롯데택배), `EPOST`(우체국택배), `LOGEN`(로젠택배).
- **한진택배 필수 예외 규격**: 헤더 행 없이 **1행부터 즉시 데이터 시작** + 우편번호는 반드시 5자리 문자열 좌측 `0`패딩(예: `4782` → `'04782'`)을 유지해야 합니다.

## 4. 검증 명령
채널·가격·택배 코드 수정 후에는 반드시 `npm run test:verify`를 실행해 6단계 단언문을 통과시키십시오.
