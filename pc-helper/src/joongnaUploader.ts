// @ts-nocheck
/**
 * [pc-helper/src/joongnaUploader.ts]
 * 구제핏 PC 헬퍼 전용 중고나라(web.joongna.com) 크롬 자동화 업로더 (CDP 포트 9323)
 *
 * 핵심 격리 및 무결성 원칙:
 * 1) 포트 9323 + ~/gujefit_chrome_profiles/joongna 독립 프로필 사용 (BandAdmin 9223과 충돌 제로)
 * 2) 1시간 만료 중고나라 웹 토큰 해제 시 네이버/카카오 OAuth 원클릭 자동 재로그인 수행
 * 3) 관리품번 미표기(titleCode === '') 상품에 대해서도 내 가게 2차 검증 시 정규화 제목 접두어 대조 지원
 */

import { chromium } from 'playwright-core';
import * as fs from 'fs';
import {
  MARKET_CDP_PORTS,
  launchIsolatedChromeInstance,
  persistMarketSession,
  restoreMarketSessionIfNeeded,
  startMarketSessionWatcher,
  acquireSingleMarketPage,
  safeCloseMarketPage,
  bringMarketWindowToFront,
  detectJoongnaLoginProviderOrder,
  handleMarketUploadDialog,
  dismissInPageDraftModal,
  type MarketUploadDialogPhase,
} from './marketSessionHelper';
import {
  formatMarketTitleWithCode,
  buildNormalizedTitleNeedle,
  parseStrictMarketPrice,
  validateVerifiedMarketPid,
  detectBumpLimitMessage,
  type LiveStoreScanItem,
  type LiveStoreScanResult,
} from './marketCoreUtils';

const JOONGNA_HOME_URL = 'https://web.joongna.com/';
const JOONGNA_UPLOAD_URL = 'https://web.joongna.com/product/form?type=regist';
const JOONGNA_CDP_PORT = MARKET_CDP_PORTS.joongna; // 9323
const JOONGNA_CDP_URL = `http://localhost:${JOONGNA_CDP_PORT}`;

let activeJoongnaPage: any = null;
let cachedJoongnaBrowser: any = null;

export async function connectJoongnaBrowser(onLog?: (msg: string) => void) {
  if (cachedJoongnaBrowser && cachedJoongnaBrowser.isConnected()) {
    const ctx = cachedJoongnaBrowser.contexts()[0];
    if (ctx) {
      await restoreMarketSessionIfNeeded(ctx, 'joongna');
    }
    return cachedJoongnaBrowser;
  }

  try {
    const browser = await chromium.connectOverCDP(JOONGNA_CDP_URL);
    cachedJoongnaBrowser = browser;
    const ctx = browser.contexts()[0];
    if (ctx) {
      await restoreMarketSessionIfNeeded(ctx, 'joongna');
      startMarketSessionWatcher(browser, ctx, 'joongna');
    }
    return browser;
  } catch {
    onLog?.(`[중고나라] 전용 크롬(포트 ${JOONGNA_CDP_PORT})을 자동 실행합니다...`);
    launchIsolatedChromeInstance('joongna', JOONGNA_HOME_URL, ['--restore-last-session']);

    for (let i = 0; i < 20; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      try {
        const browser = await chromium.connectOverCDP(JOONGNA_CDP_URL);
        cachedJoongnaBrowser = browser;
        const ctx = browser.contexts()[0];
        if (ctx) {
          await restoreMarketSessionIfNeeded(ctx, 'joongna');
          startMarketSessionWatcher(browser, ctx, 'joongna');
        }
        return browser;
      } catch {
        // 재시도
      }
    }
    throw new Error(`중고나라 전용 크롬(포트 ${JOONGNA_CDP_PORT}) 자동 실행에 실패했습니다. PC에 Google Chrome이 설치되어 있는지 확인해주세요.`);
  }
}

async function isOnJoongnaSignInPage(page: any): Promise<boolean> {
  try {
    const curUrl = String(page.url() || '');
    if (curUrl.includes('/signin') || curUrl.includes('/login')) {
      return true;
    }
    const hasLoginButtons = await page
      .evaluate(() => {
        const bodyText = document.body?.innerText || '';
        return (
          bodyText.includes('네이버로 시작하기') &&
          (bodyText.includes('카카오로 시작하기') || bodyText.includes('휴대폰번호로 시작하기'))
        );
      })
      .catch(() => false);
    return Boolean(hasLoginButtons);
  } catch {
    return false;
  }
}

