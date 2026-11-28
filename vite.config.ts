import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// 왜 /api와 /uploads를 로컬 백엔드(포트 4000)로 프록시하는가:
// 개발 환경에서도 프로덕션(단일 도메인 통합 서빙)과 100% 동일한 상대 경로(/api/..., /uploads/...)로
// CORS 이슈 없이 PC 웹과 스마트폰 QR 웹앱을 테스트하기 위함입니다.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    host: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:4000',
        changeOrigin: true,
      },
      '/uploads': {
        target: 'http://127.0.0.1:4000',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: false,
  },
});
