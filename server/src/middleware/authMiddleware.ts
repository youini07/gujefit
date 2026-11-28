import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { dbStore } from '../db/store.js';

/**
 * [server/src/middleware/authMiddleware.ts]
 * 웹 스튜디오 세션 및 365일 스마트폰 QR 페어링 토큰 통합 검증 미들웨어
 */

const JWT_SECRET = process.env.JWT_SECRET || 'gujefit_dev_secret_key_change_in_prod';

export interface AuthTokenPayload {
  userId: number;
  username: string;
  role: 'user' | 'admin';
  purpose?: 'web' | 'mobile_qr';
}

export interface AuthenticatedRequest extends Request {
  authUser?: AuthTokenPayload;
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
    const authHeader = String(req.headers.authorization || '');
    const queryToken = typeof req.query.token === 'string' ? req.query.token : '';
    const token = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : queryToken.trim();

    if (!token) {
      res.status(401).json({ success: false, error: '로그인이 필요합니다.' });
      return;
    }

    const decoded = jwt.verify(token, JWT_SECRET) as AuthTokenPayload;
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
    next();
  } catch {
    res.status(401).json({ success: false, error: '인증 토큰이 만료되었거나 유효하지 않습니다. 다시 로그인해 주세요.' });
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
