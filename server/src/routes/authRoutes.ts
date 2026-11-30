import { Router, type Request } from 'express';
import crypto from 'crypto';
import os from 'os';
import bcrypt from 'bcryptjs';
import { dbStore, stripUserSecret } from '../db/store.js';
import {
  clearAuthCookie,
  issueAuthToken,
  issueQrPairingToken,
  requireAuth,
  setAuthCookie,
  type AuthenticatedRequest,
} from '../middleware/authMiddleware.js';

export const authRouter = Router();

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const KAKAO_HTTP_TIMEOUT_MS = 15_000;
const MOBILE_QR_COOKIE_MAX_AGE_SEC = 365 * 24 * 60 * 60;

/**
 * OAuth CSRF 방지 state 서명용 비밀키를 반환합니다.
 * - JWT 발급 미들웨어(authMiddleware.ts)와 동일한 환경변수 기준을 사용합니다.
 */
function getOAuthStateSecret(): string {
  return process.env.JWT_SECRET || 'gujefit_dev_secret_key_change_in_prod';
}

/**
 * 카카오 OAuth 2.0 REST API 키 설정 여부를 확인합니다.
 * - 보안 원칙상 키 값은 반드시 환경변수(KAKAO_CLIENT_ID)에서만 읽습니다.
 */
export function isKakaoAuthConfigured(): boolean {
  return Boolean((process.env.KAKAO_CLIENT_ID || '').trim());
}

/**
 * 공개 이메일/아이디 자체 회원가입 허용 여부를 반환합니다.
 * - 카카오 1초 가입이 설정된 환경에서는 무료 체험 어뷰징 방지를 위해 기본 차단하며,
 *   명시적으로 `ALLOW_PUBLIC_EMAIL_SIGNUP=true`가 설정된 경우에만 개방합니다.
 */
export function isPublicEmailSignupEnabled(): boolean {
  return !isKakaoAuthConfigured() || process.env.ALLOW_PUBLIC_EMAIL_SIGNUP === 'true';
}

/**
 * 리버스 프록시(Railway HTTPS)와 로컬 개발 환경을 모두 고려해 현재 서버의 기준 Origin을 계산합니다.
 */
function resolveRequestOrigin(req: Request): string {
  const hostHeader = String(req.get('host') || '').trim();
  const hostOnly = hostHeader.toLowerCase().split(':')[0];
  const isLocalHost =
    hostOnly === 'localhost' || hostOnly === '127.0.0.1' || hostOnly === '::1';

  const envPublicBase = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  const isProdEnvBase = Boolean(
    envPublicBase && !envPublicBase.includes('localhost') && !envPublicBase.includes('127.0.0.1')
  );

  if (!isLocalHost) {
    if (isProdEnvBase) {
      return envPublicBase;
    }
    if (hostOnly === 'gujefit.com' || hostOnly === 'www.gujefit.com') {
      return 'https://www.gujefit.com';
    }
    return `${req.protocol}://${hostHeader}`.replace(/\/+$/, '');
  }

  return `${req.protocol}://${hostHeader || 'localhost:4000'}`.replace(/\/+$/, '');
}

/**
 * OAuth 완료/오류 후 프론트엔드 해시(#kakaoToken / #kakaoError)로 돌아갈 기준 주소를 계산합니다.
 * - 프로덕션에서는 공식 도메인(https://www.gujefit.com), 로컬에서는 상대 경로('')로 현재 브라우저 호스트를 유지합니다.
 */
function resolveFrontendBase(req: Request): string {
  const hostHeader = String(req.get('host') || '').trim();
  const hostOnly = hostHeader.toLowerCase().split(':')[0];
  const isLocalHost =
    hostOnly === 'localhost' || hostOnly === '127.0.0.1' || hostOnly === '::1';

  if (!isLocalHost) {
    return resolveRequestOrigin(req);
  }
  return (process.env.FRONTEND_BASE_URL || '').trim().replace(/\/+$/, '');
}

/**
 * 요청 컨텍스트에 맞는 카카오 OAuth 설정을 환경변수에서만 읽어 반환합니다.
 */
