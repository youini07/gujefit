/**
 * [src/components/directory/DirectoryMarketDots.tsx]
 * 5대 채널 등록 여부를 작은 점으로 표시 (초록 = 등록, 회색 = 미등록)
 *
 * 왜 별도 파일인가:
 * - 큰 아이콘 타일(DirectoryItemGrid)과 자세히 목록(DirectoryDetailsList), 세부 정보 패널이 함께 쓰므로
 *   서로를 import하는 순환 참조를 피하려고 독립 모듈로 두었습니다.
 */

import type { ProductItem } from '../../../shared/types';
import { isProductRegisteredOnChannel, WORKSPACE_CHANNELS } from '../WorkspaceChannelBar';

export function MarketDots({ product }: { product: ProductItem }) {
  const registered = WORKSPACE_CHANNELS.filter((ch) => isProductRegisteredOnChannel(product, ch.key));
  const title = registered.length > 0 ? `등록: ${registered.map((c) => c.label).join(', ')}` : '마켓 미등록';
  return (
    <span className="inline-flex items-center gap-0.5 shrink-0" title={title} aria-label={title}>
      {WORKSPACE_CHANNELS.map((ch) => (
        <span
          key={ch.key}
          className={`w-1.5 h-1.5 rounded-full ${isProductRegisteredOnChannel(product, ch.key) ? 'bg-emerald-600' : 'bg-slate-200'}`}
        />
      ))}
    </span>
  );
}
