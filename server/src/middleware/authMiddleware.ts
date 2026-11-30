import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { dbStore } from '../db/store.js';

/**
 * [server/src/middleware/authMiddleware.ts]
 * 웹 스튜디오 세션 및 365일 스마트폰 QR 페어링 토큰 통합 검증 미들웨어
 */

const JWT_SECRET = process.env.JWT_SECRET || 'gujefit_dev_secret_key_change_in_prod';

export const AUTH_COOKIE_NAME = 'gujefit_auth_token';

export interface AuthTokenPayload {
  userId: number;
  username: string;
  role: 'user' | 'admin';
  purpose?: 'web' | 'mobile_qr';
}

export interface AuthenticatedRequest extends Request {
  authUser?: AuthTokenPayload;
  rawAuthToken?: string;
}

/**
 * Cookie 요청 헤더에서 지정한 이름의 쿠키 값을 외부 라이브러리 없이 안전하게 추출합니다.
 * - 값에 '=' 문자가 포함될 수 있으므로 첫 번째 '=' 위치 기준으로 키/값을 분리합니다.
 */
export function extractCookieValue(cookieHeader: string, name: string): string {
  if (!cookieHeader || !name) return '';
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const eqIndex = pair.indexOf('=');
    if (eqIndex < 0) continue;
    const key = pair.slice(0, eqIndex).trim();
    if (key !== name) continue;
    const rawValue = pair.slice(eqIndex + 1).trim();
    if (!rawValue) return '';
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return rawValue;
    }
  }
  return '';
}

function isHttpsRequest(req: Request): boolean {
  return Boolean(
    req.secure || String(req.headers['x-forwarded-proto'] || '').toLowerCase().includes('https')
  );
}

/**
 * 서버 응답에 인증 쿠키를 설정합니다.
 * - 모바일 클라이언트 `getAuthToken()` 자동 복구와 서버 쿠키 자동 전송을 동시에 지원하기 위해
 *   HttpOnly는 생략하고 SameSite=Lax 및 HTTPS 환경 Secure 속성을 적용합니다.
 */
export function setAuthCookie(
  res: Response,
  req: Request,
  token: string,
  maxAgeSec: number
): void {
  const isSecure = isHttpsRequest(req);
  res.append(
    'Set-Cookie',
    `${AUTH_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${Math.floor(maxAgeSec)}; SameSite=Lax${isSecure ? '; Secure' : ''}`
  );
}

/**
 * 명시적 로그아웃 시 서버 발급 인증 쿠키를 즉시 만료시킵니다.
 */
export function clearAuthCookie(res: Response, req: Request): void {
  const isSecure = isHttpsRequest(req);
  res.append(
    'Set-Cookie',
    `${AUTH_COOKIE_NAME}=; Path=/; Max-Age=0; SameSite=Lax${isSecure ? '; Secure' : ''}`
  );
}

export function issueAuthToken(payload: AuthTokenPayload, expiresIn: string = '30d'): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: expiresIn as any });
}

export function issueQrPairingToken(payload: AuthTokenPayload): string {
  return jwt.sign({ ...payload, purpose: 'mobile_qr' }, JWT_SECRET, { expiresIn: '365d' });
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    // 1) Authorization Bearer 헤더 -> 2) query.token -> 3) 인증 쿠키 폴백 순으로 토큰 추출
    const authHeader = String(req.headers.authorization || '');
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const queryToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    const cookieToken = extractCookieValue(
      String(req.headers.cookie || ''),
      AUTH_COOKIE_NAME
    ).trim();
    const token = bearerToken || queryToken || cookieToken;

    if (!token) {
      res.status(401).json({ success: false, error: '로그인이 필요합니다.' });
      return;
    }

    let decoded: AuthTokenPayload;
    try {
      decoded = jwt.verify(token, JWT_SECRET) as AuthTokenPayload;
    } catch {
      res.status(401).json({ success: false, error: '인증 토큰이 만료되었거나 유효하지 않습니다. 다시 로그인해 주세요.' });
      return;
    }

    // DB 일시 순단 시 401(강제 로그아웃)이 아닌 503으로 분리해 모바일·웹 영구 세션이 불필요하게 해제되지 않게 합니다.
    const user = await dbStore.findUserById(decoded.userId);
    if (!user) {
      res.status(401).json({ success: false, error: '유효하지 않은 계정 세션입니다.' });
      return;
    }
    if (user.isSuspended) {
      res.status(403).json({ success: false, error: '이용이 일시 정지된 계정입니다. 관리자에게 문의해 주세요.' });
      return;
    }

    req.authUser = {
      userId: user.id,
      username: user.username,
      role: user.role,
      purpose: decoded.purpose,
    };
    req.rawAuthToken = token;
    next();
  } catch {
    res.status(503).json({ success: false, error: '서버 연결을 확인하는 중입니다. 잠시 후 자동으로 다시 연결됩니다.' });
  }
}

export function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  if (!req.authUser || req.authUser.role !== 'admin') {
    res.status(403).json({ success: false, error: '최고관리자 권한이 필요합니다.' });
    return;
  }
  next();
}