function getKakaoConfig(req: Request): {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
} {
  const clientId = (process.env.KAKAO_CLIENT_ID || '').trim();
  const clientSecret = (process.env.KAKAO_CLIENT_SECRET || '').trim();
  const origin = resolveRequestOrigin(req);
  const redirectUri =
    (process.env.KAKAO_REDIRECT_URI || '').trim() || `${origin}/api/auth/kakao/callback`;
  return { clientId, clientSecret, redirectUri };
}

/**
 * 카카오 인가 화면 URL을 표준 파라미터로 조립합니다.
 */
function buildKakaoAuthorizeUrl(clientId: string, redirectUri: string, state: string): string {
  const authorizeUrl = new URL('https://kauth.kakao.com/oauth/authorize');
  authorizeUrl.searchParams.set('client_id', clientId);
  authorizeUrl.searchParams.set('redirect_uri', redirectUri);
  authorizeUrl.searchParams.set('response_type', 'code');
  authorizeUrl.searchParams.set('state', state);
  return authorizeUrl.toString();
}

export interface VerifiedOAuthState {
  valid: boolean;
  mode: 'login' | 'link';
  linkUserId?: number;
}

/**
 * OAuth CSRF 방지 및 로그인/계정연결 모드 구분을 위한 HMAC-SHA256 서명 state 토큰을 생성합니다.
 * - 형식: `${mode}.${linkUserId}.${timestampMs}.${randomNonceHex}.${hmacSha256Hex}` (유효기간 10분)
 */
export function createSignedOAuthState(
  mode: 'login' | 'link' = 'login',
  linkUserId?: number,
  nowMs: number = Date.now()
): string {
  const ts = String(nowMs);
  const nonce = crypto.randomBytes(12).toString('hex');
  if (mode === 'link') {
    if (!Number.isInteger(linkUserId) || Number(linkUserId) <= 0) {
      throw new Error('카카오 계정 연결을 위한 유효한 사용자 ID가 필요합니다.');
    }
    const payload = `link.${Number(linkUserId)}.${ts}.${nonce}`;
    const sig = crypto.createHmac('sha256', getOAuthStateSecret()).update(payload).digest('hex');
    return `${payload}.${sig}`;
  }
  const uid = Number.isInteger(linkUserId) && Number(linkUserId) > 0 ? Number(linkUserId) : 0;
  const payload = `login.${uid}.${ts}.${nonce}`;
  const sig = crypto.createHmac('sha256', getOAuthStateSecret()).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

/**
 * 콜백으로 전달된 OAuth state 토큰의 형식·만료시간(10분)·HMAC 서명을 상수 시간 비교로 검증합니다.
 * - 기존 3파트 포맷(`ts.nonce.sig`)과 신규 5파트 포맷(`mode.linkUserId.ts.nonce.sig`) 모두 안전 검증합니다.
 */
export function verifySignedOAuthState(
  state: string,
  nowMs: number = Date.now()
): VerifiedOAuthState {
  const invalidResult: VerifiedOAuthState = { valid: false, mode: 'login' };
  if (!state || typeof state !== 'string') return invalidResult;
  const parts = state.split('.');

  let mode: 'login' | 'link' = 'login';
  let linkUserId: number | undefined;
  let tsStr = '';
  let nonce = '';
  let providedSig = '';
  let signedPayload = '';

  if (parts.length === 3) {
    // 기존 3파트 로그인 포맷 하위 호환 (`ts.nonce.sig`)
    [tsStr, nonce, providedSig] = parts;
    signedPayload = `${tsStr}.${nonce}`;
  } else if (parts.length === 5) {
    // 신규 5파트 포맷 (`mode.linkUserId.ts.nonce.sig`)
    const [modeRaw, linkUserIdStr, tsPart, noncePart, sigPart] = parts;
    if (modeRaw !== 'login' && modeRaw !== 'link') return invalidResult;
    if (!/^\d{1,12}$/.test(linkUserIdStr)) return invalidResult;
    const parsedUserId = Number(linkUserIdStr);
    if (modeRaw === 'link') {
      if (!Number.isInteger(parsedUserId) || parsedUserId <= 0) return invalidResult;
      linkUserId = parsedUserId;
    }
    mode = modeRaw;
    tsStr = tsPart;
    nonce = noncePart;
    providedSig = sigPart;
    signedPayload = `${modeRaw}.${linkUserIdStr}.${tsStr}.${nonce}`;
  } else {
    return invalidResult;
  }

  if (
    !/^\d{10,16}$/.test(tsStr) ||
    !/^[a-f0-9]{16,64}$/i.test(nonce) ||
    !/^[a-f0-9]{64}$/i.test(providedSig)
  ) {
    return invalidResult;
  }

  const ts = Number(tsStr);
  if (!Number.isFinite(ts)) return invalidResult;
  const ageMs = nowMs - ts;
  // 시계 미세 오차(최대 60초) 외 미래 타임스탬프와 10분 초과 만료 토큰을 차단합니다.
  if (ageMs < -60_000 || ageMs > OAUTH_STATE_TTL_MS) {
    return invalidResult;
  }

  const expectedSig = crypto
    .createHmac('sha256', getOAuthStateSecret())
    .update(signedPayload)
    .digest('hex');

  const providedBuf = Buffer.from(providedSig, 'hex');
  const expectedBuf = Buffer.from(expectedSig, 'hex');
  if (providedBuf.length !== expectedBuf.length) return invalidResult;
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) return invalidResult;

  return mode === 'link'
    ? { valid: true, mode: 'link', linkUserId }
    : { valid: true, mode: 'login' };
}

