import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import zlib from 'zlib';
import dotenv from 'dotenv';

import { dbStore } from './db/store.js';
import { LOCAL_UPLOADS_DIR, isR2Configured, R2_BUCKET_NAME, getPublicBaseUrl } from './storage/storageService.js';
import { authRouter } from './routes/authRoutes.js';
import { productRouter } from './routes/productRoutes.js';
import { fittingRouter } from './routes/fittingRoutes.js';
import { platformRouter } from './routes/platformRoutes.js';
import { shippingRouter } from './routes/shippingRoutes.js';
import { adminRouter } from './routes/adminRoutes.js';
import { pcHelperRouter } from './routes/pcHelperRoutes.js';
import { folderRouter } from './routes/folderRoutes.js';
import { startAutomationScheduler } from './services/automationScheduler.js';
import { startSmartStoreOrderPoller } from './services/platforms/smartstoreOrderSyncService.js';

dotenv.config();

/**
 * [server/src/index.ts]
 * 구제핏 (GUJEFIT) 통합 웹 백엔드 서버
 * - 외부 패키지 없이 Node 내장 zlib Gzip 압축을 기본 적용해 Railway 송신 트래픽(Egress)을 75%+ 절감합니다.
 * - 프로덕션 빌드 시 PC 웹 스튜디오(/)와 QR 모바일 웹앱(/m)을 단일 포트에서 함께 서빙합니다.
 */

export async function createServerApp() {
  await dbStore.init();

  const app = express();
  // Railway 등 HTTPS 리버스 프록시 뒤에서 실제 클라이언트 프로토콜(https)을 정확히 인식하도록 설정
  app.set('trust proxy', 1);
  // API 폴링(/api/products/sync-state 등)이 304 브라우저 캐시에 묶여 AI 완료 갱신이 지연되지 않도록 ETag 비활성화
  app.set('etag', false);

  // 프로덕션 도메인 정규화: gujefit.com(www 없음) 접속 시 https://www.gujefit.com 으로 301 이동
  app.use((req, res, next) => {
    if (req.path === '/api/health') {
      next();
      return;
    }
    const rawHost = String(req.headers.host || '').toLowerCase().split(':')[0];
    if (rawHost === 'gujefit.com') {
      res.redirect(301, `https://www.gujefit.com${req.originalUrl}`);
      return;
    }
    if (req.path.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
    next();
  });

  app.use(cors());
  const jsonParser = express.json({ limit: '80mb' });
  const urlencodedParser = express.urlencoded({ limit: '80mb', extended: true });
  // PC 헬퍼 설치파일(.exe, 최대 300MB) 단일/멀티파트 바이너리 업로드는 JSON/URL-encoded 파서를 우회해 원본 스트림으로 전달합니다.
  const isRawBinaryReleasePath = (reqPath: string) =>
    reqPath.startsWith('/api/pc-helper/admin/upload-release') ||
    reqPath.startsWith('/api/pc-helper/admin/release-multipart/part');

  app.use((req, res, next) => {
    if (isRawBinaryReleasePath(req.path)) {
      next();
      return;
    }
    jsonParser(req, res, next);
  });
  app.use((req, res, next) => {
    if (isRawBinaryReleasePath(req.path)) {
      next();
      return;
    }
    urlencodedParser(req, res, next);
  });

  // 1KB 이상 JSON 응답 자동 Gzip 압축 미들웨어
  app.use((req, res, next) => {
    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    if (!acceptEncoding.includes('gzip')) {
      next();
      return;
    }
    const origJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      try {
        if (res.headersSent || res.getHeader('Content-Encoding')) {
          return origJson(body);
        }
        const jsonStr = JSON.stringify(body);
        if (!jsonStr || Buffer.byteLength(jsonStr, 'utf8') < 1024) {
          return origJson(body);
        }
        const compressed = zlib.gzipSync(Buffer.from(jsonStr, 'utf8'));
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Content-Length', String(compressed.length));
        return res.send(compressed);
      } catch {
        return origJson(body);
      }
    }) as any;
    next();
  });

  // 로컬 폴백 이미지 스토리지 정적 서빙
  if (!fs.existsSync(LOCAL_UPLOADS_DIR)) {
    fs.mkdirSync(LOCAL_UPLOADS_DIR, { recursive: true });
  }
  app.use('/uploads', express.static(LOCAL_UPLOADS_DIR, { maxAge: '7d' }));

  // 헬스체크 (Railway 배포 헬스체크 및 DB·R2·Gemini·VTON 워커 연결 상태 실시간 진단)
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'gujefit',
      dbMode: process.env.DATABASE_URL ? 'postgres' : 'local_json_fallback',
      storage: isR2Configured ? 'cloudflare_r2' : 'local_disk_fallback',
      r2Bucket: isR2Configured ? R2_BUCKET_NAME : null,
      publicBaseUrl: getPublicBaseUrl(),
      geminiConfigured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
      // 서버리스 VTON 워커 URL 설정 여부만 불리언으로 노출해 시크릿/내부 주소 유출을 방지합니다.
      vtonWorkerConfigured: Boolean((process.env.VTON_WORKER_URL || '').trim()),
      // 카카오 OAuth 설정 여부만 불리언으로 노출해 REST API 키·시크릿 유출을 방지합니다.
      kakaoConfigured: Boolean((process.env.KAKAO_CLIENT_ID || '').trim()),
      timestamp: new Date().toISOString(),
    });
  });

  // 도메인별 API 라우터 연결
  app.use('/api/auth', authRouter);
  app.use('/api/products', productRouter);
  app.use('/api/fitting', fittingRouter);
  app.use('/api/platforms', platformRouter);
  app.use('/api/shipping', shippingRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/pc-helper', pcHelperRouter);
  // 사장님 맞춤 폴더 · 폴더 기반 자동 관리품번 (상품 이동은 /api/products/move)
  app.use('/api/folders', folderRouter);

  // 프로덕션 프론트엔드 정적 번들 서빙 (PC `/` 및 모바일 `/m` 라우트 모두 지원)
  const distPath = path.resolve(process.cwd(), 'dist');
  if (fs.existsSync(distPath)) {
    // Vite 해시 자산(/assets/*)은 1년 장기 캐시, HTML은 항상 최신 배포 반영(no-cache)
    app.use(
      '/assets',
      express.static(path.join(distPath, 'assets'), {
        maxAge: '365d',
        immutable: true,
      })
    );
    app.use(
      express.static(distPath, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('index.html')) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          }
        },
      })
    );
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/uploads/')) {
        next();
        return;
      }
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  return app;
}

const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('index.ts') || process.argv[1].endsWith('index.js'));

if (isDirectRun) {
  const PORT = Number(process.env.PORT || 4000);
  createServerApp()
    .then((app) => {
      app.listen(PORT, () => {
        console.log(`🚀 [GUJEFIT Server] http://localhost:${PORT} 에서 실행 중입니다.`);
        // KST 멀티마켓 자동화 스케줄러 기동 (싱글톤 + timer.unref()로 정상 종료 보장)
        startAutomationScheduler();
        // 네이버 스마트스토어 3분 주기 주문·배송지 자동 수집 폴러 기동 (싱글톤 + timer.unref())
        startSmartStoreOrderPoller();
      });
    })
    .catch((err) => {
      console.error('❌ 서버 시작 실패:', err);
      process.exit(1);
    });
}