async function ensureJoongnaLoggedIn(
  page: any,
  context: any,
  targetAfterLoginUrl?: string
): Promise<boolean> {
  const desiredUrl = targetAfterLoginUrl || JOONGNA_UPLOAD_URL;
  try {
    await restoreMarketSessionIfNeeded(context, 'joongna');

    const initialUrl = String(page.url() || '');
    if (!initialUrl.includes('/product/form') && !initialUrl.includes('/signin') && !initialUrl.includes('/login')) {
      await page.goto(JOONGNA_UPLOAD_URL, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    }

    let detectedState: 'login' | 'form' | 'unknown' = 'unknown';
    let raceTimer: NodeJS.Timeout | null = null;
    try {
      const loginBtnPromise = page
        .waitForSelector('text=/네이버로 시작하기|카카오로 시작하기|휴대폰번호로 시작하기/', { state: 'visible', timeout: 10000 })
        .then(() => 'login' as const)
        .catch(() => new Promise<'unknown'>(() => {}));
      const fileInputPromise = page
        .waitForSelector('input[type="file"]', { state: 'attached', timeout: 10000 })
        .then(() => 'form' as const)
        .catch(() => new Promise<'unknown'>(() => {}));
      const timeoutPromise = new Promise<'unknown'>((resolve) => {
        raceTimer = setTimeout(() => resolve('unknown'), 10000);
      });
      detectedState = await Promise.race([loginBtnPromise, fileInputPromise, timeoutPromise]);
    } catch {
      detectedState = 'unknown';
    } finally {
      if (raceTimer) clearTimeout(raceTimer);
    }

    if (detectedState === 'form') {
      await page.waitForTimeout(1800);
      if (await isOnJoongnaSignInPage(page)) {
        detectedState = 'login';
      }
    }

    if (detectedState === 'login' || (await isOnJoongnaSignInPage(page))) {
      const providerOrder = await detectJoongnaLoginProviderOrder(context, page);
      const providerLabelMap: Record<string, string> = {
        naver: '네이버로 시작하기',
        kakao: '카카오로 시작하기',
        phone: '휴대폰번호로 시작하기',
      };

      await page
        .evaluate(() => {
          const cbs = Array.from(document.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
          for (const cb of cbs) {
            if (!cb.checked) {
              cb.click();
              cb.checked = true;
            }
          }
        })
        .catch(() => {});

      let loginSucceeded = false;
      for (const provider of providerOrder) {
        const btnLabel = providerLabelMap[provider];
        if (!btnLabel) continue;

        const loginBtn = page.getByText(btnLabel, { exact: true }).first();
        const isBtnVisible = await loginBtn.isVisible({ timeout: 2500 }).catch(() => false);
        if (!isBtnVisible) continue;

        await loginBtn.click({ timeout: 5000 }).catch(() => {});

        const waitStart = Date.now();
        while (Date.now() - waitStart < 18000) {
          await page.waitForTimeout(500);
          const curUrl = String(page.url() || '');

          if (curUrl.includes('kakao.com')) {
            const kakaoContinueBtn = page
              .locator('button:has-text("계속하기"), button:has-text("동의하고 계속하기")')
              .first();
            if (await kakaoContinueBtn.isVisible({ timeout: 300 }).catch(() => false)) {
              await kakaoContinueBtn.click().catch(() => {});
            }
            continue;
          }

          if (curUrl.includes('nid.naver.com')) {
            const naverAgreeBtn = page
              .locator('button#confirm, button:has-text("동의하기"), button:has-text("등록")')
              .first();
            if (await naverAgreeBtn.isVisible({ timeout: 300 }).catch(() => false)) {
              await naverAgreeBtn.click().catch(() => {});
            }
            continue;
          }

          if (curUrl.includes('joongna.com') && !curUrl.includes('/signin') && !curUrl.includes('/login')) {
            await page.waitForTimeout(1200);
            if (!(await isOnJoongnaSignInPage(page))) {
              loginSucceeded = true;
              break;
            }
          }
        }

        if (loginSucceeded) break;
        if (!String(page.url() || '').includes('/signin')) break;
      }

      if (!loginSucceeded) return false;

      if (!page.url().includes(desiredUrl)) {
        await page.goto(desiredUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
        await page.waitForTimeout(1800);
      }

      if (await isOnJoongnaSignInPage(page)) return false;

      if (desiredUrl.includes('/product/form')) {
        const fileInputAfterLogin = await page
          .waitForSelector('input[type="file"]', { state: 'attached', timeout: 10000 })
          .catch(() => null);
        if (!fileInputAfterLogin) return false;
      }

      await persistMarketSession(context, 'joongna');
      return true;
    } else if (detectedState === 'form') {
      await persistMarketSession(context, 'joongna');
    } else {
      const fileInput = await page.$('input[type="file"]').catch(() => null);
      if (!fileInput || (await isOnJoongnaSignInPage(page))) {
        return false;
      }
      await persistMarketSession(context, 'joongna');
    }

    if (targetAfterLoginUrl && !page.url().includes(targetAfterLoginUrl)) {
      await page.goto(targetAfterLoginUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(1500);
    }
    return true;
  } catch {
    return false;
  }
}

export async function cancelActiveJoongnaUpload() {
  if (activeJoongnaPage) {
    try {
      const ctx = activeJoongnaPage.context();
      if (ctx && ctx.pages().length <= 1) {
        const replacement = await ctx.newPage().catch(() => null);
        if (replacement) {
          replacement.goto(JOONGNA_HOME_URL, { waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
        }
      }
      activeJoongnaPage.removeAllListeners('dialog');
      activeJoongnaPage.on('dialog', (dialog: any) => {
        handleMarketUploadDialog(dialog, {
          phase: 'cleanup',
          platformLabel: 'Joongna Cancel',
        }).catch(() => {});
      });
      await activeJoongnaPage.close();
    } catch {}
    activeJoongnaPage = null;
  }
}

export async function checkJoongnaSession(onLog?: (msg: string) => void) {
  const browser = await connectJoongnaBrowser(onLog);
  const context = browser.contexts()[0];
  if (context) {
    await restoreMarketSessionIfNeeded(context, 'joongna');
    const targetPage = await acquireSingleMarketPage(context);
    await targetPage.goto(JOONGNA_UPLOAD_URL, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    await ensureJoongnaLoggedIn(targetPage, context);
    await bringMarketWindowToFront(context, targetPage);
    await persistMarketSession(context, 'joongna');
    startMarketSessionWatcher(browser, context, 'joongna');
  }
}

async function readJoongnaAttachedImageCount(page: any): Promise<number | null> {
  return await page
    .evaluate(() => {
      const counterRe = /(?<![\d/])(\d{1,2})\s*\/\s*10(?![\d/])/;
      const fileInput = document.querySelector('input[type="file"]');
      if (!fileInput) return null;

      let cursor: HTMLElement | null = fileInput.parentElement;
      let sectionEl: HTMLElement | null = null;
      for (let depth = 0; depth < 5 && cursor && cursor !== document.body; depth++) {
        const tag = cursor.tagName.toLowerCase();
        if (tag === 'form' || tag === 'main') break;
        const hasTextEditors =
          cursor.querySelector('textarea, input[type="text"], [contenteditable="true"]') !== null;
        if (hasTextEditors && sectionEl) break;
        sectionEl = cursor;

        const clone = cursor.cloneNode(true) as HTMLElement;
        clone
          .querySelectorAll('input, textarea, [contenteditable="true"], script, style')
          .forEach((el) => el.remove());
        const text = clone.textContent || '';
        const m = text.match(counterRe);
        if (m) {
          const n = parseInt(m[1], 10);
          if (n >= 0 && n <= 10) return n;
        }
        if (hasTextEditors) break;
        cursor = cursor.parentElement;
      }

      if (sectionEl) {
        const isUploadedPreviewImg = (img: HTMLImageElement) => {
          if (img.closest('label')) return false;
          const src = (img.getAttribute('src') || '').trim();
          if (!src) return false;
          if (src.startsWith('blob:')) return true;
          if (src.startsWith('data:image/') && !src.startsWith('data:image/svg')) return true;
          if (
            /^https?:\/\//i.test(src) &&
            /(img2\.joongna|cafe24|cloudfront|dnvefa72aowie)/i.test(src) &&
            !/(\.svg(\?|$)|icon|camera|logo|placeholder|sprite|\/static\/)/i.test(src)
          ) {
            return true;
          }
          return false;
        };

        const previewImgs = Array.from(sectionEl.querySelectorAll('img')).filter(isUploadedPreviewImg);
        const itemBoxes = new Set<Element>();
        for (const img of previewImgs) {
          const box = img.closest('li') || img.parentElement;
          if (!box) continue;
          if (box.contains(fileInput)) continue;
          itemBoxes.add(box);
        }
        return itemBoxes.size;
      }
      return null;
    })
    .catch(() => null);
}

async function clearJoongnaPreExistingImages(page: any): Promise<number> {
  const swallowUnexpectedChooser = () => {};
  try {
    page.on('filechooser', swallowUnexpectedChooser);
    for (let guard = 0; guard < 15; guard++) {
      const current = await readJoongnaAttachedImageCount(page);
      if (!current || current <= 0) return 0;

      const removed = await page
        .evaluate(() => {
          const fileInput = document.querySelector('input[type="file"]');
          if (!fileInput) return false;

          let sectionEl: HTMLElement | null = null;
          let cursor: HTMLElement | null = fileInput.parentElement;
          for (let d = 0; d < 5 && cursor && cursor !== document.body; d++) {
            const tag = cursor.tagName.toLowerCase();
            if (tag === 'form' || tag === 'main') break;
            const hasTextEditors =
              cursor.querySelector('textarea, input[type="text"], [contenteditable="true"]') !== null;
            if (hasTextEditors && sectionEl) break;
            sectionEl = cursor;
            if (hasTextEditors) break;
            cursor = cursor.parentElement;
          }
          if (!sectionEl) return false;

          const isUploadedPreviewImg = (img: HTMLImageElement) => {
            if (img.closest('label')) return false;
            const src = (img.getAttribute('src') || '').trim();
            if (!src) return false;
            if (src.startsWith('blob:')) return true;
            if (src.startsWith('data:image/') && !src.startsWith('data:image/svg')) return true;
            if (
              /^https?:\/\//i.test(src) &&
              /(img2\.joongna|cafe24|cloudfront|dnvefa72aowie)/i.test(src) &&
              !/(\.svg(\?|$)|icon|camera|logo|placeholder|sprite|\/static\/)/i.test(src)
            ) {
              return true;
            }
            return false;
          };

          const previewImgs = Array.from(sectionEl.querySelectorAll('img')).filter(isUploadedPreviewImg);
          for (const img of previewImgs) {
            const card = img.closest('li') || img.parentElement?.parentElement || img.parentElement;
            if (!card || card.contains(fileInput)) continue;
            const buttons = Array.from(card.querySelectorAll('button, [role="button"]')) as HTMLElement[];
            const delBtn = buttons.find((btn) => {
              if (btn.contains(img) || btn.contains(fileInput)) return false;
              const label = (btn.innerText || btn.textContent || '').trim();
              if (/이미지\s*등록|사진\s*등록|사진\s*추가|파일\s*선택|\d+\s*\/\s*(10|12)/.test(label)) {
                return false;
              }
              return true;
            });
            if (delBtn) {
              delBtn.click();
              return true;
            }
          }
          return false;
        })
        .catch(() => false);

      if (!removed) break;
      await page.waitForTimeout(200);
    }
    const remaining = await readJoongnaAttachedImageCount(page);
    return remaining && remaining > 0 ? remaining : 0;
  } finally {
    try {
      page.off('filechooser', swallowUnexpectedChooser);
    } catch {}
  }
}

async function verifyJoongnaPostInMyStore(
  page: any,
  prodCode: string,
  expectedTitle: string
): Promise<string> {
  const cleanCode = String(prodCode || '').trim().replace(/^#/, '');
  const titleNeedle = buildNormalizedTitleNeedle(expectedTitle);
  if (!cleanCode && !titleNeedle) return '';

  try {
    await page.goto('https://web.joongna.com/mystore', { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(2500);

    if (!String(page.url() || '').includes('/store/') && !String(page.url() || '').includes('/mystore')) {
      const myStoreLink = page.locator('a[href*="/store/"], a:has-text("내 가게")').first();
      if ((await myStoreLink.count().catch(() => 0)) > 0) {
        await myStoreLink.click({ force: true }).catch(() => {});
        await page.waitForTimeout(2500);
      }
    }

    const matchedId = await page
      .evaluate(
        ({ code, needle }: { code: string; needle: string }) => {
          const escaped = code ? code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '';
          const exactCodeRe = escaped
            ? new RegExp(`(?:^|[(\\[\\s])no-\\s*${escaped}(?=$|[)\\]\\s,/|.\\u3000]|[^0-9a-zA-Z_-])`, 'i')
            : null;
          const soldOrDeletedRe = /판매\s*완료|거래\s*완료|삭제된\s*상품|\bsold\s*out\b/i;

          const anchors = Array.from(document.querySelectorAll('a[href*="/product/"]')) as HTMLAnchorElement[];
          for (const a of anchors) {
            const href = a.getAttribute('href') || a.href || '';
            const m = href.match(/\/product\/(\d{4,})/);
            if (!m) continue;
            const targetId = m[1];

            let cardEl: HTMLElement = a;
            let cur: HTMLElement | null = a.parentElement;
            for (let depth = 0; depth < 6 && cur && cur !== document.body; depth++) {
              const innerLinks = Array.from(cur.querySelectorAll('a[href*="/product/"]'));
              const distinctPids = new Set<string>();
              for (const link of innerLinks) {
                const lh = link.getAttribute('href') || (link as HTMLAnchorElement).href || '';
                const lm = lh.match(/\/product\/(\d{4,})/);
                if (lm) distinctPids.add(lm[1]);
              }
              if (distinctPids.size > 1) break;
              cardEl = cur;
              cur = cur.parentElement;
            }

            const cardText = `${a.innerText || a.textContent || ''} ${cardEl.innerText || cardEl.textContent || ''}`;
            if (soldOrDeletedRe.test(cardText)) continue;

            if (exactCodeRe) {
              if (exactCodeRe.test(cardText)) return targetId;
            } else if (needle) {
              const normalizedCard = cardText.replace(/\s+/g, ' ').toLowerCase();
              if (normalizedCard.includes(needle)) return targetId;
            }
          }
          return '';
        },
        { code: cleanCode, needle: titleNeedle }
      )
      .catch(() => '');

    return matchedId || '';
  } catch {
    return '';
  }
}

/**
 * 중고나라 내 가게(mystore)를 1회 사전 스캔하여 현재 판매중 상품 목록을 수집합니다.
 * - Fail-Open 원칙: 세션 만료/네트워크 타임아웃 등 어떤 오류가 나더라도 절대 throw하지 않고 빈 목록을 반환합니다.
 */
export async function scanJoongnaSellingStore(
  onLog?: (msg: string) => void
): Promise<LiveStoreScanResult> {
  const scannedAt = Date.now();
  let context: any = null;
  let page: any = null;
  try {
    const browser = await connectJoongnaBrowser(onLog);
    context = browser.contexts().length > 0 ? browser.contexts()[0] : await browser.newContext();
    await restoreMarketSessionIfNeeded(context, 'joongna');
    page = await acquireSingleMarketPage(context);
    activeJoongnaPage = page;

    const myStoreUrl = 'https://web.joongna.com/mystore';
    await page.goto(myStoreUrl, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(1800);

    if (await isOnJoongnaSignInPage(page)) {
      const loggedIn = await ensureJoongnaLoggedIn(page, context, myStoreUrl);
      if (!loggedIn || (await isOnJoongnaSignInPage(page))) {
        onLog?.('[사전 스캔] 중고나라 로그인이 확인되지 않아 사전 스캔을 건너뜁니다.');
        return { items: [], scannedAt: Date.now() };
      }
    }

    if (!String(page.url() || '').includes('/store/') && !String(page.url() || '').includes('/mystore')) {
      const myStoreLink = page.locator('a[href*="/store/"], a:has-text("내 가게")').first();
      if ((await myStoreLink.count().catch(() => 0)) > 0) {
        await myStoreLink.click({ force: true }).catch(() => {});
        await page.waitForTimeout(2000);
      }
    }

    // 판매중 탭이 존재하면 선택하여 판매완료 노이즈를 줄입니다 (없어도 무방).
    try {
      const sellingTab = page.locator('button, a, li').filter({ hasText: /^판매중(\s*\(\d+\))?$/ }).first();
      if ((await sellingTab.count()) > 0 && (await sellingTab.isVisible().catch(() => false))) {
        await sellingTab.click({ force: true }).catch(() => {});
        await page.waitForTimeout(1000);
      }
    } catch {}

    await page.waitForSelector('a[href*="/product/"]', { timeout: 6000 }).catch(() => {});

    // 무한스크롤/지연로드 상품까지 넉넉히 수집하기 위해 최대 3회 하단 스크롤합니다.
    let prevLinkCount = 0;
    for (let s = 0; s < 3; s++) {
      const curCount = await page.locator('a[href*="/product/"]').count().catch(() => 0);
      if (s > 0 && curCount <= prevLinkCount) break;
      prevLinkCount = curCount;
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => {});
      await page.waitForTimeout(900);
    }

    const items: LiveStoreScanItem[] = await page
      .evaluate(() => {
        const soldOrDeletedRe = /판매\s*완료|거래\s*완료|삭제된\s*상품|\bsold\s*out\b/i;
        const seen = new Map<string, string>();
        const anchors = Array.from(document.querySelectorAll('a[href*="/product/"]')) as HTMLAnchorElement[];

        for (const a of anchors) {
          const href = a.getAttribute('href') || a.href || '';
          const m = href.match(/\/product\/(\d{4,})/);
          if (!m) continue;
          const targetId = m[1];

          let cardEl: HTMLElement = a;
          let cur: HTMLElement | null = a.parentElement;
          for (let depth = 0; depth < 6 && cur && cur !== document.body; depth++) {
            const innerLinks = Array.from(cur.querySelectorAll('a[href*="/product/"]'));
            const distinctPids = new Set<string>();
            for (const link of innerLinks) {
              const lh = link.getAttribute('href') || (link as HTMLAnchorElement).href || '';
              const lm = lh.match(/\/product\/(\d{4,})/);
              if (lm) distinctPids.add(lm[1]);
            }
            if (distinctPids.size > 1) break;
            cardEl = cur;
            cur = cur.parentElement;
          }

          const cardText = `${a.innerText || a.textContent || ''} ${cardEl.innerText || cardEl.textContent || ''}`
            .replace(/\s+/g, ' ')
            .trim();
          if (!cardText || soldOrDeletedRe.test(cardText)) continue;

          const prev = seen.get(targetId);
          if (!prev || cardText.length > prev.length) {
            seen.set(targetId, cardText);
          }
        }

        return Array.from(seen.entries()).map(([pid, title]) => ({ pid, title }));
      })
      .catch(() => []);

    await persistMarketSession(context, 'joongna').catch(() => {});
    return { items, scannedAt: Date.now() };
  } catch (err: any) {
    onLog?.(`[사전 스캔] 중고나라 상점 목록 조회 중 경고(건너뜀): ${err?.message || String(err)}`);
    return { items: [], scannedAt };
  } finally {
    activeJoongnaPage = null;
    if (context && page) {
      await safeCloseMarketPage(context, page, JOONGNA_HOME_URL).catch(() => {});
    }
  }
}

export async function uploadToJoongna(
  productData: {
    titleCode?: string;
    priceLabelCode?: string;
    title: string;
    baseTitle?: string;
    imagePaths: string[];
    price: number;
    description: string;
    condition: string;
    onLog?: (msg: string) => void;
  },
  injectedBrowser?: any
): Promise<string> {
  const titleCode = String(productData.titleCode ?? '').trim();
  const labelCode = String(productData.priceLabelCode || titleCode || '').trim();
  const finalTitle =
    String(productData.title || '').trim() ||
    formatMarketTitleWithCode(productData.baseTitle || '', titleCode, 40);

  const validImages = Array.isArray(productData.imagePaths)
    ? productData.imagePaths.filter((p: string) => {
        if (typeof p !== 'string' || p.trim().length === 0 || !fs.existsSync(p)) return false;
        try {
          const st = fs.statSync(p);
          return st.isFile() && st.size > 0;
        } catch {
          return false;
        }
      })
    : [];
  const imagesToUpload = validImages.slice(0, 10);
  if (imagesToUpload.length === 0) {
    throw new Error('중고나라 업로드 실패: 첨부할 유효한 로컬 이미지 파일이 없습니다.');
  }

  const validatedPrice = parseStrictMarketPrice(productData.price, 'joongna', labelCode);
  const cleanPriceDigits = String(validatedPrice);

  let browser = injectedBrowser;
  if (!browser) {
    browser = await connectJoongnaBrowser(productData.onLog);
  }

  const contexts = browser.contexts();
  const context = contexts.length > 0 ? contexts[0] : await browser.newContext();
  await restoreMarketSessionIfNeeded(context, 'joongna');
  const page = await acquireSingleMarketPage(context);
  activeJoongnaPage = page;

  let dialogPhase: MarketUploadDialogPhase = 'prepare';
  let lastSubmitAlertMsg = '';
  page.removeAllListeners('dialog');
  const joongnaDialogHandler = async (dialog: any) => {
    if (dialogPhase === 'submit' && dialog.type() === 'alert') {
      lastSubmitAlertMsg = String(dialog.message() || '').trim();
    }
    await handleMarketUploadDialog(dialog, {
      phase: dialogPhase,
      platformLabel: 'Joongna RPA',
    });
  };
  page.on('dialog', joongnaDialogHandler);

  try {
    if (String(page.url() || '').includes('/product/form')) {
      await page.goto('about:blank', { waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
    }
    await page.goto(JOONGNA_UPLOAD_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const loggedInOk = await ensureJoongnaLoggedIn(page, context, JOONGNA_UPLOAD_URL);
    if (!loggedInOk) {
      throw new Error('중고나라 로그인이 되어 있지 않습니다. PC 헬퍼에서 [중고나라 로그인 창 열기] 버튼으로 먼저 1회 로그인해주세요.');
    }
    if (await isOnJoongnaSignInPage(page)) {
      const relogged = await ensureJoongnaLoggedIn(page, context, JOONGNA_UPLOAD_URL);
      if (!relogged) {
        throw new Error('중고나라 로그인 세션이 만료되었습니다. PC 헬퍼에서 다시 로그인해주세요.');
      }
    }

    await page.waitForSelector('input[type="file"]', { state: 'attached', timeout: 15000 });
    await page.waitForTimeout(500);
    await dismissInPageDraftModal(page, 'Joongna RPA');

    let remainingPreImages = await clearJoongnaPreExistingImages(page);
    if (remainingPreImages > 0) {
      await page.goto('about:blank', { waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
      await page.goto(JOONGNA_UPLOAD_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(1500);
      await dismissInPageDraftModal(page, 'Joongna RPA');
      remainingPreImages = await clearJoongnaPreExistingImages(page);
      if (remainingPreImages > 0) {
        throw new Error(`중고나라 등록 폼에 이전 상품의 잔여 이미지(${remainingPreImages}장)가 남아 있어 업로드를 중단합니다.`);
      }
    }

    const fileInput = await page.waitForSelector('input[type="file"]', { state: 'attached', timeout: 15000 });
    await fileInput.setInputFiles([]).catch(() => {});
    await fileInput.setInputFiles(imagesToUpload);

    const imgCount = imagesToUpload.length;
    const maxImgWait = imgCount * 3000 + 8000;
    try {
      await page.waitForFunction(
        (count: number) => {
          if (document.body.innerText.includes(`${count}/10`)) return true;
          const imgs = document.querySelectorAll('[class*="preview"] img, [class*="thumb"] img, [class*="ImageWrap"] img');
          return imgs.length >= count;
        },
        imgCount,
        { timeout: maxImgWait }
      );
    } catch {}

    const attachedCount = await readJoongnaAttachedImageCount(page);
    if (attachedCount === null || attachedCount <= 0) {
      throw new Error('중고나라 이미지 첨부 반영 실패 (첨부된 이미지 0장)');
    }
    if (attachedCount > imgCount) {
      throw new Error(`중고나라 이미지 수량 무결성 오류: 요청 ${imgCount}장 / 폼 반영 ${attachedCount}장`);
    }

    await page.waitForTimeout(4000);

    {
      const titleInput = page.locator('input[placeholder*="상품명"], input[name*="title" i]').first();
      await titleInput.waitFor({ state: 'visible', timeout: 8000 });
      await titleInput.click({ clickCount: 3 });
      await titleInput.fill(finalTitle);
      let actualTitleVal = (await titleInput.inputValue().catch(() => '')).trim();
      if (!actualTitleVal || (titleCode && !actualTitleVal.toLowerCase().includes(`no-${titleCode.toLowerCase()}`))) {
        await page.waitForTimeout(300);
        await titleInput.fill('');
        await titleInput.fill(finalTitle);
        actualTitleVal = (await titleInput.inputValue().catch(() => '')).trim();
      }
      if (!actualTitleVal) {
        throw new Error('중고나라 상품명 입력창에 제목이 반영되지 않아 업로드를 중단합니다.');
      }
    }

    {
      const priceInput = page.locator('input[placeholder*="판매가격"], input[placeholder*="가격"]').first();
      await priceInput.waitFor({ state: 'visible', timeout: 8000 });
      await priceInput.click();
      await page.waitForTimeout(1500);

      const submitPriceBtn = page.locator('button:has-text("입력 완료"), a:has-text("입력 완료")').last();
      if (await submitPriceBtn.isVisible().catch(() => false)) {
        const sidePanelPriceInput = page.locator('input[placeholder*="가격"]:visible').last();
        await sidePanelPriceInput.focus();
        await page.waitForTimeout(300);
        await page.keyboard.press('Control+A').catch(() => {});
        await page.keyboard.press('Backspace').catch(() => {});
        await page.keyboard.type(cleanPriceDigits, { delay: 10 });
        await page.waitForTimeout(500);
        await submitPriceBtn.click();
        await page.waitForTimeout(1000);
      } else {
        await priceInput.click({ clickCount: 3 });
        await priceInput.fill(cleanPriceDigits);
      }
      await page.waitForTimeout(400);

      let reflectedPriceDigits = await priceInput
        .inputValue()
        .then((v: string) => v.replace(/[^0-9]/g, ''))
        .catch(() => '');
      if (reflectedPriceDigits !== cleanPriceDigits) {
        await priceInput.fill('').catch(() => {});
        await priceInput.fill(cleanPriceDigits).catch(() => {});
        await page.waitForTimeout(300);
        reflectedPriceDigits = await priceInput
          .inputValue()
          .then((v: string) => v.replace(/[^0-9]/g, ''))
          .catch(() => '');
      }
      if (reflectedPriceDigits !== cleanPriceDigits) {
        const pageHasExactFormattedPrice = await page
          .evaluate((digits: string) => {
            const formatted = Number(digits).toLocaleString('ko-KR');
            const escaped = formatted.replace(/,/g, ',?');
            const exactPriceRe = new RegExp(`(^|[^0-9])${escaped}\\s*원`, 'm');
            return exactPriceRe.test(document.body?.innerText || '');
          }, cleanPriceDigits)
          .catch(() => false);
        if (!(!reflectedPriceDigits && pageHasExactFormattedPrice)) {
          throw new Error(`중고나라 판매가격 불일치 차단: 요청 ${cleanPriceDigits}원 / 폼 반영 ${reflectedPriceDigits || '미확인'}원`);
        }
      }
    }

    {
      try {
        const removeClicked = await page.evaluate(() => {
          const textareas = document.querySelectorAll('textarea');
          for (const ta of Array.from(textareas)) {
            const ph = ta.placeholder || '';
            if (!ph.includes('설명') && !ph.includes('내용') && !ph.includes('상품')) continue;
            let container = ta.parentElement;
            for (let i = 0; i < 5; i++) {
              if (!container) break;
              const clickables = container.querySelectorAll(
                'button, [role="button"], svg, [class*="close"], [class*="remove"], [class*="delete"], [class*="clear"], [class*="dismiss"]'
              );
              for (const el of Array.from(clickables)) {
                const rect = el.getBoundingClientRect();
                if (rect.width > 0 && rect.width <= 50 && rect.height <= 50) {
                  (el as HTMLElement).click?.();
                  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
                  return true;
                }
              }
              container = container.parentElement;
            }
          }
          return false;
        });
        if (removeClicked) await page.waitForTimeout(800);
      } catch {}

      const targetDesc = String(productData.description || '').trim() || finalTitle;
      const descLocator = page
        .locator('textarea[placeholder*="설명"], textarea[placeholder*="내용"], textarea[placeholder*="상품"], textarea')
        .first();
      await descLocator.waitFor({ state: 'visible', timeout: 8000 });
      await descLocator.click();
      await page.keyboard.press('Control+A');
      await page.keyboard.press('Delete');
      await page.waitForTimeout(300);
      await descLocator.fill(targetDesc);
      const actualDescVal = (await descLocator.inputValue().catch(() => '')).trim();
      if (!actualDescVal) {
        throw new Error('중고나라 상품설명 입력창에 본문이 반영되지 않아 업로드를 중단합니다.');
      }
      await page.waitForTimeout(500);
    }

    const isNew = String(productData.condition || '').replace(/\s+/g, '').includes('새상품');
    if (isNew) {
      try {
        const newItemRadio = page.getByText('새상품', { exact: true }).first();
        await newItemRadio.waitFor({ state: 'visible', timeout: 5000 });
        await newItemRadio.click();
        await page.waitForTimeout(300);
      } catch {}
    }

    const finalAttachedCount = await readJoongnaAttachedImageCount(page);
    if (finalAttachedCount === null || finalAttachedCount <= 0) {
      throw new Error('중고나라 제출 직전 이미지 검증 실패 (첨부된 이미지 0장)');
    }
    if (finalAttachedCount > imgCount) {
      throw new Error(`중고나라 제출 직전 이미지 수량 무결성 오류: 요청 ${imgCount}장 / 폼 반영 ${finalAttachedCount}장`);
    }
    dialogPhase = 'submit';

    let productId = '';
    let apiCreatedProductId = '';
    let apiErrorMessage = '';

    const joongnaResponseListener = async (res: any) => {
      try {
        const reqMethod = res.request().method();
        const resUrl = res.url();
        if (reqMethod !== 'POST' && reqMethod !== 'PUT') return;
        if (!/joongna\.com/i.test(resUrl) || !/product|item|goods|regist/i.test(resUrl)) return;
        const json = await res.json().catch(() => null);
        if (!json) return;
        const candidateSeq =
          json?.data?.productSeq ?? json?.data?.seq ?? json?.productSeq ?? json?.result?.productSeq;
        if (candidateSeq && /^\d{4,}$/.test(String(candidateSeq))) {
          apiCreatedProductId = String(candidateSeq);
        }
        if (res.status() >= 400 || json?.meta?.result === 'FAIL' || json?.code >= 400) {
          const errMsg = json?.meta?.errorMessage || json?.message || json?.errorMessage || '';
          if (errMsg) apiErrorMessage = String(errMsg).trim();
        }
      } catch {}
    };
    page.on('response', joongnaResponseListener);

    try {
      const submitBtn = page.getByRole('button', { name: /판매하기/ }).last();
      await submitBtn.waitFor({ state: 'visible', timeout: 10000 });
      if (await submitBtn.isDisabled().catch(() => false)) {
        throw new Error('중고나라 [판매하기] 버튼이 비활성화 상태입니다 (필수 항목 또는 카테고리 미선택).');
      }
      await submitBtn.click();

      let addressHandled = false;
      const pollStart = Date.now();
      while (Date.now() - pollStart < 30000) {
        const curUrl = page.url();
        const idMatch = curUrl.match(/\/product\/(\d{4,})/);
        if (idMatch && idMatch[1]) {
          productId = idMatch[1];
          break;
        }
        if (apiCreatedProductId && !curUrl.includes('/product/form')) {
          productId = apiCreatedProductId;
          break;
        }
        if (lastSubmitAlertMsg) {
          throw new Error(`중고나라 등록 알림 오류: ${lastSubmitAlertMsg}`);
        }
        if (!addressHandled) {
          const selectAddressBtn = page.getByText('주소 선택하기', { exact: true }).last();
          if (await selectAddressBtn.isVisible().catch(() => false)) {
            addressHandled = true;
            await selectAddressBtn.click().catch(() => {});
            await page.waitForTimeout(1000);
            const nextBtn = page.getByText('다음', { exact: true }).last();
            if (await nextBtn.waitFor({ state: 'visible', timeout: 4000 }).then(() => true).catch(() => false)) {
              await nextBtn.click().catch(() => {});
            }
            await page.waitForTimeout(1000);
            const confirmAddressBtn = page.getByText('확인', { exact: true }).last();
            if (await confirmAddressBtn.waitFor({ state: 'visible', timeout: 4000 }).then(() => true).catch(() => false)) {
              await confirmAddressBtn.click().catch(() => {});
            }
          }
        }
        await page.waitForTimeout(500);
      }
    } finally {
      try {
        page.off('response', joongnaResponseListener);
      } catch {}
    }

    if (!productId && apiCreatedProductId && !apiErrorMessage) {
      productId = apiCreatedProductId;
    }
    if (!productId && !apiErrorMessage) {
      productId = await verifyJoongnaPostInMyStore(page, titleCode, finalTitle);
    }

    if (!productId || !/^\d{4,}$/.test(productId)) {
      const failDetail = apiErrorMessage || lastSubmitAlertMsg || '상세 페이지 리다이렉트 및 내 가게 실물 조회 미확인';
      throw new Error(`중고나라 상품 등록 검증 실패: ${failDetail}`);
    }

    activeJoongnaPage = null;
    try {
      page.off('dialog', joongnaDialogHandler);
    } catch {}
    await persistMarketSession(context, 'joongna').catch(() => {});
    await safeCloseMarketPage(context, page, JOONGNA_HOME_URL);
    return productId;
  } catch (err) {
    activeJoongnaPage = null;
    if (page) {
      try {
        page.off('dialog', joongnaDialogHandler);
      } catch {}
      await safeCloseMarketPage(context, page, JOONGNA_HOME_URL);
    }
    throw err;
  }
}

export async function bumpJoongnaProduct(
  pid: string,
  injectedBrowser?: any
): Promise<{ success: boolean; limitReached?: boolean; error?: string }> {
  let browser = injectedBrowser;
  let context: any = null;
  let page: any = null;
  try {
    if (!browser) {
      browser = await connectJoongnaBrowser();
    }
    context = browser.contexts()[0];
    await restoreMarketSessionIfNeeded(context, 'joongna');
    page = await acquireSingleMarketPage(context);
    activeJoongnaPage = page;

    const cleanPid = String(pid).replace(/\D/g, '');
    if (!cleanPid) throw new Error('유효한 중고나라 상품 ID가 아닙니다.');
    const productUrl = `https://web.joongna.com/product/${cleanPid}`;
    await page.goto(productUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(2000);

    let bumpText = page.getByText('위로 올리기', { exact: true }).first();
    if ((await bumpText.count()) === 0) {
      const relogged = await ensureJoongnaLoggedIn(page, context, productUrl);
      if (relogged) {
        bumpText = page.getByText('위로 올리기', { exact: true }).first();
      }
    }
    if ((await bumpText.count()) === 0) {
      return { success: false, error: '위로 올리기 버튼을 찾을 수 없습니다.' };
    }
    await bumpText.click();
    await page.waitForTimeout(1500);

    const modalBumpButton = page
      .locator('button:has-text("위로 올리기"), div[role="button"]:has-text("위로 올리기")')
      .last();
    if ((await modalBumpButton.count()) > 0) {
      await modalBumpButton.click({ force: true });
      await page.waitForTimeout(1500);
    } else {
      const fallbackBtn = page.getByText('위로 올리기', { exact: true }).last();
      if ((await fallbackBtn.count()) > 0) {
        await fallbackBtn.click({ force: true });
        await page.waitForTimeout(1500);
      }
    }

    const toastTexts = await page
      .evaluate(() => {
        const nodes = Array.from(
          document.querySelectorAll('.Toastify__toast-body, [role="alert"], [class*="toast" i], [class*="snackbar" i]')
        );
        return nodes.map((el) => (el.textContent || '').trim()).filter(Boolean);
      })
      .catch(() => []);
    const limitMsg = detectBumpLimitMessage(toastTexts);
    if (limitMsg) {
      return { success: false, limitReached: true, error: limitMsg };
    }
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error?.message || '중고나라 상단업 오류' };
  } finally {
    activeJoongnaPage = null;
    if (context) await persistMarketSession(context, 'joongna').catch(() => {});
    if (page) await safeCloseMarketPage(context, page, JOONGNA_HOME_URL);
  }
}

export async function deleteFromJoongna(pid: string, injectedBrowser?: any): Promise<string> {
  if (!pid) return '';
  const rawCandidate = String(pid).replace(/^d+/i, '').trim();
  const pidCheck = validateVerifiedMarketPid('joongna', rawCandidate);
  if (!pidCheck.valid) {
    throw new Error(pidCheck.reason || `유효하지 않은 중고나라 PID입니다 (${pid})`);
  }
  const rawPid = pidCheck.normalizedPid;

  let browser = injectedBrowser;
  if (!browser) {
    browser = await connectJoongnaBrowser();
  }

  const contexts = browser.contexts();
  const context = contexts.length > 0 ? contexts[0] : await browser.newContext();
  await restoreMarketSessionIfNeeded(context, 'joongna');
  const page = await acquireSingleMarketPage(context);
  activeJoongnaPage = page;

  let apiConfirmedDeleted = false;
  let dialogConfirmedDeleted = false;
  const detailApiListener = async (res: any) => {
    try {
      if (!res.url().includes(rawPid)) return;
      if (res.status() === 404 || res.status() === 410) {
        apiConfirmedDeleted = true;
        return;
      }
      const json = await res.json().catch(() => null);
      const errMsg = String(json?.meta?.errorMessage || json?.message || '');
      if (/삭제된|존재하지\s*않|찾을\s*수\s*없/i.test(errMsg)) {
        apiConfirmedDeleted = true;
      }
    } catch {}
  };
  const deleteAlertListener = async (dialog: any) => {
    const msg = String(dialog.message() || '');
    if (/삭제된|존재하지\s*않|찾을\s*수\s*없/i.test(msg)) {
      dialogConfirmedDeleted = true;
    }
    await dialog.accept().catch(() => {});
  };
  page.removeAllListeners('dialog');
  page.on('dialog', deleteAlertListener);
  page.on('response', detailApiListener);

  const productUrl = `https://web.joongna.com/product/${rawPid}`;
  await page.goto(productUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});

  try {
    await page.waitForTimeout(1200);
    if (apiConfirmedDeleted || dialogConfirmedDeleted) {
      await persistMarketSession(context, 'joongna').catch(() => {});
      await safeCloseMarketPage(context, page, JOONGNA_HOME_URL);
      return rawPid;
    }

    let deleteBtn = page.getByRole('button', { name: '삭제' }).last();
    const isDeleteBtnVisible = await deleteBtn.waitFor({ state: 'visible', timeout: 4000 }).then(() => true).catch(() => false);
    if (!isDeleteBtnVisible) {
      const relogged = await ensureJoongnaLoggedIn(page, context, productUrl);
      if (relogged) {
        deleteBtn = page.getByRole('button', { name: '삭제' }).last();
        const foundAfterRelogin = await deleteBtn.waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false);
        if (!foundAfterRelogin) {
          const isGonePage = await page
            .evaluate(() => {
              const visibleText = (document.body?.innerText || '').trim();
              return /삭제된\s*상품|존재하지\s*않는\s*상품|페이지를\s*찾을\s*수\s*없|찾으시는\s*페이지가\s*없/i.test(visibleText);
            })
            .catch(() => false);
          if (apiConfirmedDeleted || dialogConfirmedDeleted || isGonePage) {
            await persistMarketSession(context, 'joongna').catch(() => {});
            await safeCloseMarketPage(context, page, JOONGNA_HOME_URL);
            return rawPid;
          }
          throw new Error('삭제 버튼을 찾지 못했습니다.');
        }
      } else {
        throw new Error('삭제 버튼을 찾지 못했습니다 (로그인 필요).');
      }
    }

    await deleteBtn.click();
    await page.waitForTimeout(1000);

    const clicked = await page.evaluate(() => {
      const elements = Array.from(document.querySelectorAll('*')).reverse();
      const confirmBtn = elements.find((el) => {
        const rect = el.getBoundingClientRect();
        return (
          el.textContent &&
          el.textContent.trim() === '확인' &&
          rect.width > 0 &&
          rect.height > 0 &&
          window.getComputedStyle(el).display !== 'none'
        );
      });
      if (confirmBtn) {
        (confirmBtn as HTMLElement).click();
        return true;
      }
      return false;
    });

    if (!clicked) {
      throw new Error('확인 팝업 버튼을 찾지 못했습니다.');
    }

    await page.waitForTimeout(3000);
    await persistMarketSession(context, 'joongna').catch(() => {});
    await safeCloseMarketPage(context, page, JOONGNA_HOME_URL);
    return rawPid;
  } catch (e: any) {
    await safeCloseMarketPage(context, page, JOONGNA_HOME_URL).catch(() => {});
    throw new Error(`중고나라 삭제 실패: ${e?.message || '알 수 없는 오류'}`);
  } finally {
    try {
      page.off('dialog', deleteAlertListener);
    } catch {}
    try {
      page.off('response', detailApiListener);
    } catch {}
    activeJoongnaPage = null;
  }
}

export async function updateJoongnaProductPrice(
  pid: string,
  newPrice: number,
  priceLabelCode?: string,
  injectedBrowser?: any
): Promise<{ success: boolean; pid?: string; error?: string }> {
  if (!pid) return { success: false, error: 'PID가 없습니다.' };
  const rawPid = String(pid).replace(/^d+/i, '').trim();
  const pidCheck = validateVerifiedMarketPid('joongna', rawPid);
  if (!pidCheck.valid) {
    return { success: false, error: pidCheck.reason || `유효하지 않은 중고나라 PID입니다 (${pid})` };
  }
  const normalizedPid = pidCheck.normalizedPid;

  let cleanPrice = 0;
  try {
    cleanPrice = parseStrictMarketPrice(newPrice, 'joongna', priceLabelCode);
  } catch (priceErr: any) {
    return { success: false, error: priceErr?.message || `유효하지 않은 가격입니다: ${newPrice}` };
  }

  let browser = injectedBrowser;
  try {
    if (!browser) {
      browser = await connectJoongnaBrowser();
    }
  } catch {
    return { success: false, error: `중고나라 크롬(포트 ${JOONGNA_CDP_PORT})에 연결할 수 없습니다.` };
  }

  let context: any = null;
  let page: any = null;
  let priceDialogPhase: MarketUploadDialogPhase = 'prepare';
  let lastPriceAlertMsg = '';
  const priceDialogHandler = async (dialog: any) => {
    if (priceDialogPhase === 'submit' && dialog.type() === 'alert') {
      lastPriceAlertMsg = String(dialog.message() || '').trim();
    }
    await handleMarketUploadDialog(dialog, {
      phase: priceDialogPhase,
      platformLabel: 'Joongna Price',
    });
  };

  try {
    const contexts = browser.contexts();
    context = contexts.length > 0 ? contexts[0] : await browser.newContext();
    await restoreMarketSessionIfNeeded(context, 'joongna');
    page = await acquireSingleMarketPage(context);
    activeJoongnaPage = page;
    page.removeAllListeners('dialog');
    page.on('dialog', priceDialogHandler);

    const directModifyUrl = `https://web.joongna.com/product/form?type=modify&productSeq=${normalizedPid}`;
    const productUrl = `https://web.joongna.com/product/${normalizedPid}`;
    await page.goto(directModifyUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    await ensureJoongnaLoggedIn(page, context, directModifyUrl);
    await page.waitForTimeout(1200);

    let priceInput = page.locator('input[placeholder="판매가격"], input[placeholder*="판매가격"]:visible').first();
    const isPriceInputReady = await priceInput.waitFor({ state: 'visible', timeout: 4500 }).then(() => true).catch(() => false);
    if (!isPriceInputReady) {
      if (!page.url().includes(`/product/${normalizedPid}`)) {
        await page.goto(productUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
        await page.waitForTimeout(1200);
      }
      const modifyBtn = page.locator('li:has-text("수정"), span:text-is("수정"), button:has-text("수정")').first();
      if (await modifyBtn.waitFor({ state: 'visible', timeout: 4000 }).then(() => true).catch(() => false)) {
        await modifyBtn.click();
        await page.waitForTimeout(1800);
      }
      priceInput = page.locator('input[placeholder="판매가격"], input[placeholder*="판매가격"]:visible').first();
      await priceInput.waitFor({ state: 'visible', timeout: 8000 });
    }
    await priceInput.click();
    await page.waitForTimeout(1200);

    const submitPriceBtn = page.locator('button:has-text("입력 완료"), a:has-text("입력 완료")').last();
    if (await submitPriceBtn.isVisible().catch(() => false)) {
      const sidePanelPriceInput = page
        .locator('input[data-testid="price-input"], input[placeholder*="가격을 입력"]:visible, input[placeholder*="가격"]:visible')
        .last();
      await sidePanelPriceInput.focus();
      await page.waitForTimeout(150);
      await page.keyboard.press('Control+A').catch(() => {});
      await page.keyboard.press('Backspace').catch(() => {});
      const clearBtn = sidePanelPriceInput.locator('xpath=..').locator('button').first();
      const remainingDigits = (await sidePanelPriceInput.inputValue().catch(() => '')).replace(/[^0-9]/g, '');
      if (remainingDigits && (await clearBtn.isVisible().catch(() => false))) {
        await clearBtn.click().catch(() => {});
        await page.waitForTimeout(200);
      }
      await sidePanelPriceInput.focus();
      await page.keyboard.type(String(cleanPrice), { delay: 15 });
      await page.waitForTimeout(400);
      await submitPriceBtn.click();
      await page.waitForTimeout(1000);
    } else {
      await priceInput.click({ clickCount: 3 });
      await page.keyboard.press('Backspace');
      await priceInput.fill(String(cleanPrice));
      await page.waitForTimeout(400);
    }

    const reflectedMainDigits = await priceInput
      .inputValue()
      .then((v: string) => v.replace(/[^0-9]/g, ''))
      .catch(() => '');
    if (reflectedMainDigits && reflectedMainDigits !== String(cleanPrice)) {
      throw new Error(`중고나라 수정 가격 입력값 불일치 (요청: ${cleanPrice}원, 반영: ${reflectedMainDigits}원)`);
    }

    let apiModifyOk = false;
    let apiModifyErr = '';
    const modifyResListener = async (res: any) => {
      try {
        const m = res.request().method();
        if (m !== 'POST' && m !== 'PUT' && m !== 'PATCH') return;
        if (!/joongna\.com/i.test(res.url()) || !/product|item|goods|modify|regist/i.test(res.url())) return;
        const json = await res.json().catch(() => null);
        if (res.status() >= 200 && res.status() < 300 && json?.meta?.result !== 'FAIL') {
          apiModifyOk = true;
        } else if (res.status() >= 400 || json?.meta?.result === 'FAIL') {
          apiModifyErr = String(json?.meta?.errorMessage || json?.message || `HTTP ${res.status()}`);
        }
      } catch {}
    };
    page.on('response', modifyResListener);

    priceDialogPhase = 'submit';
    let redirectedOk = false;
    try {
      const submitBtn = page.locator('button:has-text("수정하기"), button:has-text("수정 완료"), button:has-text("판매하기")').last();
      await submitBtn.waitFor({ state: 'visible', timeout: 10000 });
      await submitBtn.click();

      try {
        const selectAddressBtn = page.getByText('주소 선택하기', { exact: true }).last();
        await selectAddressBtn.waitFor({ state: 'visible', timeout: 2500 });
        await selectAddressBtn.click();
        await page.waitForTimeout(800);
        const nextBtn = page.getByText('다음', { exact: true }).last();
        if (await nextBtn.waitFor({ state: 'visible', timeout: 3000 }).then(() => true).catch(() => false)) {
          await nextBtn.click();
          await page.waitForTimeout(800);
        }
        const confirmAddressBtn = page.getByText('확인', { exact: true }).last();
        if (await confirmAddressBtn.waitFor({ state: 'visible', timeout: 3000 }).then(() => true).catch(() => false)) {
          await confirmAddressBtn.click();
        }
      } catch {}

      redirectedOk = await page
        .waitForURL((u: URL) => /\/product\/\d+/.test(u.pathname) && !u.pathname.includes('/form'), { timeout: 15000 })
        .then(() => true)
        .catch(() => false);
    } finally {
      try {
        page.off('response', modifyResListener);
      } catch {}
    }

    if (lastPriceAlertMsg) {
      throw new Error(`중고나라 수정 알림 오류: ${lastPriceAlertMsg}`);
    }
    if (!redirectedOk && !apiModifyOk) {
      throw new Error(apiModifyErr || '수정 제출 후 상세 페이지 이동 및 서버 반영이 확인되지 않았습니다.');
    }

    await persistMarketSession(context, 'joongna').catch(() => {});
    await safeCloseMarketPage(context, page, JOONGNA_HOME_URL);
    return { success: true, pid: normalizedPid };
  } catch (error: any) {
    if (page) {
      await safeCloseMarketPage(context, page, JOONGNA_HOME_URL).catch(() => {});
    }
    return { success: false, error: error?.message || '중고나라 가격 수정 실패' };
  } finally {
    if (page) {
      try {
        page.off('dialog', priceDialogHandler);
      } catch {}
    }
    activeJoongnaPage = null;
  }
}