/**
 * 카카오 인증 서버 지연으로 요청이 무한 대기하지 않도록 AbortController 타임아웃을 적용합니다.
 */
async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number = KAKAO_HTTP_TIMEOUT_MS
): Promise<globalThis.Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 로컬 개발자모드(localhost) 실행 중 스마트폰으로 QR을 스캔했을 때
 * 휴대폰이 PC 개발 서버에 바로 접속할 수 있도록 내부망 Wi-Fi/랜 사설 IPv4를 탐지합니다.
 */
function detectLocalLanIpv4(): string | null {
  const nets = os.networkInterfaces();
  const candidates: string[] = [];
  for (const name of Object.keys(nets)) {
    // 가상 어댑터(WSL, Hyper-V, VirtualBox 등) 후순위 배제
    if (/vethernet|wsl|docker|vbox|vmware|loopback/i.test(name)) continue;
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        candidates.push(net.address);
      }
    }
  }
  const preferred192 = candidates.find((ip) => ip.startsWith('192.168.'));
  return preferred192 || candidates[0] || null;
}

// 웹 자체 회원가입 (무료 체험 크레딧 자동 지급 — 카카오 OAuth 활성 운영 시 어뷰징 방지 차단)
authRouter.post('/signup', async (req, res) => {
  try {
    if (isKakaoAuthConfigured() && process.env.ALLOW_PUBLIC_EMAIL_SIGNUP !== 'true') {
      res.status(403).json({
        success: false,
        error:
          '무료 체험 어뷰징 방지를 위해 신규 가입은 [카카오로 1초 시작하기]로만 가능합니다. 가입 후 [상점 설정]에서 직원·타 PC용 공용 아이디와 비밀번호를 설정해 사용하실 수 있습니다.',
      });
      return;
    }

    const username = String(req.body?.username || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const shopName = String(req.body?.shopName || '').trim();

    if (!/^[a-zA-Z0-9_]{3,24}$/.test(username)) {
      res.status(400).json({
        success: false,
        error: '아이디는 영문, 숫자, 밑줄(_) 조합 3~24자로 입력해 주세요.',
      });
      return;
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ success: false, error: '올바른 이메일 주소를 입력해 주세요.' });
      return;
    }
    if (password.length < 6) {
      res.status(400).json({ success: false, error: '비밀번호는 6자 이상으로 입력해 주세요.' });
      return;
    }

    const dupUser = await dbStore.findUserByLogin(username);
    if (dupUser) {
      res.status(409).json({ success: false, error: '이미 사용 중인 아이디입니다.' });
      return;
    }
    const dupEmail = await dbStore.findUserByLogin(email);
    if (dupEmail) {
      res.status(409).json({ success: false, error: '이미 가입된 이메일 주소입니다.' });
      return;
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const createdUser = await dbStore.createUser({
      username,
      email,
      passwordHash,
      shopName: shopName || `${username} 스토어`,
    });

    const token = issueAuthToken({
      userId: createdUser.id,
      username: createdUser.username,
      role: createdUser.role,
      purpose: 'web',
    });

    res.status(201).json({
      success: true,
      token,
      user: createdUser,
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || '회원가입 처리 중 오류가 발생했습니다.',
    });
  }
});

