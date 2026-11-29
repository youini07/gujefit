/**
 * [pc-helper/src/types.ts]
 * 구제핏(GUJEFIT) 웹 서버(shared/types.ts)와 1:1 호환되는 PC 헬퍼 도메인 타입 정의
 *
 * 왜 별도 파일로 유지하는가:
 * - pc-helper는 독립된 Electron 패키지로 빌드·배포되므로 외부 상위 폴더 참조 없이 자체 타입 무결성을 보장합니다.
 */

export type AutoUploadMarket = 'bunjang' | 'joongna' | 'fruits' | 'charan';
export type AutoUploadAction = 'upload' | 'bump' | 'delete' | 'update_price';
export type FruitsUploadMode = 'web' | 'ldplayer';
export type TargetGroup = '여성' | '남성' | '유니섹스' | '키즈';

export interface NormalizedMarketPayload {
  productId: number;
  seqNum: number;
  slotKey: string;
  warehouseCode: string;
  titleCode: string;
  appRequiredCode: string;
  baseTitle: string;
  titlesByMarket: Record<AutoUploadMarket, string>;
  price: number;
  brand: string;
  category: string;
  categoriesSplit: string[];
  gender: '여성' | '남성';
  targetGroup: TargetGroup;
  size: string;
  realSize: string;
  color: string;
  material: string;
  styleCode: string;
  condition: string;
  conditionsByMarket: {
    bunjang: '새상품(미사용)' | '사용감 없음' | '사용감 적음' | '사용감 많음' | string;
    joongna: '새상품' | '중고' | string;
    fruits: '새상품' | '아주 좋은 상태' | '약간의 사용감' | '사용감 있음' | string;
    charan: string;
  };
  description: string;
  hashtags: string;
  imageUrls: string[];
  existingPids: {
    bunjangPid: string;
    joongnaPid: string;
    fruitsPid: string;
    charanPid: string;
  };
}

export interface PcHelperMarketSessionState {
  bunjang: 'logged_in' | 'logged_out' | 'unknown';
  joongna: 'logged_in' | 'logged_out' | 'unknown';
  fruits: 'logged_in' | 'logged_out' | 'unknown';
  charan: 'ready' | 'ldplayer_off' | 'unknown';
}

export interface PcHelperJobItemResult {
  productId: number;
  seqNum: number;
  warehouseCode: string;
  productName: string;
  status: 'pending' | 'running' | 'success' | 'failed' | 'skipped';
  pid?: string;
  error?: string;
  updatedAt: string;
}

export interface PcHelperJob {
  id: number;
  userId: number;
  market: AutoUploadMarket;
  action: AutoUploadAction;
  fruitsMode?: FruitsUploadMode;
  status: 'queued' | 'running' | 'completed' | 'cancelled' | 'failed';
  items: PcHelperJobItemResult[];
  payloads: NormalizedMarketPayload[];
  logs: string[];
  createdAt: string;
  updatedAt: string;
}

export interface HelperConfig {
  serverUrl: string;
  pairToken: string;
  fruitsMode: FruitsUploadMode;
  geminiApiKey?: string;
}

export interface HelperRuntimeState {
  connected: boolean;
  shopName: string;
  username: string;
  lastHeartbeatAt: string;
  lastError: string;
  busy: boolean;
  activeJobSummary: string;
  sessions: PcHelperMarketSessionState;
  ldplayerInstalled: boolean;
  ldplayerRunning: boolean;
}
