/**
 * [public/sw.js]
 * 구제핏(GUJEFIT) PWA 설치 가능 요건 충족용 초경량 패스스루 서비스워커
 *
 * 왜 캐싱을 하지 않고 네트워크 직통(pass-through)으로 두는가:
 * - 구제핏은 실시간 재고·판매완료·AI 분석 결과와 최신 배포 번들이 즉시 반영되어야 하므로,
 *   구버전 HTML/API가 캐시에 남아 오동작하는 위험을 원천 차단하면서 크롬·삼성인터넷·엣지의
 *   정식 PWA 앱 설치(beforeinstallprompt) 기능만 100% 활성화하기 위함입니다.
 */
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  // 크롬 PWA 설치 조건(fetch 리스너 존재)을 충족하되, 모든 요청은 그대로 네트워크로 통과시킵니다.
  if (event.request.method !== 'GET') return;
});