// 로그인 (아이디 또는 이메일 지원)
authRouter.post('/login', async (req, res) => {
  try {
    const loginId = String(req.body?.loginId || req.body?.username || '').trim();
    const password = String(req.body?.password || '');

    if (!loginId || !password) {
      res.status(400).json({ success: false, error: '아이디(또는 이메일)와 비밀번호를 입력해 주세요.' });
      return;
    }

    const user = await dbStore.findUserByLogin(loginId);
    if (!user) {
      res.status(401).json({ success: false, error: '일치하는 계정이 없거나 비밀번호가 올바르지 않습니다.' });
      return;
    }

    const matched = await bcrypt.compare(password, user.passwordHash);
    if (!matched) {
      res.status(401).json({ success: false, error: '일치하는 계정이 없거나 비밀번호가 올바르지 않습니다.' });
      return;
    }

    if (user.isSuspended) {
      res.status(403).json({ success: false, error: '이용이 정지된 계정입니다.' });
      return;
    }

    const token = issueAuthToken({
      userId: user.id,
      username: user.username,
      role: user.role,
      purpose: 'web',
    });

    res.json({
      success: true,
      token,
      user: stripUserSecret(user),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '로그인 중 오류가 발생했습니다.' });
  }
});

// 내 프로필 및 실시간 잔여 크레딧 조회
authRouter.get('/me', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const user = await dbStore.findUserById(req.authUser!.userId);
    if (!user) {
      res.status(404).json({ success: false, error: '계정 정보를 찾을 수 없습니다.' });
      return;
    }
    // iOS Safari의 클라이언트 스토리지 7일 정리(ITP) 정책을 보완하기 위해
    // 모바일 QR 365일 페어링 세션은 서버 Set-Cookie 헤더로 365일 쿠키를 자동 갱신합니다.
    if (req.authUser?.purpose === 'mobile_qr' && req.rawAuthToken) {
      setAuthCookie(res, req, req.rawAuthToken, MOBILE_QR_COOKIE_MAX_AGE_SEC);
    }
    res.json({ success: true, user: stripUserSecret(user) });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '프로필 조회 실패' });
  }
});

// 명시적 로그아웃 시 서버 발급 인증 쿠키 만료 처리 (인증 없이도 호출 가능)
authRouter.post('/logout', (req, res) => {
  clearAuthCookie(res, req);
  res.json({ success: true });
});

// 상점 · AI 프롬프트 · 구제로 할인율 · 하단 안내문 설정 저장
authRouter.put('/settings', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const updated = await dbStore.updateUserSettings(req.authUser!.userId, {
      shopName: req.body?.shopName,
      gujeroVendorId: req.body?.gujeroVendorId,
      gujeroDiscountPercent: req.body?.gujeroDiscountPercent,
      customAnalysisPrompt: req.body?.customAnalysisPrompt,
      customCodeRule: req.body?.customCodeRule,
      marketFooterText: req.body?.marketFooterText,
    });
    res.json({ success: true, user: updated });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '설정 저장 실패' });
  }
});

// 직원·타 PC 공용 로그인 아이디/비밀번호 1개 설정 (카카오 연동 및 구제로 Vendor ID 100% 보존)
authRouter.put('/login-credentials', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const loginId = typeof req.body?.loginId === 'string' ? req.body.loginId.trim() : undefined;
    const password = String(req.body?.password || '');

    if (password.length < 6) {
      res.status(400).json({
        success: false,
        error: '비밀번호는 6자 이상으로 입력해 주세요.',
      });
      return;
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const updated = await dbStore.updateLoginCredentials({
      userId: req.authUser!.userId,
      loginId,
      passwordHash,
    });

    const token = issueAuthToken({
      userId: updated.id,
      username: updated.username,
      role: updated.role,
      purpose: 'web',
    });

    res.json({
      success: true,
      token,
      user: updated,
    });
  } catch (err: any) {
    const message = err?.message || '공용 로그인 정보 저장 중 오류가 발생했습니다.';
    const statusCode = message.includes('이미 사용 중인')
      ? 409
      : message.includes('찾을 수 없습니다')
        ? 404
        : message.includes('보호된 슈퍼관리자') ||
            message.includes('영문') ||
            message.includes('kakao_') ||
            message.includes('예약')
          ? 400
          : 500;
    res.status(statusCode).json({
      success: false,
      error: message,
    });
  }
});

