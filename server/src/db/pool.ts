import pg from 'pg';
import dotenv from 'dotenv';

dotenv.config();

const { Pool } = pg;

/**
 * [server/src/db/pool.ts]
 * PostgreSQL 커넥션 풀 관리 모듈
 *
 * 왜 조건부 생성으로 설계했는가:
 * - Railway 프로덕션 환경에서는 주입된 DATABASE_URL로 즉시 PostgreSQL 풀을 생성하고,
 * - 로컬 PC 초기 테스트 환경(DATABASE_URL 미설정)에서는 불필요한 소켓 연결 에러 없이
 *   자동으로 로컬 영구 파일 DB(FileJsonDataStore)로 전환할 수 있도록 하기 위함입니다.
 */

const connectionString = (process.env.DATABASE_URL || '').trim();

export const hasPostgresConfig = Boolean(connectionString);

export const pgPool = hasPostgresConfig
  ? new Pool({
      connectionString,
      ssl:
        process.env.NODE_ENV === 'production' || connectionString.includes('railway')
          ? { rejectUnauthorized: false }
          : false,
    })
  : null;

export async function queryPg<T extends pg.QueryResultRow = any>(
  text: string,
  params?: unknown[]
): Promise<pg.QueryResult<T>> {
  if (!pgPool) {
    throw new Error('PostgreSQL(DATABASE_URL)이 설정되지 않았습니다.');
  }
  return pgPool.query<T>(text, params);
}
