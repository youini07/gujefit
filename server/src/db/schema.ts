import bcrypt from 'bcryptjs';
import { hasPostgresConfig, queryPg } from './pool.js';
import {
  INITIAL_FREE_ANALYSIS_CREDITS,
  INITIAL_FREE_FITTING_CREDITS,
} from '../../../shared/types.js';

/**
 * 보호된 슈퍼관리자 아이디 집합을 반환합니다.
 * - 기본 마스터 계정(`youini07`, 대표님 카카오 통합 계정 `kakao_5126425441`)과
 *   환경변수(`ADMIN_USERNAME`, `SUPER_ADMIN_USERNAMES`)를 모두 소문자 정규화해
 *   프로덕션 PG·로컬 JSON·관리자 API가 동일한 보호 기준을 공유하도록 합니다.
 * - 미사용 기본 더미 계정(`admin`)은 환경변수로 명시하지 않는 한 기본 보호 대상에서 제외합니다.
 */
export function getProtectedSuperAdminUsernames(): Set<string> {
  const names = new Set<string>(['youini07', 'kakao_5126425441']);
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
      pc_helper_pair_token VARCHAR(120) DEFAULT '',
      automation_config_json TEXT DEFAULT '{}',
      product_code_settings_json TEXT DEFAULT '{}',
      active_folder_id INTEGER NULL,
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
      bunjang_pid VARCHAR(100) DEFAULT '',
      joongna_pid VARCHAR(100) DEFAULT '',
      fruits_pid VARCHAR(100) DEFAULT '',
      charan_pid VARCHAR(100) DEFAULT '',
      market_meta_json TEXT DEFAULT '{}',
      style_code VARCHAR(120) DEFAULT '',
      price_research_json TEXT DEFAULT '',
      include_code_in_title BOOLEAN DEFAULT true,
      fitting_history_json TEXT DEFAULT '[]',
      folder_id INTEGER NULL,
      code_history_json TEXT DEFAULT '[]',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_products_user_id ON products(user_id, seq_num DESC);

    -- 사장님 맞춤 상품 폴더 (parent_id NULL = 루트). next_serial은 폴더별 자동 관리품번 카운터입니다.
    -- parent_id는 FK 대신 앱 로직(순환·깊이 검증, 하위 재배치)으로 관리해 로컬 JSON DB와 동작을 100% 맞춥니다.
    CREATE TABLE IF NOT EXISTS product_folders (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      parent_id INTEGER NULL,
      name VARCHAR(80) NOT NULL,
      code VARCHAR(16) DEFAULT '',
      next_serial INTEGER DEFAULT 1,
      sort_order INTEGER DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_product_folders_user ON product_folders(user_id, parent_id);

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
      shipped_at TIMESTAMP,
      external_order_id VARCHAR(80) DEFAULT '',
      external_product_order_id VARCHAR(80) DEFAULT '',
      external_order_status VARCHAR(40) DEFAULT '',
      dispatched_to_market_at TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_orders_shipping_user ON orders_shipping(user_id, sold_at DESC);

    CREATE TABLE IF NOT EXISTS customers (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      nickname VARCHAR(100) DEFAULT '',
      channel_handle VARCHAR(120) DEFAULT '',
      real_name VARCHAR(100) DEFAULT '',
      phone VARCHAR(50) DEFAULT '',
      zonecode VARCHAR(20) DEFAULT '',
      address TEXT DEFAULT '',
      address_detail TEXT DEFAULT '',
      memo TEXT DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_customers_user_id ON customers(user_id, updated_at DESC);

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

    CREATE TABLE IF NOT EXISTS app_settings (
      setting_key VARCHAR(80) PRIMARY KEY,
      value_json TEXT DEFAULT '{}',
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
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
      preset_status VARCHAR(20) DEFAULT 'approved',
      source_type VARCHAR(20) DEFAULT 'manual',
      options_json TEXT DEFAULT '{}',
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

    CREATE TABLE IF NOT EXISTS pc_helper_jobs (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      market VARCHAR(30) DEFAULT 'bunjang',
      action VARCHAR(30) DEFAULT 'upload',
      fruits_mode VARCHAR(20) DEFAULT 'web',
      follow_up_action VARCHAR(30) DEFAULT '',
      is_rotation_follow_up BOOLEAN DEFAULT false,
      status VARCHAR(30) DEFAULT 'queued',
      items_json TEXT DEFAULT '[]',
      payloads_json TEXT DEFAULT '[]',
      logs_json TEXT DEFAULT '[]',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_pc_helper_jobs_user_created ON pc_helper_jobs(user_id, created_at DESC);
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

  // 2단계 추천가격 검색용 품번(style_code) 및 검색 결과 캐시(price_research_json) 컬럼 무중단 마이그레이션
  await queryPg(
    `ALTER TABLE products ADD COLUMN IF NOT EXISTS style_code VARCHAR(120) DEFAULT '';
     ALTER TABLE products ADD COLUMN IF NOT EXISTS price_research_json TEXT DEFAULT '';`
  ).catch(() => {});

  // 마켓 상품명 관리품번 표기 ON/OFF(include_code_in_title) 컬럼 무중단 마이그레이션
  await queryPg(
    `ALTER TABLE products ADD COLUMN IF NOT EXISTS include_code_in_title BOOLEAN DEFAULT true;`
  ).catch(() => {});

  // 카카오 OAuth 연동용 kakao_id 컬럼 및 조회 인덱스 무중단 마이그레이션
  await queryPg(
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS kakao_id VARCHAR(64) DEFAULT '';
     CREATE INDEX IF NOT EXISTS idx_users_kakao_id ON users(kakao_id);`
  ).catch(() => {});

  // 4대 오픈마켓 PID(번장·중고나라·후르츠·차란) 및 PC 헬퍼 페어링 토큰 무중단 마이그레이션
  await queryPg(
    `ALTER TABLE products
       ADD COLUMN IF NOT EXISTS bunjang_pid VARCHAR(100) DEFAULT '',
       ADD COLUMN IF NOT EXISTS joongna_pid VARCHAR(100) DEFAULT '',
       ADD COLUMN IF NOT EXISTS fruits_pid VARCHAR(100) DEFAULT '',
       ADD COLUMN IF NOT EXISTS charan_pid VARCHAR(100) DEFAULT '';
     ALTER TABLE users
       ADD COLUMN IF NOT EXISTS pc_helper_pair_token VARCHAR(120) DEFAULT '';
     CREATE INDEX IF NOT EXISTS idx_users_pc_helper_pair_token ON users(pc_helper_pair_token);`
  ).catch(() => {});

  // 멀티마켓 예약 자동화(automation_config_json)·상품 마켓 이력(market_meta_json)·순환 후속작업 컬럼 무중단 마이그레이션
  await queryPg(
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS automation_config_json TEXT DEFAULT '{}';`
  ).catch(() => {});
  await queryPg(
    `ALTER TABLE products ADD COLUMN IF NOT EXISTS market_meta_json TEXT DEFAULT '{}';`
  ).catch(() => {});
  // 상품별 AI 모델 착샷 생성·적용 이력(fitting_history_json) 컬럼 무중단 마이그레이션
  await queryPg(
    `ALTER TABLE products ADD COLUMN IF NOT EXISTS fitting_history_json TEXT DEFAULT '[]';`
  ).catch(() => {});
  // 커스텀 폴더 · 폴더 기반 자동 관리품번 컬럼 무중단 마이그레이션
  // - 기존 상품은 folder_id NULL(=미분류)로 남고, 기존 product_code는 전혀 건드리지 않습니다.
  await queryPg(
    `ALTER TABLE products ADD COLUMN IF NOT EXISTS folder_id INTEGER NULL;
     ALTER TABLE products ADD COLUMN IF NOT EXISTS code_history_json TEXT DEFAULT '[]';
     ALTER TABLE users ADD COLUMN IF NOT EXISTS product_code_settings_json TEXT DEFAULT '{}';
     ALTER TABLE users ADD COLUMN IF NOT EXISTS active_folder_id INTEGER NULL;`
  ).catch(() => {});
  await queryPg(
    `CREATE INDEX IF NOT EXISTS idx_products_user_folder ON products(user_id, folder_id);`
  ).catch(() => {});
  await queryPg(
    `ALTER TABLE pc_helper_jobs ADD COLUMN IF NOT EXISTS follow_up_action VARCHAR(30) DEFAULT '';`
  ).catch(() => {});
  await queryPg(
    `ALTER TABLE pc_helper_jobs ADD COLUMN IF NOT EXISTS is_rotation_follow_up BOOLEAN DEFAULT false;`
  ).catch(() => {});

  // AI 착샷 프리셋 큐레이션(preset_status·source_type·options_json) 컬럼 무중단 마이그레이션
  // - 기존 운영 DB에 preset_status가 최초 추가될 때만 비공개 개인 모델(is_public = false)을 'personal'로 1회 보정해
  //   관리자 프리셋 검수 목록에 고객 개인 모델이 섞이지 않도록 보장합니다.
  const hasPresetStatusColRes = await queryPg(
    `SELECT 1
       FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'ai_model_archives'
        AND column_name = 'preset_status'
      LIMIT 1`
  ).catch(() => ({ rows: [] as any[] }));
  const isFirstPresetStatusMigration = hasPresetStatusColRes.rows.length === 0;

  await queryPg(
    `ALTER TABLE ai_model_archives ADD COLUMN IF NOT EXISTS preset_status VARCHAR(20) DEFAULT 'approved';`
  ).catch(() => {});
  await queryPg(
    `ALTER TABLE ai_model_archives ADD COLUMN IF NOT EXISTS source_type VARCHAR(20) DEFAULT 'manual';`
  ).catch(() => {});
  await queryPg(
    `ALTER TABLE ai_model_archives ADD COLUMN IF NOT EXISTS options_json TEXT DEFAULT '{}';`
  ).catch(() => {});

  if (isFirstPresetStatusMigration) {
    await queryPg(
      `UPDATE ai_model_archives
          SET preset_status = 'personal'
        WHERE is_public = false
          AND preset_status = 'approved'`
    ).catch(() => {});
  }

  await queryPg(
    `CREATE INDEX IF NOT EXISTS idx_ai_model_archives_preset ON ai_model_archives(preset_status, is_public);`
  ).catch(() => {});

  // 네이버 스마트스토어 등 외부 오픈마켓 양방향 주문·발송 연동 컬럼 및 중복 수집 방지 부분 유니크 인덱스 무중단 마이그레이션
  // - 기존 운영 DB에 신규 컬럼이 먼저 추가된 뒤 인덱스를 생성해야 초기 CREATE TABLE 스킵 시에도 오류 없이 적용됩니다.
  await queryPg(
    `ALTER TABLE orders_shipping
       ADD COLUMN IF NOT EXISTS external_order_id VARCHAR(80) DEFAULT '',
       ADD COLUMN IF NOT EXISTS external_product_order_id VARCHAR(80) DEFAULT '',
       ADD COLUMN IF NOT EXISTS external_order_status VARCHAR(40) DEFAULT '',
       ADD COLUMN IF NOT EXISTS dispatched_to_market_at TIMESTAMP;`
  ).catch(() => {});
  await queryPg(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_shipping_user_ext_poid
       ON orders_shipping(user_id, external_product_order_id)
       WHERE external_product_order_id <> '';`
  ).catch(() => {});

  // 보호된 슈퍼관리자 아이디(youini07 등) 및 대표님 카카오 통합 계정(kakao_id = '5126425441')이
  // 일반 회원이거나 정지 상태라면 자동 승격 및 무제한 크레딧 상태를 항상 보장합니다.
  const superAdminUsernames = Array.from(getProtectedSuperAdminUsernames());
  await queryPg(
    `UPDATE users
        SET role = 'admin',
            plan_tier = 'pro',
            is_suspended = false,
            analysis_credits = GREATEST(analysis_credits, 99999),
            fitting_credits = GREATEST(fitting_credits, 99999)
      WHERE LOWER(username) = ANY($1::text[])
         OR kakao_id = '5126425441'`,
    [superAdminUsernames]
  );

  // 관리자 계정이 단 1명도 없는 완전 초기 DB일 때만 기본 최고관리자 계정을 자동 시딩합니다.
  // 이미 youini07 등 관리자가 존재하면 재배포·재시작해도 기본 admin 계정이 재부활하지 않습니다.
  const adminUser = (process.env.ADMIN_USERNAME || 'admin').trim();
  const adminEmail = (process.env.ADMIN_EMAIL || 'admin@gujefit.com').trim();
  const adminPw = process.env.ADMIN_PASSWORD || 'admin1234!';
  const existingAdmin = await queryPg(`SELECT id FROM users WHERE role = 'admin' LIMIT 1`);
  if (existingAdmin.rows.length === 0) {
    const pwHash = await bcrypt.hash(adminPw, 10);
    await queryPg(
      `INSERT INTO users (username, email, password_hash, shop_name, role, plan_tier, analysis_credits, fitting_credits)
       VALUES ($1, $2, $3, $4, 'admin', 'pro', 99999, 99999)
       ON CONFLICT DO NOTHING`,
      [adminUser, adminEmail, pwHash, '구제핏 마스터 스토어']
    );
  }

  // 대표님 계정 멱등 자동 통합 (`youini07` ↔ `kakao_5126425441`)
  // - 기존 마스터 계정(`youini07`)에 중복 생성된 카카오 계정(`kakao_5126425441`)을 자식 데이터 무손실로 병합하고,
  //   구제로 입점자 ID(`kakao_5126425441`)까지 단일 통합합니다. 이미 통합된 상태라면 재실행 시 안전하게 건너뜁니다.
  const ceoMasterRes = await queryPg(
    `SELECT * FROM users WHERE LOWER(username) = 'youini07' LIMIT 1`
  );
  if (ceoMasterRes.rows[0]) {
    const master = ceoMasterRes.rows[0];
    const masterId = Number(master.id);
    const masterUsername = String(master.username || 'youini07');

    const dupRes = await queryPg(
      `SELECT * FROM users
        WHERE id <> $1
          AND (kakao_id = '5126425441' OR LOWER(username) = 'kakao_5126425441')`,
      [masterId]
    );

    let mergedDupCount = 0;
    let adoptedShopName = '';

    for (const dup of dupRes.rows) {
      const dupId = Number(dup.id);
      // 중복 카카오 계정에 연결되었을 수 있는 모든 자식 레코드를 마스터 계정으로 무손실 이관합니다.
      await queryPg('UPDATE products SET user_id = $1, username = $2 WHERE user_id = $3', [
        masterId,
        masterUsername,
        dupId,
      ]);
      await queryPg('UPDATE orders_shipping SET user_id = $1 WHERE user_id = $2', [
        masterId,
        dupId,
      ]);
      await queryPg('UPDATE customers SET user_id = $1 WHERE user_id = $2', [
        masterId,
        dupId,
      ]);
      await queryPg('UPDATE ai_model_archives SET user_id = $1 WHERE user_id = $2', [
        masterId,
        dupId,
      ]);
      await queryPg('UPDATE ai_token_usage SET user_id = $1, username = $2 WHERE user_id = $3', [
        masterId,
        masterUsername,
        dupId,
      ]);
      await queryPg('UPDATE pc_helper_jobs SET user_id = $1 WHERE user_id = $2', [
        masterId,
        dupId,
      ]);
      // 중복 계정 삭제 시 ON DELETE CASCADE로 폴더가 사라지지 않도록 먼저 마스터 계정으로 이관합니다.
      await queryPg('UPDATE product_folders SET user_id = $1 WHERE user_id = $2', [
        masterId,
        dupId,
      ]).catch(() => {});

      const dupAnalyzed = Math.max(0, Number(dup.total_analyzed_count || 0));
      const dupFitting = Math.max(0, Number(dup.total_fitting_count || 0));
      if (dupAnalyzed > 0 || dupFitting > 0) {
        await queryPg(
          `UPDATE users
              SET total_analyzed_count = total_analyzed_count + $1,
                  total_fitting_count = total_fitting_count + $2
            WHERE id = $3`,
          [dupAnalyzed, dupFitting, masterId]
        );
      }

      const dupShopName = String(dup.shop_name || '').trim();
      if (dupShopName && !adoptedShopName) {
        adoptedShopName = dupShopName;
      }

      await queryPg('DELETE FROM users WHERE id = $1', [dupId]);
      mergedDupCount += 1;
    }

    if (mergedDupCount > 0 || String(master.kakao_id || '').trim() === '') {
      const masterShopName = String(master.shop_name || '').trim();
      const nextShopName =
        (!masterShopName || masterShopName === '슈퍼관리자') && adoptedShopName
          ? adoptedShopName
          : masterShopName;

      await queryPg(
        `UPDATE users
            SET kakao_id = '5126425441',
                gujero_vendor_id = 'kakao_5126425441',
                shop_name = $1,
                role = 'admin',
                plan_tier = 'pro',
                is_suspended = false,
                analysis_credits = GREATEST(analysis_credits, 99999),
                fitting_credits = GREATEST(fitting_credits, 99999)
          WHERE id = $2`,
        [nextShopName, masterId]
      );
      console.log(
        `[Schema] 대표님 마스터 계정(${masterUsername})에 카카오 계정을 단일 통합했습니다. (병합 중복 계정: ${mergedDupCount}건)`
      );
    }
  }

  // 미사용 기본 `admin` 더미 계정 멱등 안전 삭제
  // - 다른 관리자 계정이 존재하고 상품·주문·모델아카이브·누적 AI 사용량이 모두 0건일 때만 영구 정리합니다.
  const dummyAdminRes = await queryPg(
    `SELECT id, total_analyzed_count, total_fitting_count
       FROM users
      WHERE LOWER(username) = 'admin'
      LIMIT 1`
  );
  if (dummyAdminRes.rows[0]) {
    const dummyAdmin = dummyAdminRes.rows[0];
    const dummyAdminId = Number(dummyAdmin.id);
    const dummyAnalyzed = Number(dummyAdmin.total_analyzed_count || 0);
    const dummyFitting = Number(dummyAdmin.total_fitting_count || 0);

    if (dummyAnalyzed === 0 && dummyFitting === 0) {
      const [otherAdminRes, prodCountRes, orderCountRes, archiveCountRes] = await Promise.all([
        queryPg(`SELECT id FROM users WHERE role = 'admin' AND id <> $1 LIMIT 1`, [dummyAdminId]),
        queryPg(`SELECT COUNT(*)::int AS cnt FROM products WHERE user_id = $1`, [dummyAdminId]),
        queryPg(`SELECT COUNT(*)::int AS cnt FROM orders_shipping WHERE user_id = $1`, [
          dummyAdminId,
        ]),
        queryPg(`SELECT COUNT(*)::int AS cnt FROM ai_model_archives WHERE user_id = $1`, [
          dummyAdminId,
        ]),
      ]);

      const hasOtherAdmin = otherAdminRes.rows.length > 0;
      const productCount = Number(prodCountRes.rows[0]?.cnt || 0);
      const orderCount = Number(orderCountRes.rows[0]?.cnt || 0);
      const archiveCount = Number(archiveCountRes.rows[0]?.cnt || 0);

      if (hasOtherAdmin && productCount === 0 && orderCount === 0 && archiveCount === 0) {
        await queryPg('DELETE FROM users WHERE id = $1', [dummyAdminId]);
        console.log('[Schema] 미사용 기본 admin 더미 계정을 안전하게 정리했습니다.');
      }
    }
  }
}