// 스마트폰 QR 페어링용 365일 자동로그인 토큰 및 전용 모바일 웹앱 주소 발급
authRouter.post('/qr-token', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const pairToken = issueQrPairingToken({
      userId: req.authUser!.userId,
      username: req.authUser!.username,
      role: req.authUser!.role,
    });
    const envPublicBase = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
    const isProdEnvBase = Boolean(
      envPublicBase && !envPublicBase.includes('localhost') && !envPublicBase.includes('127.0.0.1')
    );

    let resolvedOrigin =
      (isProdEnvBase ? envPublicBase : '') ||
      String(req.body?.clientOrigin || req.headers.origin || '').trim().replace(/\/+$/, '') ||
      `${req.protocol}://${req.get('host')}`;

    try {
      const parsedUrl = new URL(resolvedOrigin);
      if (parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '127.0.0.1') {
        const lanIp = detectLocalLanIpv4();
        if (lanIp) {
          parsedUrl.hostname = lanIp;
          resolvedOrigin = parsedUrl.origin;
        }
      } else if (parsedUrl.hostname.endsWith('gujefit.com')) {
        // 실서비스 도메인에서는 항상 HTTPS + www 정규 주소로 발급
        parsedUrl.protocol = 'https:';
        if (parsedUrl.hostname === 'gujefit.com') {
          parsedUrl.hostname = 'www.gujefit.com';
        }
        resolvedOrigin = parsedUrl.origin;
      }
    } catch {}

    const mobileUrl = `${resolvedOrigin}/m?pairToken=${encodeURIComponent(pairToken)}`;
    res.json({
      success: true,
      pairToken,
      mobileUrl,
      username: req.authUser!.username,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'QR 토큰 생성 실패' });
  }
});

// ==================== 카카오 OAuth 2.0 로그인 (구제로 동일 계정 통합) ====================

// 클라이언트 로그인 화면에서 소셜 로그인 버튼 및 일반 회원가입 노출 여부를 판별하기 위한 프로바이더 상태 조회
authRouter.get('/providers', (_req, res) => {
  res.json({
    success: true,
    kakaoEnabled: isKakaoAuthConfigured(),
    emailSignupEnabled: isPublicEmailSignupEnabled(),
  });
});

// 카카오 인가 화면으로 이동 (CSRF 방지용 서명 state 포함)
authRouter.get('/kakao', (req, res) => {
  const frontendBase = resolveFrontendBase(req);
  const { clientId, redirectUri } = getKakaoConfig(req);

  if (!clientId) {
    res.redirect(
      302,
      `${frontendBase}/#kakaoError=${encodeURIComponent('카카오 로그인이 아직 설정되지 않았습니다.')}`
    );
    return;
  }

  const state = createSignedOAuthState('login');
  const authorizeUrl = buildKakaoAuthorizeUrl(clientId, redirectUri, state);

  res.redirect(302, authorizeUrl);
});

// 기존 로그인 계정에 카카오 OAuth를 연결하기 위한 서명 인가 URL 생성
authRouter.post('/kakao/link-url', requireAuth, (req: AuthenticatedRequest, res) => {
  try {
    const { clientId, redirectUri } = getKakaoConfig(req);
    if (!clientId) {
      res.status(400).json({
        success: false,
        error: '카카오 로그인이 아직 설정되지 않았습니다.',
      });
      return;
    }

    const state = createSignedOAuthState('link', req.authUser!.userId);
    const authorizeUrl = buildKakaoAuthorizeUrl(clientId, redirectUri, state);
    res.json({
      success: true,
      authorizeUrl,
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || '카카오 연결 주소 생성 중 오류가 발생했습니다.',
    });
  }
});

