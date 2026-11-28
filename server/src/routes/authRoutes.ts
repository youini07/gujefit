import { Router } from 'express';
import os from 'os';
import bcrypt from 'bcryptjs';
import { dbStore, stripUserSecret } from '../db/store.js';
import {
  issueAuthToken,
  issueQrPairingToken,
  requireAuth,
  type AuthenticatedRequest,
} from '../middleware/authMiddleware.js';

export const authRouter = Router();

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

// 웹 자체 회원가입 (무료 체험 크레딧 자동 지급)
authRouter.post('/signup', async (req, res) => {
  try {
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
    res.json({ success: true, user: stripUserSecret(user) });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || '프로필 조회 실패' });
  }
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
