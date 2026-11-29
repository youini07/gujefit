import bcrypt from 'bcryptjs';
import { hasPostgresConfig, queryPg } from './pool.js';
import {
  INITIAL_FREE_ANALYSIS_CREDITS,
  INITIAL_FREE_FITTING_CREDITS,
} from '../../../shared/types.js';

/**
 * 보호된 슈퍼관리자 아이디 집합을 반환합니다.
 * - 기본 마스터 계정(`admin`, `youini07`, 대표님 카카오 통합 계정 `kakao_5126425441`)과
 *   환경변수(`ADMIN_USERNAME`, `SUPER_ADMIN_USERNAMES`)를 모두 소문자 정규화해
 *   프로덕션 PG·로컬 JSON·관리자 API가 동일한 보호 기준을 공유하도록 합니다.
 */
export function getProtectedSuperAdminUsernames(): Set<string> {
  const names = new Set<string>(['admin', 'youini07', 'kakao_5126425441']);
  const envAdmin = (process.env.ADMIN_USERNAME || '').trim().toLowerCase();
  if (envAdmin) {
    names.add(envAdmin);
  }
  const envSuperAdmins = (process.env.SUPER_ADMIN_USERNAMES || '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  for (const name of envSuperAdmins) {
    names.add(name);
  }
  return names;
}

/**
 * 주어진 아이디가 강등·정지 불가 보호 대상 슈퍼관리자인지 판별합니다.
 */
export function isProtectedSuperAdminUsername(username: string): boolean {
  const normalized = String(username || '').trim().toLowerCase();
  if (!normalized) return false;
  return getProtectedSuperAdminUsernames().has(normalized);
}

/**
 * [server/src/db/schema.ts]
 * 프로덕션 PostgreSQL 자동 스키마 초기화 및 슈퍼관리자 계정 시딩
 *
 * 왜 서버 기동 시 IF NOT EXISTS 자동 마이그레이션을 수행하는가:
 * - Railway에 새 PostgreSQL을 연결했을 때 별도의 수동 SQL 실행 없이도
 *   회원·크레딧 원장·상품 카탈로그·배송·플랫폼 연동 테이블이 즉시 준비되도록 보장하기 위함입니다.
 */