// 카카오 인가 코드 콜백 처리 -> 액세스 토큰 교환 -> 프로필 조회 -> 계정 연결 또는 통합 업서트 -> 리다이렉트
authRouter.get('/kakao/callback', async (req, res) => {
  const frontendBase = resolveFrontendBase(req);
  const redirectWithError = (message: string) => {
    res.redirect(302, `${frontendBase}/#kakaoError=${encodeURIComponent(message)}`);
  };

  try {
    const oauthError = String(req.query.error || '').trim();
    if (oauthError) {
      const userMessage =
        oauthError === 'access_denied'
          ? '카카오 로그인 동의가 취소되었습니다.'
          : '카카오 로그인 인증에 실패했습니다. 다시 시도해 주세요.';
      redirectWithError(userMessage);
      return;
    }

    const code = String(req.query.code || '').trim();
    const state = String(req.query.state || '').trim();
    if (!code) {
      redirectWithError('카카오 인가 코드가 누락되었습니다. 다시 로그인해 주세요.');
      return;
    }
    const stateInfo = verifySignedOAuthState(state);
    if (!stateInfo.valid) {
      redirectWithError('보안 검증(state)이 만료되었거나 유효하지 않습니다. 다시 로그인해 주세요.');
      return;
    }

    const { clientId, clientSecret, redirectUri } = getKakaoConfig(req);
    if (!clientId) {
      redirectWithError('카카오 로그인이 아직 설정되지 않았습니다.');
      return;
    }

    // 1) 인가 코드 -> 카카오 액세스 토큰 교환
    const tokenBody = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      redirect_uri: redirectUri,
      code,
    });
    if (clientSecret) {
      tokenBody.set('client_secret', clientSecret);
    }

    const tokenRes = await fetchWithTimeout('https://kauth.kakao.com/oauth/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8',
      },
      body: tokenBody.toString(),
    });

    const tokenJson = (await tokenRes.json().catch(() => ({}))) as {
      access_token?: string;
      error?: string;
      error_description?: string;
    };

    if (!tokenRes.ok || !tokenJson?.access_token) {
      console.error(
        '[Kakao OAuth Token Error]',
        tokenRes.status,
        tokenJson?.error || 'unknown_error'
      );
      redirectWithError('카카오 인증 토큰 발급에 실패했습니다. 잠시 후 다시 시도해 주세요.');
      return;
    }

    // 2) 카카오 사용자 프로필 조회
    const profileRes = await fetchWithTimeout('https://kapi.kakao.com/v2/user/me', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${tokenJson.access_token}`,
      },
    });

    const profile = (await profileRes.json().catch(() => ({}))) as {
      id?: string | number;
      properties?: { nickname?: string };
      kakao_account?: {
        email?: string;
        profile?: { nickname?: string };
      };
    };

    const kakaoId = String(profile?.id || '').trim();
    if (!profileRes.ok || !kakaoId) {
      console.error('[Kakao OAuth Profile Error]', profileRes.status);
      redirectWithError('카카오 계정 정보를 불러오지 못했습니다. 다시 시도해 주세요.');
      return;
    }

    // 3-A) 기존 일반 계정에 카카오 계정 연결 모드 (`mode === 'link'`)
    if (stateInfo.mode === 'link' && stateInfo.linkUserId) {
      try {
        await dbStore.linkKakaoToUser(stateInfo.linkUserId, kakaoId);
      } catch (linkErr: any) {
        const message =
          linkErr?.message || '카카오 계정 연결 처리 중 오류가 발생했습니다. 다시 시도해 주세요.';
        redirectWithError(message);
        return;
      }
      res.redirect(302, `${frontendBase}/#kakaoLinked=1`);
      return;
    }

    const nickname = String(
      profile?.kakao_account?.profile?.nickname || profile?.properties?.nickname || ''
    ).trim();
    const email = String(profile?.kakao_account?.email || '').trim().toLowerCase();

    // 3-B) 구제로 호환 아이디(kakao_${kakaoId}) 및 슈퍼관리자 권한 자동 통합 업서트
    const { user, isNew } = await dbStore.upsertKakaoUser({
      kakaoId,
      nickname,
      email,
    });

    if (user.isSuspended) {
      redirectWithError('이용이 정지된 계정입니다. 관리자에게 문의해 주세요.');
      return;
    }

    // 4) 구제핏 웹 세션 JWT 발급 후 URL 해시로 안전 전달 (서버 로그·Referer 노출 최소화)
    const token = issueAuthToken({
      userId: user.id,
      username: user.username,
      role: user.role,
      purpose: 'web',
    });

    res.redirect(
      302,
      `${frontendBase}/#kakaoToken=${encodeURIComponent(token)}&kakaoNew=${isNew ? '1' : '0'}`
    );
  } catch (err: any) {
    console.error('[Kakao OAuth Callback Error]', err?.message || 'unknown_error');
    redirectWithError('카카오 로그인 처리 중 일시적인 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.');
  }
});
