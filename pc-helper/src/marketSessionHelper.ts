/**
 * [pc-helper/src/marketSessionHelper.ts]
 * 구제핏 PC 헬퍼 전용 크롬 디버깅 포트(9322/9323/9324) 및 독립 프로필 세션 영구화·미러링·자동복구 모듈
 *
 * 왜 포트 9322·9323·9324와 ~/gujefit_chrome_profiles/{platform}으로 완전 격리했는가:
 * - 기존 BandAdmin(포트 9222/9223/9224)이나 셀러의 일상 크롬 창과 1%의 충돌도 없이 독립 동작하며,
 * - 절대 taskkill로 전체 chrome.exe를 종료하지 않아 타 업무 세션을 안전하게 보호합니다.
 */

import { app } from 'electron';
import { exec, execSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export type MarketPlatform = 'bunjang' | 'joongna' | 'fruits';
export type JoongnaLoginProvider = 'naver' | 'kakao' | 'phone';
export type MarketUploadDialogPhase = 'prepare' | 'submit' | 'cleanup';

export const MARKET_CDP_PORTS: Record<MarketPlatform, number> = {
  bunjang: 9322,
  joongna: 9323,
  fruits: 9324,
};

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;
const THIRTY_DAYS_SECONDS = 60 * 60 * 24 * 30;

const activeWatchers = new Map<MarketPlatform, NodeJS.Timeout>();
const persistingLocks = new Map<MarketPlatform, boolean>();
const initializedContexts = new WeakSet<any>();
let cachedChromeExePath: string | null = null;

export function getIsolatedChromeProfileDir(platform: MarketPlatform): string {
  return path.join(os.homedir(), 'gujefit_chrome_profiles', platform);
}

export function resolveSystemChromeBinary(): string | null {
  if (cachedChromeExePath && fs.existsSync(cachedChromeExePath)) {
    return cachedChromeExePath;
  }

  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const programFiles = process.env.PROGRAMFILES || 'C:\\Program Files';
  const programFilesX86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';

  const candidates = [
    path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ];

  if (process.platform === 'win32') {
    const regKeys = [
      'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe',
      'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe',
    ];
    for (const rk of regKeys) {
      try {
        const regOut = execSync(`reg query "${rk}" /ve`, {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
          timeout: 2500,
        });
        const m = regOut.match(/REG_SZ\s+(.+\.exe)/i);
        if (m && m[1]) {
          candidates.unshift(m[1].trim().replace(/^"|"$/g, ''));
        }
      } catch {
        // 무시
      }
    }
  }

  for (const cand of candidates) {
    if (cand && fs.existsSync(cand)) {
      cachedChromeExePath = cand;
      return cand;
    }
  }
  return null;
}

/**
 * 구제핏 전용 포트(9322/9323/9324)와 전용 프로필 디렉터리로 독립된 크롬 프로세스를 실행합니다.
 */
export function launchIsolatedChromeInstance(
  platform: MarketPlatform,
  startUrl: string,
  extraFlags: string[] = []
): void {
  const port = MARKET_CDP_PORTS[platform];
  const userDataDir = getIsolatedChromeProfileDir(platform);
  fs.mkdirSync(userDataDir, { recursive: true });

  const baseArgs = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-crash-restore-window',
    '--disable-session-crashed-bubble',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    ...extraFlags,
    startUrl,
  ];

  const chromeExe = resolveSystemChromeBinary();
  if (chromeExe) {
    try {
      const child = spawn(chromeExe, baseArgs, {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      child.unref();
      return;
    } catch (spawnErr) {
      console.warn(`[MarketSession:${platform}] chrome.exe 직접 실행 경고, start 폴백 시도:`, spawnErr);
    }
  }

  const quotedFlags = baseArgs
    .map((arg) => (arg.startsWith('--user-data-dir=') ? `--user-data-dir="${userDataDir}"` : arg === startUrl ? `"${startUrl}"` : arg))
    .join(' ');
  exec(`start "" chrome ${quotedFlags}`, (error) => {
    if (error) {
      console.error(`[MarketSession:${platform}] Chrome 실행 오류:`, error);
    }
  });
}

function getMarketMirrorPath(platform: MarketPlatform): string {
  return path.join(app.getPath('userData'), `gujefit-session-mirror-${platform}.json`);
}

export function loadMarketMirror(platform: MarketPlatform): any | null {
  try {
    const mirrorPath = getMarketMirrorPath(platform);
    if (fs.existsSync(mirrorPath)) {
      const raw = fs.readFileSync(mirrorPath, 'utf-8');
      return JSON.parse(raw);
    }
  } catch (e: any) {
    console.warn(`[MarketSession:${platform}] 미러 파일 로드 실패:`, e?.message);
  }
  return null;
}

function saveMarketMirror(platform: MarketPlatform, data: any): void {
  try {
    const mirrorPath = getMarketMirrorPath(platform);
    const tempPath = `${mirrorPath}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf-8');
    fs.renameSync(tempPath, mirrorPath);
  } catch (e: any) {
    console.warn(`[MarketSession:${platform}] 미러 파일 저장 실패:`, e?.message);
  }
}

/**
 * 크롬 창을 새로 띄우지 않고 디스크 미러 파일만으로 비침습적 세션 상태를 판정합니다 (4초 하트비트용).
 */
export function getQuickWebSessionState(platform: MarketPlatform): 'logged_in' | 'logged_out' | 'unknown' {
  const mirror = loadMarketMirror(platform);
  if (!mirror) {
    const profileDir = getIsolatedChromeProfileDir(platform);
    return fs.existsSync(profileDir) ? 'logged_out' : 'unknown';
  }

  const cookies: any[] = Array.isArray(mirror.cookies) ? mirror.cookies : [];

  if (platform === 'bunjang') {
    const authMap = extractBunjangAuthMap(mirror.origins || [], mirror.bunjangAuthMap || {});
    const hasAuthToken = Boolean(authMap.x_bun_auth_token || authMap.uid);
    const hasBunCookie = cookies.some(
      (c) => String(c?.domain || '').includes('bunjang.co.kr') && /bun_session|x_bun_auth/i.test(String(c?.name || '')) && Boolean(c?.value)
    );
    return hasAuthToken || hasBunCookie ? 'logged_in' : 'logged_out';
  }

  if (platform === 'joongna') {
    const jMap: Record<string, string> = mirror.joongnaAuthMap || {};
    const hasJToken = Object.keys(jMap).some((k) => /token|auth|user|member|seq/i.test(k) && Boolean(jMap[k]));
    const hasJoongnaAuthCookie = cookies.some(
      (c) =>
        (String(c?.domain || '').includes('joongna.com') && /token|session|auth|user|jno/i.test(String(c?.name || '')) && Boolean(c?.value)) ||
        (String(c?.domain || '').includes('naver.com') && c?.name === 'NID_AUT' && Boolean(c?.value)) ||
        (String(c?.domain || '').includes('kakao.com') && (c?.name === '_karmt' || c?.name === '_kawlt') && Boolean(c?.value))
    );
    return hasJToken || hasJoongnaAuthCookie ? 'logged_in' : 'logged_out';
  }

  if (platform === 'fruits') {
    const fMap: Record<string, string> = mirror.fruitsAuthMap || {};
    const hasSecure = Object.keys(fMap).some((k) => (k.startsWith('@secure.') || /token|auth/i.test(k)) && Boolean(fMap[k]));
    const hasFruitsCookie = cookies.some(
      (c) => String(c?.domain || '').includes('fruitsfamily.com') && /token|session|auth|connect\.sid/i.test(String(c?.name || '')) && Boolean(c?.value)
    );
    return hasSecure || hasFruitsCookie ? 'logged_in' : 'logged_out';
  }

  return 'unknown';
}

function toLongLivedCookies(cookies: any[]): { all: any[]; updated: any[] } {
  const nowSec = Math.floor(Date.now() / 1000);
  const oneYearLater = nowSec + ONE_YEAR_SECONDS;
  const minAcceptableExpiry = nowSec + THIRTY_DAYS_SECONDS;

  const all: any[] = [];
  const updated: any[] = [];

  for (const c of cookies || []) {
    if (!c || !c.name || !c.value) continue;
    const isVolatileOrShort =
      c.expires === -1 ||
      c.expires === undefined ||
      c.expires <= 0 ||
      c.expires < minAcceptableExpiry;

    if (isVolatileOrShort) {
      const extended = { ...c, expires: oneYearLater };
      all.push(extended);
      updated.push(extended);
    } else {
      all.push(c);
    }
  }

  return { all, updated };
}

function isValidBunjangSak(val: any): boolean {
  const s = String(val || '').trim();
  return s.length >= 16 && s !== '1';
}

function extractBunjangAuthMap(origins: any[], fallbackAuthMap: Record<string, string> = {}): Record<string, string> {
  const authKeys = ['x_bun_auth_token', '__sak', 'clientToken', 'uid', '@bgzt/utils/buid'];
  const merged: Record<string, string> = { ...fallbackAuthMap };
  if (merged.__sak && !isValidBunjangSak(merged.__sak)) {
    delete merged.__sak;
  }

  if (!Array.isArray(origins)) return merged;

  for (const originObj of origins) {
    const originUrl = String(originObj?.origin || '');
    if (!originUrl.includes('bunjang.co.kr')) continue;
    const ls = Array.isArray(originObj?.localStorage) ? originObj.localStorage : [];
    for (const item of ls) {
      if (!authKeys.includes(item?.name) || !item?.value) continue;
      const val = String(item.value).trim();
      if (!val) continue;
      if (item.name === '__sak' && !isValidBunjangSak(val)) continue;
      merged[item.name] = val;
    }
  }
  return merged;
}

export async function syncBunjangLocalStorageAcrossPages(
  context: any,
  mirrorAuthMap: Record<string, string> = {}
): Promise<Record<string, string>> {
  const authKeys = ['x_bun_auth_token', '__sak', 'clientToken', 'uid', '@bgzt/utils/buid'];
  const collected: Record<string, string> = { ...mirrorAuthMap };
  if (collected.__sak && !isValidBunjangSak(collected.__sak)) {
    delete collected.__sak;
  }

  try {
    const pages = context.pages();
    for (const p of pages) {
      const url = p.url();
      if (!url.includes('bunjang.co.kr') || url.includes('globalbunjang.com')) continue;
      try {
        const pageAuth = await p.evaluate(async (keys: string[]) => {
          const res: Record<string, string> = {};
          for (const k of keys) {
            const v = window.localStorage.getItem(k);
            if (v && v.trim() !== '') {
              if (k === '__sak' && v.trim() === '1') {
                window.localStorage.removeItem('__sak');
                continue;
              }
              res[k] = v.trim();
            }
          }
          try {
            const resp = await fetch('https://api.bunjang.co.kr/api/session/v1/session', {
              method: 'GET',
              credentials: 'include',
              headers: { Accept: 'application/json, text/plain, */*' },
            });
            if (resp.ok) {
              const json = await resp.json();
              if (json?.data?.login === true) {
                if (json.data.token && String(json.data.token).trim()) {
                  const tokenStr = String(json.data.token).trim();
                  res['x_bun_auth_token'] = tokenStr;
                  window.localStorage.setItem('x_bun_auth_token', tokenStr);
                }
                if (json.data.uid) {
                  const uidStr = String(json.data.uid).trim();
                  res['uid'] = uidStr;
                  window.localStorage.setItem('uid', uidStr);
                }
              }
            }
          } catch {}
          return res;
        }, authKeys);

        if (pageAuth) {
          if (pageAuth.x_bun_auth_token) {
            collected.x_bun_auth_token = pageAuth.x_bun_auth_token;
          }
          for (const [k, v] of Object.entries(pageAuth)) {
            if (!v) continue;
            if (k === '__sak' && !isValidBunjangSak(v)) continue;
            collected[k] = v as string;
          }
        }
      } catch {}
    }

    if (collected.x_bun_auth_token || collected.uid || collected['@bgzt/utils/buid']) {
      for (const p of pages) {
        const url = p.url();
        if (!url.includes('bunjang.co.kr') || url.includes('globalbunjang.com')) continue;
        try {
          await p.evaluate((authMap: Record<string, string>) => {
            for (const [k, v] of Object.entries(authMap)) {
              if (k === '__sak' && v === '1') continue;
              if (v && window.localStorage.getItem(k) !== v) {
                window.localStorage.setItem(k, v);
              }
            }
          }, collected);
        } catch {}
      }
    }
  } catch {}

  return collected;
}

export async function reviveBunjangSessionIfNeeded(
  page: any,
  context: any
): Promise<{ loggedIn: boolean; revived: boolean }> {
  if (!page || !context) return { loggedIn: false, revived: false };
  try {
    const mirror = loadMarketMirror('bunjang');
    const mirrorAuthMap = extractBunjangAuthMap(mirror?.origins || [], mirror?.bunjangAuthMap || {});
    const backupToken =
      mirrorAuthMap.x_bun_auth_token ||
      (isValidBunjangSak(mirrorAuthMap.__sak) ? mirrorAuthMap.__sak : '') ||
      '';

    const status = await page.evaluate(async (fallbackToken: string) => {
      try {
        const checkResp = await fetch('https://api.bunjang.co.kr/api/session/v1/session', {
          method: 'GET',
          credentials: 'include',
          headers: { Accept: 'application/json, text/plain, */*' },
        });
        if (checkResp.ok) {
          const checkJson = await checkResp.json();
          if (checkJson?.data?.login === true) {
            const activeToken = String(checkJson?.data?.token || '').trim();
            if (activeToken) {
              window.localStorage.setItem('x_bun_auth_token', activeToken);
            }
            if (checkJson?.data?.uid) {
              window.localStorage.setItem('uid', String(checkJson.data.uid));
            }
            return { loggedIn: true, revived: false, token: activeToken };
          }
        }

        const localToken = String(window.localStorage.getItem('x_bun_auth_token') || '').trim();
        const tokenToUse = localToken || String(fallbackToken || '').trim();
        if (!tokenToUse || tokenToUse === '1') {
          return { loggedIn: false, revived: false, token: '' };
        }

        const loginResp = await fetch('https://api.bunjang.co.kr/api/session/v1/login', {
          method: 'POST',
          credentials: 'include',
          headers: {
            Accept: 'application/json, text/plain, */*',
            'Content-Type': 'application/json',
            'X-BUN-AUTH-TOKEN': tokenToUse,
          },
        });

        if (loginResp.ok) {
          const verifyResp = await fetch('https://api.bunjang.co.kr/api/session/v1/session', {
            method: 'GET',
            credentials: 'include',
            headers: { Accept: 'application/json, text/plain, */*' },
          });
          if (verifyResp.ok) {
            const verifyJson = await verifyResp.json();
            if (verifyJson?.data?.login === true) {
              const newToken = String(verifyJson?.data?.token || tokenToUse).trim();
              window.localStorage.setItem('x_bun_auth_token', newToken);
              if (verifyJson?.data?.uid) {
                window.localStorage.setItem('uid', String(verifyJson.data.uid));
              }
              return { loggedIn: true, revived: true, token: newToken };
            }
          }
        }
        return { loggedIn: false, revived: false, token: '' };
      } catch {
        return { loggedIn: false, revived: false, token: '' };
      }
    }, backupToken);

    if (status?.loggedIn) {
      if (status.revived) {
        console.log('[MarketSession:bunjang] X-BUN-AUTH-TOKEN으로 만료된 번개장터 서버 세션을 자동 복구했습니다.');
      }
      await persistMarketSession(context, 'bunjang');
      return { loggedIn: true, revived: Boolean(status.revived) };
    }
  } catch (e: any) {
    console.warn('[MarketSession:bunjang] 토큰 기반 세션 자동 복구 점검 중 경고:', e?.message);
  }
  return { loggedIn: false, revived: false };
}

async function autoCheckKeepLoggedInOnSocialPages(context: any): Promise<void> {
  try {
    const pages = context.pages();
    for (const p of pages) {
      const url = p.url();
      if (url.includes('nid.naver.com')) {
        await p
          .evaluate(() => {
            const keepCheckbox = document.querySelector('#keep, input[name="nvlong"]') as HTMLInputElement | null;
            if (keepCheckbox && !keepCheckbox.checked) {
              keepCheckbox.click();
              keepCheckbox.checked = true;
              keepCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
            }
            const keepElem = document.querySelector('.keep_check, #login_keep_wrap .input_keep');
            if (keepElem && !keepElem.classList.contains('on') && keepCheckbox && !keepCheckbox.checked) {
              (keepElem as HTMLElement).click();
            }
          })
          .catch(() => {});
      } else if (url.includes('accounts.kakao.com')) {
        await p
          .evaluate(() => {
            const kakaoKeep = document.querySelector(
              'input[name="saveSignedIn"], input#staySignedIn--2, input[type="checkbox"][name*="SignedIn"], input[type="checkbox"][id*="staySignedIn"]'
            ) as HTMLInputElement | null;
            if (kakaoKeep && !kakaoKeep.checked) {
              kakaoKeep.click();
            }
          })
          .catch(() => {});
      }
    }
  } catch {}
}

export async function persistMarketSession(context: any, platform: MarketPlatform): Promise<boolean> {
  if (!context) return false;
  if (persistingLocks.get(platform)) return false;
  persistingLocks.set(platform, true);
  try {
    await autoCheckKeepLoggedInOnSocialPages(context);

    const existingMirror = loadMarketMirror(platform);
    const rawCookies = await context.cookies().catch(() => []);

    const { all: persistentCookies, updated: updatedCookies } = toLongLivedCookies(rawCookies || []);
    if (updatedCookies.length > 0) {
      await context.addCookies(updatedCookies).catch(() => {});
    }

    const currentCookieKeys = new Set(persistentCookies.map((c) => `${c.domain}|${c.name}`));
    const mergedCookies = [...persistentCookies];
    if (existingMirror && Array.isArray(existingMirror.cookies)) {
      for (const oldCookie of existingMirror.cookies) {
        const key = `${oldCookie.domain}|${oldCookie.name}`;
        if (!currentCookieKeys.has(key) && oldCookie.value) {
          if (/(naver\.com|kakao\.com|bunjang\.co\.kr|joongna\.com|fruitsfamily\.com)/.test(String(oldCookie.domain || ''))) {
            mergedCookies.push(oldCookie);
          }
        }
      }
    }

    const origins: any[] = Array.isArray(existingMirror?.origins)
      ? JSON.parse(JSON.stringify(existingMirror.origins)).filter((o: any) =>
          /(bunjang\.co\.kr|joongna\.com|fruitsfamily\.com|naver\.com|kakao\.com)/.test(String(o?.origin || ''))
        )
      : [];
    let bunjangAuthMap: Record<string, string> = existingMirror?.bunjangAuthMap || {};
    let fruitsAuthMap: Record<string, string> = existingMirror?.fruitsAuthMap || {};
    let joongnaAuthMap: Record<string, string> = existingMirror?.joongnaAuthMap || {};

    if (platform === 'fruits') {
      fruitsAuthMap = await syncFruitsLocalStorageAcrossPages(context, fruitsAuthMap);
    }
    if (platform === 'joongna') {
      joongnaAuthMap = await syncJoongnaLocalStorageAcrossPages(context, joongnaAuthMap, mergedCookies);
    }
    if (platform === 'bunjang') {
      bunjangAuthMap = extractBunjangAuthMap(origins, bunjangAuthMap);
      bunjangAuthMap = await syncBunjangLocalStorageAcrossPages(context, bunjangAuthMap);

      if (Object.keys(bunjangAuthMap).length > 0) {
        for (const targetOrigin of ['https://bunjang.co.kr', 'https://m.bunjang.co.kr']) {
          let originEntry = origins.find((o: any) => o.origin === targetOrigin);
          if (!originEntry) {
            originEntry = { origin: targetOrigin, localStorage: [] };
            origins.push(originEntry);
          }
          if (!Array.isArray(originEntry.localStorage)) {
            originEntry.localStorage = [];
          }
          originEntry.localStorage = originEntry.localStorage.filter(
            (item: any) => !(item?.name === '__sak' && String(item?.value || '').trim() === '1')
          );
          for (const [k, v] of Object.entries(bunjangAuthMap)) {
            if (!v) continue;
            if (k === '__sak' && !isValidBunjangSak(v)) continue;
            const existingItem = originEntry.localStorage.find((item: any) => item.name === k);
            if (existingItem) {
              existingItem.value = v;
            } else {
              originEntry.localStorage.push({ name: k, value: v });
            }
          }
        }
      }
    }

    if (
      mergedCookies.length > 0 ||
      (platform === 'fruits' && Object.keys(fruitsAuthMap).length > 0) ||
      (platform === 'joongna' && Object.keys(joongnaAuthMap).length > 0)
    ) {
      saveMarketMirror(platform, {
        updatedAt: new Date().toISOString(),
        cookies: mergedCookies,
        origins,
        bunjangAuthMap: platform === 'bunjang' ? bunjangAuthMap : undefined,
        fruitsAuthMap: platform === 'fruits' ? fruitsAuthMap : undefined,
        joongnaAuthMap: platform === 'joongna' ? joongnaAuthMap : undefined,
      });
    }
    return true;
  } catch (e: any) {
    console.warn(`[MarketSession:${platform}] 세션 영구화 처리 중 경고:`, e?.message);
    return false;
  } finally {
    persistingLocks.set(platform, false);
  }
}

export async function restoreMarketSessionIfNeeded(context: any, platform: MarketPlatform): Promise<void> {
  if (!context) return;
  try {
    const mirror = loadMarketMirror(platform);
    const currentCookies = await context.cookies().catch(() => []);
    const currentCookieMap = new Map<string, any>();
    for (const c of currentCookies) {
      currentCookieMap.set(`${c.domain}|${c.name}`, c);
    }

    const cookiesToRestore: any[] = [];
    if (mirror && Array.isArray(mirror.cookies)) {
      const { all: normalizedMirrorCookies } = toLongLivedCookies(mirror.cookies);
      for (const mc of normalizedMirrorCookies) {
        const key = `${mc.domain}|${mc.name}`;
        const existing = currentCookieMap.get(key);
        if (!existing || existing.expires === -1) {
          cookiesToRestore.push(mc);
        }
      }
    }

    const { updated: volatileCurrent } = toLongLivedCookies(currentCookies);
    const combinedToAdd = [...cookiesToRestore, ...volatileCurrent];
    if (combinedToAdd.length > 0) {
      await context.addCookies(combinedToAdd).catch(() => {});
      console.log(`[MarketSession:${platform}] 영구 쿠키 ${combinedToAdd.length}개 복원/연장 완료`);
    }

    if (!initializedContexts.has(context)) {
      initializedContexts.add(context);
      const bunjangAuthMap = extractBunjangAuthMap(mirror?.origins || [], mirror?.bunjangAuthMap || {});
      const fruitsAuthMap: Record<string, string> = mirror?.fruitsAuthMap || {};
      const joongnaAuthMap: Record<string, string> = mirror?.joongnaAuthMap || {};

      await context
        .addInitScript(
          (payload: {
            platform: string;
            bunjangAuthMap: Record<string, string>;
            fruitsAuthMap: Record<string, string>;
            joongnaAuthMap: Record<string, string>;
          }) => {
            try {
              const host = window.location.hostname;

              if (payload.platform === 'bunjang' && host.endsWith('bunjang.co.kr') && !host.includes('globalbunjang')) {
                if (window.localStorage.getItem('__sak') === '1') {
                  window.localStorage.removeItem('__sak');
                }
                const map = payload.bunjangAuthMap || {};
                for (const [k, v] of Object.entries(map)) {
                  if (k === '__sak' && v === '1') continue;
                  if (v && !window.localStorage.getItem(k)) {
                    window.localStorage.setItem(k, v);
                  }
                }
              }

              if (payload.platform === 'joongna' && host.endsWith('joongna.com')) {
                const jMap = payload.joongnaAuthMap || {};
                for (const [k, v] of Object.entries(jMap)) {
                  if (v && !window.localStorage.getItem(k)) {
                    window.localStorage.setItem(k, v);
                  }
                }
                const savedProvider =
                  window.localStorage.getItem('gujefit_joongna_login_provider') ||
                  jMap['gujefit_joongna_login_provider'] ||
                  jMap['bandadmin_joongna_login_provider'];
                if (savedProvider) {
                  window.localStorage.setItem('gujefit_joongna_login_provider', savedProvider);
                  window.localStorage.setItem('loginType', savedProvider);
                } else if (!window.localStorage.getItem('loginType')) {
                  window.localStorage.setItem('loginType', 'naver');
                }

                window.addEventListener(
                  'click',
                  (ev) => {
                    try {
                      const target = ev.target as HTMLElement | null;
                      if (!target) return;
                      const clickable = target.closest('button, a, [role="button"], div') as HTMLElement | null;
                      const text = String((clickable || target).textContent || '').trim();
                      if (text.includes('네이버로 시작하기')) {
                        window.localStorage.setItem('gujefit_joongna_login_provider', 'naver');
                        window.localStorage.setItem('loginType', 'naver');
                      } else if (text.includes('카카오로 시작하기')) {
                        window.localStorage.setItem('gujefit_joongna_login_provider', 'kakao');
                        window.localStorage.setItem('loginType', 'kakao');
                      } else if (text.includes('휴대폰번호로 시작하기')) {
                        window.localStorage.setItem('gujefit_joongna_login_provider', 'phone');
                        window.localStorage.setItem('loginType', 'phone');
                      }
                    } catch {}
                  },
                  true
                );
              }

              if (payload.platform === 'fruits' && host.endsWith('fruitsfamily.com')) {
                const fMap = payload.fruitsAuthMap || {};
                for (const [k, v] of Object.entries(fMap)) {
                  if (v && !window.localStorage.getItem(k)) {
                    window.localStorage.setItem(k, v);
                  }
                }
              }

              if (host === 'nid.naver.com') {
                window.addEventListener('DOMContentLoaded', () => {
                  const keep = document.querySelector('#keep, input[name="nvlong"]') as HTMLInputElement | null;
                  if (keep && !keep.checked) {
                    keep.click();
                    keep.checked = true;
                  }
                });
              }
            } catch {}
          },
          { platform, bunjangAuthMap, fruitsAuthMap, joongnaAuthMap }
        )
        .catch(() => {});
    }

    if (platform === 'bunjang') {
      const bunjangAuthMap = extractBunjangAuthMap(mirror?.origins || [], mirror?.bunjangAuthMap || {});
      await syncBunjangLocalStorageAcrossPages(context, bunjangAuthMap);
    } else if (platform === 'fruits') {
      const fruitsAuthMap: Record<string, string> = mirror?.fruitsAuthMap || {};
      await syncFruitsLocalStorageAcrossPages(context, fruitsAuthMap);
    } else if (platform === 'joongna') {
      const joongnaAuthMap: Record<string, string> = mirror?.joongnaAuthMap || {};
      await syncJoongnaLocalStorageAcrossPages(context, joongnaAuthMap, currentCookies);
    }
  } catch (e: any) {
    console.warn(`[MarketSession:${platform}] 세션 복원 중 경고:`, e?.message);
  }
}

export function inferJoongnaProviderFromData(
  authMap: Record<string, string> = {},
  cookies: any[] = []
): JoongnaLoginProvider | null {
  const normalizeProvider = (raw?: string | null): JoongnaLoginProvider | null => {
    if (!raw) return null;
    const lower = String(raw).toLowerCase().trim();
    if (lower.includes('kakao')) return 'kakao';
    if (lower.includes('phone') || lower.includes('mobile') || lower.includes('sms') || lower.includes('휴대폰')) return 'phone';
    if (lower.includes('naver')) return 'naver';
    return null;
  };

  const explicit = normalizeProvider(
    authMap['gujefit_joongna_login_provider'] || authMap['bandadmin_joongna_login_provider']
  );
  if (explicit) return explicit;

  for (const [k, v] of Object.entries(authMap)) {
    if (k === 'loginType' || k === 'gujefit_joongna_login_provider' || k === 'bandadmin_joongna_login_provider') continue;
    if (/login|provider|social|oauth|auth/i.test(k)) {
      const detected = normalizeProvider(v);
      if (detected) return detected;
    }
  }

  const hasNaverOAuth = cookies.some(
    (c: any) =>
      String(c?.domain || '').includes('naver.com') &&
      (c?.name === 'NID_AUT' || c?.name === 'NID_SES') &&
      Boolean(c?.value)
  );
  const hasKakaoOAuth = cookies.some(
    (c: any) =>
      String(c?.domain || '').includes('kakao.com') &&
      (c?.name === '_karmt' || c?.name === '_kawlt' || c?.name === '_kadu' || c?.name === '_maldive_oauth_prt') &&
      Boolean(c?.value)
  );

  if (hasKakaoOAuth && !hasNaverOAuth) return 'kakao';
  if (hasNaverOAuth && !hasKakaoOAuth) return 'naver';
  if (hasNaverOAuth && hasKakaoOAuth) {
    return normalizeProvider(authMap['loginType']) || 'naver';
  }

  return normalizeProvider(authMap['loginType']);
}

export async function syncJoongnaLocalStorageAcrossPages(
  context: any,
  mirrorAuthMap: Record<string, string> = {},
  knownCookies: any[] = []
): Promise<Record<string, string>> {
  const collected: Record<string, string> = { ...mirrorAuthMap };
  try {
    const pages = context.pages();
    for (const p of pages) {
      const url = p.url();
      if (url.includes('nid.naver.com')) {
        collected['gujefit_joongna_login_provider'] = 'naver';
        collected['loginType'] = 'naver';
      } else if (url.includes('accounts.kakao.com') || url.includes('kauth.kakao.com')) {
        collected['gujefit_joongna_login_provider'] = 'kakao';
        collected['loginType'] = 'kakao';
      }
      if (!url.includes('joongna.com')) continue;
      try {
        const pageLs = await p.evaluate(() => {
          const out: Record<string, string> = {};
          for (let i = 0; i < window.localStorage.length; i++) {
            const k = window.localStorage.key(i);
            if (!k) continue;
            if (k.startsWith('_gcl') || k.startsWith('_ga') || k.startsWith('_cl')) continue;
            const v = window.localStorage.getItem(k);
            if (v && v.trim() !== '' && v.length < 8192) {
              out[k] = v;
            }
          }
          return out;
        });
        if (pageLs && Object.keys(pageLs).length > 0) {
          for (const [k, v] of Object.entries(pageLs)) {
            if (v) collected[k] = v as string;
          }
        }
      } catch {}
    }

    const inferred = inferJoongnaProviderFromData(collected, knownCookies);
    if (inferred && !collected['gujefit_joongna_login_provider']) {
      collected['gujefit_joongna_login_provider'] = inferred;
      collected['loginType'] = inferred;
    }

    if (Object.keys(collected).length > 0) {
      for (const p of pages) {
        if (!p.url().includes('joongna.com')) continue;
        try {
          await p.evaluate((authMap: Record<string, string>) => {
            for (const [k, v] of Object.entries(authMap)) {
              if (v && !window.localStorage.getItem(k)) {
                window.localStorage.setItem(k, v);
              }
            }
            if (authMap['gujefit_joongna_login_provider']) {
              window.localStorage.setItem('gujefit_joongna_login_provider', authMap['gujefit_joongna_login_provider']);
              window.localStorage.setItem('loginType', authMap['gujefit_joongna_login_provider']);
            }
          }, collected);
        } catch {}
      }
    }
  } catch {}
  return collected;
}

export async function detectJoongnaLoginProviderOrder(
  context: any,
  page?: any
): Promise<JoongnaLoginProvider[]> {
  const mirror = loadMarketMirror('joongna');
  const cookies = (await context?.cookies?.().catch(() => [])) || [];
  const allCookies = [...cookies, ...(Array.isArray(mirror?.cookies) ? mirror.cookies : [])];
  const authMap: Record<string, string> = { ...(mirror?.joongnaAuthMap || {}) };

  if (page && String(page.url() || '').includes('joongna.com')) {
    try {
      const pageLs = await page.evaluate(() => {
        const out: Record<string, string> = {};
        for (let i = 0; i < window.localStorage.length; i++) {
          const k = window.localStorage.key(i);
          if (!k) continue;
          const v = window.localStorage.getItem(k);
          if (v) out[k] = v;
        }
        return out;
      });
      Object.assign(authMap, pageLs || {});
    } catch {}
  }

  const primary = inferJoongnaProviderFromData(authMap, allCookies) || 'naver';
  const order: JoongnaLoginProvider[] = [primary];

  const hasNaverOAuth = allCookies.some(
    (c: any) =>
      String(c?.domain || '').includes('naver.com') &&
      (c?.name === 'NID_AUT' || c?.name === 'NID_SES') &&
      Boolean(c?.value)
  );
  const hasKakaoOAuth = allCookies.some(
    (c: any) =>
      String(c?.domain || '').includes('kakao.com') &&
      (c?.name === '_karmt' || c?.name === '_kawlt' || c?.name === '_kadu' || c?.name === '_maldive_oauth_prt') &&
      Boolean(c?.value)
  );

  if (hasNaverOAuth && !order.includes('naver')) order.push('naver');
  if (hasKakaoOAuth && !order.includes('kakao')) order.push('kakao');
  if (!order.includes('naver')) order.push('naver');
  if (!order.includes('kakao')) order.push('kakao');
  if (!order.includes('phone')) order.push('phone');

  return order;
}

export async function syncFruitsLocalStorageAcrossPages(
  context: any,
  mirrorAuthMap: Record<string, string> = {}
): Promise<Record<string, string>> {
  const collected: Record<string, string> = { ...mirrorAuthMap };
  try {
    const pages = context.pages();
    for (const p of pages) {
      const url = p.url();
      if (!url.includes('fruitsfamily.com')) continue;
      try {
        const pageLs = await p.evaluate(() => {
          const out: Record<string, string> = {};
          for (let i = 0; i < window.localStorage.length; i++) {
            const k = window.localStorage.key(i);
            if (!k) continue;
            if (k.startsWith('_gcl') || k.startsWith('_ga') || k.startsWith('_cl')) continue;
            const v = window.localStorage.getItem(k);
            if (v && v.trim() !== '' && v.length < 8192) {
              out[k] = v;
            }
          }
          return out;
        });
        if (pageLs && Object.keys(pageLs).length > 0) {
          for (const [k, v] of Object.entries(pageLs)) {
            if (v) collected[k] = v as string;
          }
        }
      } catch {}
    }

    const hasSecureToken = Object.keys(collected).some((k) => k.startsWith('@secure.'));
    if (hasSecureToken) {
      for (const p of pages) {
        const url = p.url();
        if (!url.includes('fruitsfamily.com')) continue;
        try {
          await p.evaluate((authMap: Record<string, string>) => {
            for (const [k, v] of Object.entries(authMap)) {
              if (v && !window.localStorage.getItem(k)) {
                window.localStorage.setItem(k, v);
              }
            }
          }, collected);
        } catch {}
      }
    }
  } catch {}
  return collected;
}

export function startMarketSessionWatcher(browser: any, context: any, platform: MarketPlatform): void {
  if (!browser || !context) return;

  const existingTimer = activeWatchers.get(platform);
  if (existingTimer) {
    clearInterval(existingTimer);
    activeWatchers.delete(platform);
  }

  const timer = setInterval(async () => {
    if (persistingLocks.get(platform)) return;
    try {
      if (!browser.isConnected()) {
        clearInterval(timer);
        activeWatchers.delete(platform);
        return;
      }
      await persistMarketSession(context, platform);
    } catch {
      clearInterval(timer);
      activeWatchers.delete(platform);
    }
  }, 15000);

  activeWatchers.set(platform, timer);

  if (!browser.__marketDisconnectHooked) {
    browser.__marketDisconnectHooked = true;
    browser.once('disconnected', () => {
      const t = activeWatchers.get(platform);
      if (t) {
        clearInterval(t);
        activeWatchers.delete(platform);
      }
      persistingLocks.set(platform, false);
    });
  }
}

export async function acquireSingleMarketPage(context: any): Promise<any> {
  if (!context) throw new Error('브라우저 컨텍스트가 없습니다.');
  const pages = context.pages().filter((p: any) => !p.isClosed());
  if (pages.length === 0) {
    return await context.newPage();
  }
  const OAUTH_POPUP_URL_RE = /(nid\.naver\.com|accounts\.kakao\.com|kauth\.kakao\.com|nice\.checkplus|passauth|cert)/i;
  const nonOAuthPages = pages.filter((p: any) => !OAUTH_POPUP_URL_RE.test(String(p.url?.() || '')));
  const primaryPage = nonOAuthPages.length > 0 ? nonOAuthPages[0] : pages[0];

  for (const extraPage of pages) {
    if (extraPage === primaryPage) continue;
    if (OAUTH_POPUP_URL_RE.test(String(extraPage.url?.() || ''))) continue;
    const acceptBeforeUnload = (d: any) => d.accept().catch(() => {});
    try {
      extraPage.on('dialog', acceptBeforeUnload);
      await Promise.race([
        extraPage.close().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 2500)),
      ]);
    } finally {
      try {
        extraPage.off('dialog', acceptBeforeUnload);
      } catch {}
    }
  }
  return primaryPage;
}

const DRAFT_RESTORE_CONFIRM_RE =
  /(이어서|이어\s*쓰|계속\s*작성|불러오|불러올|복원|작성\s*중이던|작성하던|이전에\s*작성|임시\s*저장된|임시저장\s*글|임시저장본|작성\s*중인\s*(글|상품|내용|게시글)이\s*있|draft)/i;
const DRAFT_SAVE_CONFIRM_RE = /(임시\s*저장\s*하시|임시저장하시)/i;
const LEAVE_OR_DISCARD_CONFIRM_RE = /(벗어나|나가시|이동하시|저장되지\s*않|사라집|폐기|취소하시|그만)/i;
const DELETE_OR_RESET_CONFIRM_RE = /(삭제|지우|초기화|제거)/i;
const DIRTY_MARKET_FORM_URL_RE = /\/(upload|products\/new|products\/edit|product\/form)(\b|\/|\?|$)/i;

export async function handleMarketUploadDialog(
  dialog: any,
  options?: {
    phase?: MarketUploadDialogPhase;
    platformLabel?: string;
    onMessage?: (msg: string, type: string, action: 'accept' | 'dismiss') => void;
  }
): Promise<'accept' | 'dismiss'> {
  const phase: MarketUploadDialogPhase = options?.phase || 'prepare';
  const label = options?.platformLabel || 'Market RPA';
  const type = String(dialog?.type?.() || '').toLowerCase();
  const msg = String(dialog?.message?.() || '');

  let action: 'accept' | 'dismiss' = 'accept';

  if (type === 'beforeunload' || type === 'alert') {
    action = 'accept';
  } else if (type === 'prompt') {
    action = 'dismiss';
  } else if (type === 'confirm') {
    const isDraftRestore =
      DRAFT_RESTORE_CONFIRM_RE.test(msg) &&
      !(LEAVE_OR_DISCARD_CONFIRM_RE.test(msg) && !/(이어서|불러오|복원)/i.test(msg));
    const isDraftSave = DRAFT_SAVE_CONFIRM_RE.test(msg);

    if (isDraftRestore || isDraftSave) {
      action = 'dismiss';
    } else if (phase === 'submit') {
      action = 'accept';
    } else if (phase === 'cleanup') {
      action = LEAVE_OR_DISCARD_CONFIRM_RE.test(msg) ? 'accept' : 'dismiss';
    } else {
      action =
        LEAVE_OR_DISCARD_CONFIRM_RE.test(msg) || DELETE_OR_RESET_CONFIRM_RE.test(msg)
          ? 'accept'
          : 'dismiss';
    }
  }

  console.log(`[${label} Dialog] phase=${phase} type=${type} action=${action} msg="${msg}"`);
  try {
    options?.onMessage?.(msg, type, action);
  } catch {}

  if (action === 'dismiss') {
    await dialog.dismiss().catch(() => {});
  } else {
    await dialog.accept().catch(() => {});
  }
  return action;
}

export async function dismissInPageDraftModal(page: any, platformLabel: string = 'Market RPA'): Promise<boolean> {
  if (!page || page.isClosed?.()) return false;
  try {
    const clickedText: string | null = await page.evaluate(() => {
      const draftModalRe =
        /(임시\s*저장|이어서\s*작성|이어쓰기|이어\s*쓰기|작성\s*중인\s*(상품|글|게시글|내용)|작성하던\s*(상품|글|내용)|불러오시겠|복원하시겠)/i;
      const preferredFreshRe = /^(새로\s*작성(하기)?|새로\s*등록(하기)?|새로\s*쓰기|새로하기|새\s*글\s*작성|초기화)$/i;
      const rejectBtnRe = /^(아니오|아니요|취소|닫기)$/i;
      const dangerousAcceptRe = /(이어|불러오|복원|계속)/i;

      const isVisible = (el: Element | null): el is HTMLElement => {
        if (!el || !(el instanceof HTMLElement)) return false;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
          return false;
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };

      const selectors = [
        '[role="dialog"]',
        '[role="alertdialog"]',
        '[aria-modal="true"]',
        '[class*="modal" i]',
        '[class*="popup" i]',
        '[class*="dialog" i]',
        '[class*="sheet" i]',
      ].join(', ');

      const containers = Array.from(document.querySelectorAll(selectors)).filter((el) => {
        if (!isVisible(el)) return false;
        const txt = (el.innerText || el.textContent || '').trim();
        return txt.length > 0 && txt.length < 600 && draftModalRe.test(txt);
      });

      for (const container of containers) {
        const buttons = Array.from(container.querySelectorAll('button, [role="button"], a')).filter(isVisible);

        const preferred = buttons.find((btn) => {
          const t = (btn.innerText || btn.textContent || '').trim();
          return preferredFreshRe.test(t) && !dangerousAcceptRe.test(t);
        });
        if (preferred) {
          preferred.click();
          return (preferred.innerText || preferred.textContent || '').trim();
        }

        const fallbackReject = buttons.find((btn) => {
          const t = (btn.innerText || btn.textContent || '').trim();
          return rejectBtnRe.test(t) && !dangerousAcceptRe.test(t);
        });
        if (fallbackReject) {
          fallbackReject.click();
          return (fallbackReject.innerText || fallbackReject.textContent || '').trim();
        }
      }
      return null;
    });

    if (clickedText) {
      console.log(`[${platformLabel}] 인페이지 임시저장 복원 모달 감지 -> "${clickedText}" 클릭으로 차단 완료`);
      await page.waitForTimeout(450).catch(() => {});
      return true;
    }
  } catch {}
  return false;
}

export async function safeCloseMarketPage(context: any, page: any, keepAliveUrl: string): Promise<void> {
  try {
    if (!context) return;
    const pages = context.pages().filter((p: any) => !p.isClosed());
    if (pages.length === 0) return;

    const survivingPage =
      pages.length > 1
        ? pages.find((p: any) => p !== page && !DIRTY_MARKET_FORM_URL_RE.test(String(p.url?.() || ''))) ||
          pages.find((p: any) => p !== page) ||
          pages[0]
        : pages[0];

    for (const p of pages) {
      if (p !== survivingPage) {
        const closeDialogGuard = async (dialog: any) => {
          await handleMarketUploadDialog(dialog, { phase: 'cleanup', platformLabel: 'Market TabClose' });
        };
        try {
          p.on?.('dialog', closeDialogGuard);
        } catch {}
        await p.close().catch(() => {});
        try {
          p.off?.('dialog', closeDialogGuard);
        } catch {}
      }
    }

    if (!survivingPage || survivingPage.isClosed?.()) return;

    const curUrl = String(survivingPage.url?.() || '');
    const isDirtyForm = DIRTY_MARKET_FORM_URL_RE.test(curUrl);
    const shouldResetPage = Boolean(keepAliveUrl) && (isDirtyForm || curUrl === 'about:blank' || !curUrl);

    if (shouldResetPage) {
      await survivingPage
        .evaluate(() => {
          const inputs = Array.from(document.querySelectorAll('input[type="file"]')) as HTMLInputElement[];
          for (const inp of inputs) {
            try {
              inp.value = '';
            } catch {}
          }
        })
        .catch(() => {});

      const cleanupDialogGuard = async (dialog: any) => {
        await handleMarketUploadDialog(dialog, { phase: 'cleanup', platformLabel: 'Market Cleanup' });
      };
      try {
        survivingPage.on?.('dialog', cleanupDialogGuard);
        await survivingPage.goto(keepAliveUrl, { waitUntil: 'domcontentloaded', timeout: 12000 });
      } catch {
        await survivingPage.goto('about:blank', { waitUntil: 'domcontentloaded', timeout: 5000 }).catch(() => {});
      } finally {
        try {
          survivingPage.off?.('dialog', cleanupDialogGuard);
        } catch {}
      }
    } else if (isDirtyForm) {
      await survivingPage.goto('about:blank', { waitUntil: 'domcontentloaded', timeout: 5000 }).catch(() => {});
    }
  } catch {}
}

export async function bringMarketWindowToFront(context: any, page: any): Promise<void> {
  if (!context || !page) return;
  try {
    const cdp = await context.newCDPSession(page);
    const { windowId, bounds } = await cdp.send('Browser.getWindowForTarget');
    if (bounds?.windowState === 'minimized') {
      await cdp.send('Browser.setWindowBounds', {
        windowId,
        bounds: { windowState: 'normal' },
      });
    }
    await cdp.send('Page.bringToFront').catch(() => {});
    await cdp.detach().catch(() => {});
  } catch {}
  await page.bringToFront().catch(() => {});
}