export async function initPostgresSchema(): Promise<void> {
  if (!hasPostgresConfig) return;

  await queryPg(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username VARCHAR(60) UNIQUE NOT NULL,
      email VARCHAR(120) UNIQUE NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      shop_name VARCHAR(100) DEFAULT '',
      role VARCHAR(20) DEFAULT 'user',
      plan_tier VARCHAR(30) DEFAULT 'free',
      analysis_credits INTEGER DEFAULT ${INITIAL_FREE_ANALYSIS_CREDITS},
      fitting_credits INTEGER DEFAULT ${INITIAL_FREE_FITTING_CREDITS},
      total_analyzed_count INTEGER DEFAULT 0,
      total_fitting_count INTEGER DEFAULT 0,
      gujero_vendor_id VARCHAR(100) DEFAULT '',
      gujero_discount_percent INTEGER DEFAULT 0,
      custom_analysis_prompt TEXT DEFAULT '',
      custom_code_rule TEXT DEFAULT '',
      market_footer_text TEXT DEFAULT '',
      kakao_id VARCHAR(64) DEFAULT '',
      is_suspended BOOLEAN DEFAULT false,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS credit_logs (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      credit_type VARCHAR(30) NOT NULL,
      delta INTEGER NOT NULL,
      balance_after INTEGER NOT NULL,
      reason VARCHAR(255) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS products (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      username VARCHAR(60) NOT NULL,
      product_code VARCHAR(80) NOT NULL,
      seq_num INTEGER NOT NULL DEFAULT 1,
      analysis_status VARCHAR(20) DEFAULT 'analyzing',
      analysis_error TEXT DEFAULT '',
      status VARCHAR(20) DEFAULT 'onsale',
      gender VARCHAR(20) DEFAULT '남성',
      target_group VARCHAR(30) DEFAULT '남성',
      color VARCHAR(80) DEFAULT '',
      material VARCHAR(160) DEFAULT '',
      brand VARCHAR(120) DEFAULT '',
      authenticity VARCHAR(50) DEFAULT '정가품모름',
      category VARCHAR(120) DEFAULT '',
      product_name TEXT DEFAULT '',
      size VARCHAR(60) DEFAULT '',
      real_size VARCHAR(120) DEFAULT '',
      condition VARCHAR(60) DEFAULT '사용감 적음',
      defect TEXT DEFAULT '',
      original_price INTEGER DEFAULT 0,
      sale_price INTEGER DEFAULT 0,
      short_description TEXT DEFAULT '',
      market_description TEXT DEFAULT '',
      sns_caption TEXT DEFAULT '',
      hashtags TEXT DEFAULT '',
      style VARCHAR(100) DEFAULT '',
      season VARCHAR(20) DEFAULT 'sl',
      name_en TEXT DEFAULT '',
      name_th TEXT DEFAULT '',
      desc_en TEXT DEFAULT '',
      desc_th TEXT DEFAULT '',
      images_json TEXT DEFAULT '[]',
      thumbnail_url TEXT DEFAULT '',
      gujero_status VARCHAR(30) DEFAULT '',
      naver_product_no VARCHAR(100) DEFAULT '',
      cafe24_product_no VARCHAR(100) DEFAULT '',
      bunjang_exported_at VARCHAR(60) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_products_user_id ON products(user_id, seq_num DESC);

    CREATE TABLE IF NOT EXISTS orders_shipping (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL,
      product_code VARCHAR(80) NOT NULL,
      product_name TEXT DEFAULT '',
      thumbnail_url TEXT DEFAULT '',
      sale_platform VARCHAR(50) DEFAULT '번개장터',
      sold_price INTEGER DEFAULT 0,
      buyer_name VARCHAR(100) DEFAULT '',
      buyer_nickname VARCHAR(100) DEFAULT '',
      buyer_phone VARCHAR(50) DEFAULT '',
      buyer_zonecode VARCHAR(20) DEFAULT '',
      buyer_address TEXT DEFAULT '',
      buyer_address_detail TEXT DEFAULT '',
      buyer_memo TEXT DEFAULT '',
      courier_provider VARCHAR(30) DEFAULT 'CJ',
      tracking_number VARCHAR(80) DEFAULT '',
      shipping_status VARCHAR(20) DEFAULT 'pending',
      sold_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      shipped_at TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_orders_shipping_user ON orders_shipping(user_id, sold_at DESC);

    CREATE TABLE IF NOT EXISTS platform_connections (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      platform VARCHAR(40) NOT NULL,
      is_enabled BOOLEAN DEFAULT false,
      status VARCHAR(30) DEFAULT 'not_configured',
      credentials_json TEXT DEFAULT '{}',
      last_synced_at TIMESTAMP,
      UNIQUE(user_id, platform)
    );

    CREATE TABLE IF NOT EXISTS ai_model_archives (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      label VARCHAR(100) NOT NULL,
      gender VARCHAR(20) DEFAULT '남성',
      height_cm INTEGER DEFAULT 176,
      body_type VARCHAR(30) DEFAULT 'level_2',
      volume_tier VARCHAR(30) DEFAULT 'slim_outer',
      bg_label VARCHAR(100) DEFAULT '',
      zipper_state VARCHAR(20) DEFAULT 'closed',
      is_public BOOLEAN DEFAULT false,
      image_url TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS ai_token_usage (
      id SERIAL PRIMARY KEY,
      user_id INTEGER DEFAULT 0,
      username VARCHAR(60) DEFAULT '',
      feature VARCHAR(50) NOT NULL,
      model_name VARCHAR(80) NOT NULL,
      input_tokens INTEGER DEFAULT 0,
      output_tokens INTEGER DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_ai_token_usage_user_created ON ai_token_usage(user_id, created_at DESC);
  `);

  // 기존 운영 PostgreSQL 테이블에 신규 컬럼을 무중단으로 보강 (이미 존재하는 컬럼은 안전하게 건너뜀)
  await queryPg(
    `ALTER TABLE users
       ALTER COLUMN analysis_credits SET DEFAULT ${INITIAL_FREE_ANALYSIS_CREDITS},
       ALTER COLUMN fitting_credits SET DEFAULT ${INITIAL_FREE_FITTING_CREDITS};
     ALTER TABLE products
       ADD COLUMN IF NOT EXISTS target_group VARCHAR(30) DEFAULT '남성',
       ADD COLUMN IF NOT EXISTS color VARCHAR(80) DEFAULT '',
       ADD COLUMN IF NOT EXISTS material VARCHAR(160) DEFAULT '';
     ALTER TABLE ai_model_archives
       ADD COLUMN IF NOT EXISTS volume_tier VARCHAR(30) DEFAULT 'slim_outer',
       ADD COLUMN IF NOT EXISTS bg_label VARCHAR(100) DEFAULT '',
       ADD COLUMN IF NOT EXISTS zipper_state VARCHAR(20) DEFAULT 'closed',
       ADD COLUMN IF NOT EXISTS is_public BOOLEAN DEFAULT false;`
  ).catch(() => {});

  // 카카오 OAuth 연동용 kakao_id 컬럼 및 조회 인덱스 무중단 마이그레이션
  await queryPg(
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS kakao_id VARCHAR(64) DEFAULT '';
     CREATE INDEX IF NOT EXISTS idx_users_kakao_id ON users(kakao_id);`
  ).catch(() => {});

  // 기본 최고관리자 계정 자동 준비
  const adminUser = (process.env.ADMIN_USERNAME || 'admin').trim();
  const adminEmail = (process.env.ADMIN_EMAIL || 'admin@gujefit.com').trim();
  const adminPw = process.env.ADMIN_PASSWORD || 'admin1234!';
  const existing = await queryPg('SELECT id FROM users WHERE username = $1 LIMIT 1', [adminUser]);
  if (existing.rows.length === 0) {
    const pwHash = await bcrypt.hash(adminPw, 10);
    await queryPg(
      `INSERT INTO users (username, email, password_hash, shop_name, role, plan_tier, analysis_credits, fitting_credits)
       VALUES ($1, $2, $3, $4, 'admin', 'pro', 99999, 99999)`,
      [adminUser, adminEmail, pwHash, '구제핏 마스터 스토어']
    );
  }

  // 보호된 슈퍼관리자 아이디(youini07 등)가 기존 일반 회원으로 가입되어 있으면 자동 승격 및 정지 해제
  const superAdminUsernames = Array.from(getProtectedSuperAdminUsernames());
  if (superAdminUsernames.length > 0) {
    await queryPg(
      `UPDATE users
          SET role = 'admin',
              plan_tier = 'pro',
              is_suspended = false,
              analysis_credits = GREATEST(analysis_credits, 99999),
              fitting_credits = GREATEST(fitting_credits, 99999)
        WHERE LOWER(username) = ANY($1::text[])`,
      [superAdminUsernames]
    );
  }
}
