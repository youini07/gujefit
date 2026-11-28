import type { PlatformConnectionConfig, ProductItem } from '../../../../shared/types.js';

/**
 * [server/src/services/platforms/platformAdapters.ts]
 * 네이버 스마트스토어 커머스 API & 카페24(자사몰) Open API 추후 직결용 표준 어댑터 인터페이스
 *
 * 왜 선구축 어댑터 패턴을 적용하는가:
 * - 현재 1차 오픈에서는 모든 셀러가 즉시 사용 가능한 [일괄등록 엑셀 다운로드]를 제공하면서,
 * - 추후 네이버 커머스솔루션마켓(B2B 계약) 승인 또는 카페24 앱스토어 OAuth 키 발급 즉시
 *   프론트엔드나 DB 스키마 변경 없이 본 어댑터의 엔드포인트 호출만 활성화해 자동 업로드를 개통하기 위함입니다.
 */

export interface PlatformUploadAdapter {
  platformKey: 'naver_smartstore' | 'cafe24';
  displayName: string;
  checkConnectionReady(config: PlatformConnectionConfig): {
    ready: boolean;
    mode: 'b2b_pending' | 'credentials_saved';
    message: string;
  };
  uploadBatch(
    config: PlatformConnectionConfig,
    products: ProductItem[]
  ): Promise<{
    supportedNow: boolean;
    message: string;
  }>;
}

export const naverSmartStoreAdapter: PlatformUploadAdapter = {
  platformKey: 'naver_smartstore',
  displayName: '네이버 스마트스토어 (커머스 API)',
  checkConnectionReady(config) {
    const hasKeys = Boolean(config.credentials?.clientId);
    if (hasKeys) {
      return {
        ready: true,
        mode: 'credentials_saved',
        message:
          '애플리케이션 ID 및 기본 배송 설정이 저장되었습니다. B2B 솔루션 연동 활성화 즉시 원클릭 자동 등록이 작동합니다.',
      };
    }
    return {
      ready: false,
      mode: 'b2b_pending',
      message:
        '현재 스마트스토어 대량등록 엑셀(.xlsx) 내보내기를 즉시 이용하실 수 있으며, API 자동 업로드는 추후 연동 개통 예정입니다.',
    };
  },
  async uploadBatch(_config, products) {
    return {
      supportedNow: false,
      message: `선택하신 ${products.length}개 상품은 현재 [네이버 스마트스토어 엑셀 다운로드]로 일괄 등록하실 수 있습니다. API 직통 업로드는 추후 B2B 솔루션 연결 시 즉시 활성화됩니다.`,
    };
  },
};

export const cafe24Adapter: PlatformUploadAdapter = {
  platformKey: 'cafe24',
  displayName: '카페24 자사몰 (Open API)',
  checkConnectionReady(config) {
    const hasMallId = Boolean(config.credentials?.mallId);
    if (hasMallId) {
      return {
        ready: true,
        mode: 'credentials_saved',
        message: `자사몰 아이디(${config.credentials.mallId})가 사전 등록되었습니다. 앱스토어 OAuth 연결 시 자동 동기화됩니다.`,
      };
    }
    return {
      ready: false,
      mode: 'b2b_pending',
      message:
        '현재 카페24 상품 일괄등록 엑셀(.xlsx) 내보내기를 즉시 이용하실 수 있으며, 자사몰 API 직통 연동은 추후 연결 예정입니다.',
    };
  },
  async uploadBatch(_config, products) {
    return {
      supportedNow: false,
      message: `선택하신 ${products.length}개 상품은 현재 [카페24 자사몰 엑셀 다운로드]로 일괄 등록하실 수 있습니다. OAuth API 자동 업로드는 추후 개통됩니다.`,
    };
  },
};
