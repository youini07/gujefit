// @ts-nocheck
/**
 * [pc-helper/src/bunjangUploader.ts]
 * 구제핏 PC 헬퍼 전용 번개장터(m.bunjang.co.kr) 크롬 자동화 업로더 (CDP 포트 9322)
 *
 * 핵심 격리 및 무결성 원칙:
 * 1) 포트 9322 + ~/gujefit_chrome_profiles/bunjang 독립 프로필 사용 (BandAdmin 9222와 충돌 제로)
 * 2) 관리품번 미표기(titleCode === '')일 때 제목에 억지로 (No-...)를 붙이지 않으며,
 *    2차 실물 검증(verifyBunjangPostInManage)에서도 제목 앞 18자 정규화 대조로 실물 PID를 안전하게 회수합니다.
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
  syncBunjangLocalStorageAcrossPages,
  reviveBunjangSessionIfNeeded,
  bringMarketWindowToFront,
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

const BUNJANG_CDP_PORT = MARKET_CDP_PORTS.bunjang; // 9322
const BUNJANG_CDP_URL = `http://localhost:${BUNJANG_CDP_PORT}`;
const BUNJANG_UPLOAD_URL = 'https://m.bunjang.co.kr/products/new';
const BUNJANG_HOME_URL = 'https://m.bunjang.co.kr/products/manage';

let cachedBunjangBrowser: any = null;
let activePage: any = null;

export async function connectBunjangBrowser(onLog?: (msg: string) => void) {
  if (cachedBunjangBrowser && cachedBunjangBrowser.isConnected()) {
    const ctx = cachedBunjangBrowser.contexts()[0];
    if (ctx) {
      await restoreMarketSessionIfNeeded(ctx, 'bunjang');
    }
    return cachedBunjangBrowser;
  }

  try {
    const browser = await chromium.connectOverCDP(BUNJANG_CDP_URL);
    cachedBunjangBrowser = browser;
    const ctx = browser.contexts()[0];
    if (ctx) {
      await restoreMarketSessionIfNeeded(ctx, 'bunjang');
      startMarketSessionWatcher(browser, ctx, 'bunjang');
    }
    return browser;
  } catch {
    onLog?.(`[번개장터] 전용 크롬(포트 ${BUNJANG_CDP_PORT})을 자동 실행합니다...`);
    launchIsolatedChromeInstance('bunjang', BUNJANG_HOME_URL);

    for (let i = 0; i < 20; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      try {
        const browser = await chromium.connectOverCDP(BUNJANG_CDP_URL);
        cachedBunjangBrowser = browser;
        const ctx = browser.contexts()[0];
        if (ctx) {
          await restoreMarketSessionIfNeeded(ctx, 'bunjang');
          startMarketSessionWatcher(browser, ctx, 'bunjang');
        }
        return browser;
      } catch {
        // 부팅 대기 재시도
      }
    }
    throw new Error(`번개장터 전용 크롬(포트 ${BUNJANG_CDP_PORT}) 자동 실행에 실패했습니다. PC에 Google Chrome이 설치되어 있는지 확인해주세요.`);
  }
}

async function ensureBunjangLoggedIn(page: any, context: any, targetUrl: string) {
  try {
    await syncBunjangLocalStorageAcrossPages(context);
    const { loggedIn, revived } = await reviveBunjangSessionIfNeeded(page, context);

    if (loggedIn) {
      if (revived || page.url().includes('/login')) {
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
        await page.waitForTimeout(1500);
      }
      return;
    }

    await restoreMarketSessionIfNeeded(context, 'bunjang');
    const retryStatus = await reviveBunjangSessionIfNeeded(page, context);
    if (retryStatus.loggedIn) {
      if (retryStatus.revived || page.url().includes('/login')) {
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
        await page.waitForTimeout(1500);
      }
      return;
    }
  } catch (e: any) {
    console.warn('[Bunjang] 로그인 상태 자동 점검 중 경고:', e?.message);
  }
}

export async function checkBunjangSession(onLog?: (msg: string) => void) {
  const browser = await connectBunjangBrowser(onLog);
  const context = browser.contexts()[0];
  if (context) {
    await restoreMarketSessionIfNeeded(context, 'bunjang');
    const targetPage = await acquireSingleMarketPage(context);
    await targetPage.goto(BUNJANG_HOME_URL, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    await ensureBunjangLoggedIn(targetPage, context, BUNJANG_HOME_URL);
    await bringMarketWindowToFront(context, targetPage);
    await persistMarketSession(context, 'bunjang');
    startMarketSessionWatcher(browser, context, 'bunjang');
  }
}

export async function cancelActiveBunjangUpload() {
  if (activePage) {
    try {
      const ctx = activePage.context();
      if (ctx && ctx.pages().length <= 1) {
        const replacement = await ctx.newPage().catch(() => null);
        if (replacement) {
          replacement.goto(BUNJANG_HOME_URL, { waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
        }
      }
      activePage.removeAllListeners('dialog');
      activePage.on('dialog', (dialog: any) => {
        handleMarketUploadDialog(dialog, {
          phase: 'cleanup',
          platformLabel: 'Bunjang Cancel',
        }).catch(() => {});
      });
      await activePage.close();
    } catch {}
    activePage = null;
  }
}

async function readBunjangAttachedImageCount(page: any): Promise<number | null> {
  return await page
    .evaluate(() => {
      const parenCounterRe = /\((\d{1,2})\s*\/\s*(12|10)\)/;
      const bareCounterRe = /(?<![\d/])(\d{1,2})\s*\/\s*12(?![\d/])/;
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
        const pm = text.match(parenCounterRe);
        if (pm) {
          const n = parseInt(pm[1], 10);
          if (n >= 0 && n <= 12) return n;
        }
        const bm = text.match(bareCounterRe);
        if (bm) {
          const n = parseInt(bm[1], 10);
          if (n >= 0 && n <= 12) return n;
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
            /(media\.bunjang|img\.bunjang|bunjang\.co\.kr\/product)/i.test(src) &&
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

async function clearBunjangPreExistingImages(page: any): Promise<number> {
  const swallowUnexpectedChooser = () => {};
  try {
    page.on('filechooser', swallowUnexpectedChooser);
    for (let guard = 0; guard < 15; guard++) {
      const current = await readBunjangAttachedImageCount(page);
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
              /(media\.bunjang|img\.bunjang|bunjang\.co\.kr\/product)/i.test(src) &&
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
      await page.waitForTimeout(180);
    }
    return (await readBunjangAttachedImageCount(page)) || 0;
  } finally {
    try {
      page.off('filechooser', swallowUnexpectedChooser);
    } catch {}
  }
}

/**
 * 번개장터 내 상품 관리(manage) 2차 실물 대조
 * - prodCode(titleCode)가 있으면 정확히 `No-${prodCode}` 경계 정규식으로 매칭하고,
 * - prodCode가 비어 있으면(관리품번 미표기/미입력) 정규화된 expectedTitle 앞 18자 일치로 매칭합니다.
 */
async function verifyBunjangPostInManage(
  page: any,
  prodCode: string,
  expectedTitle: string
): Promise<string> {
  const cleanCode = String(prodCode || '').trim().replace(/^#/, '');
  const titleNeedle = buildNormalizedTitleNeedle(expectedTitle);
  if (!cleanCode && !titleNeedle) return '';

  try {
    await page
      .goto('https://m.bunjang.co.kr/products/manage?tab=SELLING&size=30&page=0', {
        waitUntil: 'domcontentloaded',
        timeout: 20000,
      })
      .catch(() => {});
    await page.waitForTimeout(2200);

    const foundPid = await page
      .evaluate(
        ({ code, needle }: { code: string; needle: string }) => {
          const escaped = code ? code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '';
          const exactCodeRe = escaped
            ? new RegExp(`(?:^|[(\\[\\s])no-\\s*${escaped}(?=$|[)\\]\\s,/|.\\u3000]|[^0-9a-zA-Z_-])`, 'i')
            : null;
          const soldOrDeletedRe = /판매\s*완료|삭제된\s*상품|\bsold\s*out\b/i;

          const anchors = Array.from(document.querySelectorAll('a[href*="/products/"]')) as HTMLAnchorElement[];
          for (const a of anchors) {
            const href = a.getAttribute('href') || a.href || '';
            const m = href.match(/\/products\/(\d{4,})/);
            if (!m) continue;
            const targetId = m[1];

            let cardEl: HTMLElement = a;
            let cur: HTMLElement | null = a.parentElement;
            for (let depth = 0; depth < 6 && cur && cur !== document.body; depth++) {
              const innerLinks = Array.from(cur.querySelectorAll('a[href*="/products/"]'));
              const distinctPids = new Set<string>();
              for (const link of innerLinks) {
                const lh = link.getAttribute('href') || (link as HTMLAnchorElement).href || '';
                const lm = lh.match(/\/products\/(\d{4,})/);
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

    return foundPid || '';
  } catch {
    return '';
  }
}

/**
 * 번개장터 내 상품 관리(SELLING 탭)를 1회 사전 스캔하여 현재 판매중 상품 목록을 수집합니다.
 * - 왜 Fail-Open으로 설계하는가: 일시적 네트워크 지연이나 세션 만료로 사전 스캔이 실패하더라도
 *   본 업로드 파이프라인 자체가 멈추지 않고 정상 진행되어야 하기 때문입니다. (절대 throw 금지)
 */
export async function scanBunjangSellingStore(
  onLog?: (msg: string) => void
): Promise<LiveStoreScanResult> {
  const scannedAt = Date.now();
  let context: any = null;
  let page: any = null;
  try {
    const browser = await connectBunjangBrowser(onLog);
    context = browser.contexts().length > 0 ? browser.contexts()[0] : await browser.newContext();
    await restoreMarketSessionIfNeeded(context, 'bunjang');
    page = await acquireSingleMarketPage(context);
    activePage = page;

    const itemMap = new Map<string, string>();
    const MAX_PAGES = 2; // 최대 200건 (100건 × 2페이지)

    for (let pageIdx = 0; pageIdx < MAX_PAGES; pageIdx++) {
      const manageUrl = `https://m.bunjang.co.kr/products/manage?tab=SELLING&size=100&page=${pageIdx}`;
      await page.goto(manageUrl, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});

      if (pageIdx === 0) {
        await ensureBunjangLoggedIn(page, context, manageUrl);
        if (String(page.url() || '').includes('/login')) {
          onLog?.('[사전 스캔] 번개장터 로그인이 확인되지 않아 사전 스캔을 건너뜁니다.');
          return { items: [], scannedAt: Date.now() };
        }
      }

      await page.waitForSelector('a[href*="/products/"]', { timeout: 6000 }).catch(() => {});
      await page.waitForTimeout(1000);

      const pageItems: LiveStoreScanItem[] = await page
        .evaluate(() => {
          const soldOrDeletedRe = /판매\s*완료|삭제된\s*상품|\bsold\s*out\b/i;
          const results: Array<{ pid: string; title: string }> = [];
          const seen = new Map<string, string>();

          const anchors = Array.from(document.querySelectorAll('a[href*="/products/"]')) as HTMLAnchorElement[];
          for (const a of anchors) {
            const href = a.getAttribute('href') || a.href || '';
            const m = href.match(/\/products\/(\d{4,})/);
            if (!m) continue;
            const targetId = m[1];

            let cardEl: HTMLElement = a;
            let cur: HTMLElement | null = a.parentElement;
            for (let depth = 0; depth < 6 && cur && cur !== document.body; depth++) {
              const innerLinks = Array.from(cur.querySelectorAll('a[href*="/products/"]'));
              const distinctPids = new Set<string>();
              for (const link of innerLinks) {
                const lh = link.getAttribute('href') || (link as HTMLAnchorElement).href || '';
                const lm = lh.match(/\/products\/(\d{4,})/);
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

          seen.forEach((title, pid) => {
            results.push({ pid, title });
          });
          return results;
        })
        .catch(() => []);

      for (const it of pageItems) {
        const prev = itemMap.get(it.pid);
        if (!prev || it.title.length > prev.length) {
          itemMap.set(it.pid, it.title);
        }
      }

      // 1페이지가 95건 미만이면 추가 페이지가 없으므로 조기 종료합니다.
      if (pageItems.length < 95) {
        break;
      }
    }

    await persistMarketSession(context, 'bunjang').catch(() => {});
    const items: LiveStoreScanItem[] = Array.from(itemMap.entries()).map(([pid, title]) => ({ pid, title }));
    return { items, scannedAt: Date.now() };
  } catch (err: any) {
    onLog?.(`[사전 스캔] 번개장터 상점 목록 조회 중 경고(건너뜀): ${err?.message || String(err)}`);
    return { items: [], scannedAt };
  } finally {
    activePage = null;
    if (context && page) {
      await safeCloseMarketPage(context, page, BUNJANG_HOME_URL).catch(() => {});
    }
  }
}

/**
 * 구제핏 카테고리 배열을 번개장터 수동 카테고리 클릭 트리에 호환되도록 보정합니다.
 * - 유니섹스/키즈 등으로 들어온 1차 분류도 payload.gender('여성'|'남성') 기반으로 여/남성의류로 안전 연결합니다.
 */
function buildBunjangFallbackCategories(categories: string[], gender?: string): string[] {
  const rawList = Array.isArray(categories) ? categories.map((c) => String(c || '').trim()).filter(Boolean) : [];
  if (rawList.length === 0) {
    return [gender === '여성' ? '여성의류' : '남성의류'];
  }
  const first = rawList[0];
  if (first === '유니섹스' || first === '남녀공용' || first === '의류') {
    return [gender === '여성' ? '여성의류' : '남성의류', ...rawList.slice(1)];
  }
  if (first === '여성') {
    return ['여성의류', ...rawList.slice(1)];
  }
  if (first === '남성') {
    return ['남성의류', ...rawList.slice(1)];
  }
  return rawList;
}

export async function uploadToBunjang(
  productData: {
    titleCode?: string;
    priceLabelCode?: string;
    title: string;
    baseTitle?: string;
    imagePaths: string[];
    categories: string[];
    gender?: '여성' | '남성' | string;
    price: number;
    description: string;
    condition: string;
    isExchangeable?: boolean;
    size?: string;
    hashtags?: string;
    onLog?: (msg: string) => void;
  },
  injectedBrowser?: any
): Promise<string> {
  const titleCode = String(productData.titleCode ?? '').trim();
  const labelCode = String(productData.priceLabelCode || titleCode || '').trim();
  const finalTitle =
    String(productData.title || '').trim() ||
    formatMarketTitleWithCode(productData.baseTitle || '', titleCode, 40);

  const validFiles = (productData.imagePaths || [])
    .filter((p: string) => {
      if (!p || !fs.existsSync(p)) return false;
      try {
        const st = fs.statSync(p);
        return st.isFile() && st.size > 0;
      } catch {
        return false;
      }
    })
    .slice(0, 12);

  if (validFiles.length === 0) {
    throw new Error('번개장터에 업로드할 유효한 로컬 이미지 파일이 존재하지 않습니다.');
  }

  const validatedPrice = parseStrictMarketPrice(productData.price, 'bunjang', labelCode);
  const cleanPriceDigits = String(validatedPrice);

  let browser = injectedBrowser;
  if (!browser) {
    browser = await connectBunjangBrowser(productData.onLog);
  }

  const contexts = browser.contexts();
  const context = contexts.length > 0 ? contexts[0] : await browser.newContext();
  await restoreMarketSessionIfNeeded(context, 'bunjang');
  const page = await acquireSingleMarketPage(context);
  activePage = page;

  let dialogPhase: MarketUploadDialogPhase = 'prepare';
  let lastSubmitAlertMsg = '';
  const bunjangDialogHandler = async (dialog: any) => {
    if (dialogPhase === 'submit' && dialog.type() === 'alert') {
      lastSubmitAlertMsg = String(dialog.message() || '').trim();
    }
    await handleMarketUploadDialog(dialog, {
      phase: dialogPhase,
      platformLabel: 'Bunjang RPA',
    });
  };
  page.removeAllListeners('dialog');
  page.on('dialog', bunjangDialogHandler);

  try {
    if (String(page.url() || '').includes('/products/new')) {
      await page.goto('about:blank', { waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
    }
    await page.goto(BUNJANG_UPLOAD_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await ensureBunjangLoggedIn(page, context, BUNJANG_UPLOAD_URL);
    await page.waitForTimeout(600);

    if (page.url().includes('/login')) {
      throw new Error('번개장터 로그인이 되어 있지 않습니다. PC 헬퍼에서 [번개장터 로그인 창 열기] 버튼으로 먼저 1회 로그인해주세요.');
    }

    let fileInput = await page.waitForSelector('input[type="file"]', { state: 'attached', timeout: 20000 });
    await dismissInPageDraftModal(page, 'Bunjang RPA');
    let preImgCount = await clearBunjangPreExistingImages(page);
    if (preImgCount > 0) {
      await page.goto('about:blank', { waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
      await page.goto(BUNJANG_UPLOAD_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
      fileInput = await page.waitForSelector('input[type="file"]', { state: 'attached', timeout: 20000 });
      await dismissInPageDraftModal(page, 'Bunjang RPA');
      preImgCount = await clearBunjangPreExistingImages(page);
      if (preImgCount > 0) {
        throw new Error(`번개장터 등록 폼에 이전 상품 이미지(${preImgCount}장)가 남아 있어 혼입 방지를 위해 업로드를 중단했습니다.`);
      }
    }

    if (fileInput) {
      await fileInput.setInputFiles([]).catch(() => {});
      await fileInput.setInputFiles(validFiles);
    }

    const imgCount = validFiles.length;
    const maxWaitTime = imgCount * 2500 + 5000;
    try {
      await page.waitForFunction(
        (count: number) => {
          const m = (document.body?.innerText || '').match(/\((\d+)\s*\/\s*(12|10)\)/);
          if (m) return parseInt(m[1], 10) >= count;
          const imgs = document.querySelectorAll('img[src^="blob:"], img[src^="data:image"]');
          return imgs.length >= count;
        },
        imgCount,
        { timeout: maxWaitTime }
      );
    } catch {}
    await page.waitForTimeout(1000);

    const attachedCount = await readBunjangAttachedImageCount(page);
    if (attachedCount === null || attachedCount <= 0) {
      throw new Error('번개장터 사진 첨부 반영 실패 (첨부된 이미지 0장)');
    }
    if (attachedCount > imgCount) {
      throw new Error(
        `번개장터 이미지 수량 무결성 오류: 요청 ${imgCount}장 / 폼 반영 ${attachedCount}장 (타 상품 이미지 혼입 의심으로 업로드를 중단합니다)`
      );
    }

    const bunjangTitleInput = page.getByPlaceholder('상품명을 입력해 주세요');
    await bunjangTitleInput.fill(finalTitle);
    const verifyTitleVal = (await bunjangTitleInput.inputValue().catch(() => '')).trim();
    if (!verifyTitleVal) {
      throw new Error('번개장터 상품명 입력창에 제목이 반영되지 않아 업로드를 중단합니다.');
    }

    let recommendedClicked = false;
    try {
      const recommendBtn = page.getByText(/[〉>›＞]/).first();
      await recommendBtn.waitFor({ state: 'visible', timeout: 5000 });
      await recommendBtn.click();
      recommendedClicked = true;
      await page.waitForTimeout(1000);
    } catch {}

    if (!recommendedClicked) {
      const fallbackCats = buildBunjangFallbackCategories(productData.categories, productData.gender);
      for (const cat of fallbackCats) {
        try {
          const catLocators = page.getByText(cat, { exact: true });
          if ((await catLocators.count()) > 1) {
            await catLocators.last().click({ timeout: 5000 });
          } else {
            await catLocators.click({ timeout: 5000 });
          }
          await page.waitForTimeout(500);
        } catch {}
      }
    }

    let targetCondition = '사용감 적음';
    if (productData.condition) {
      const raw = productData.condition.replace(/\s+/g, '');
      if (raw.includes('새상품') || raw.includes('미사용')) targetCondition = '새 상품 (미사용)';
      else if (raw.includes('사용감없음') || raw.includes('최상')) targetCondition = '사용감 없음';
      else if (raw.includes('사용감많음') || raw.includes('많음')) targetCondition = '사용감 많음';
      else if (raw.includes('고장') || raw.includes('파손')) targetCondition = '고장/파손 상품';
      else targetCondition = '사용감 적음';
    }

    try {
      const conditionDropdown = page.locator('button, div').filter({ hasText: '상품 상태를 선택' }).last();
      if (await conditionDropdown.isVisible({ timeout: 2000 })) {
        await conditionDropdown.scrollIntoViewIfNeeded().catch(() => {});
        await conditionDropdown.click({ force: true });
        await page.waitForTimeout(500);
      }
    } catch {}

    try {
      const conditionBtn = page.getByText(targetCondition, { exact: true }).last();
      await conditionBtn.click({ timeout: 2000 });
      await page.waitForTimeout(300);
    } catch {
      await page.mouse.click(0, 0).catch(() => {});
      await page.keyboard.press('Escape').catch(() => {});
      await page.waitForTimeout(300);
    }

    try {
      const sizeDropdown = page.getByText('사이즈를 선택해 주세요', { exact: true });
      if (await sizeDropdown.isVisible()) {
        await sizeDropdown.click();
        await page.waitForTimeout(1000);
        const rawSize = productData.size ? productData.size.trim() : '';
        const commonSizes = ['Free', 'FREE', '2XS', 'XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'];
        let targetSizeStr = rawSize;
        for (const s of commonSizes) {
          const regex = new RegExp(`(^|[^a-zA-Z])${s}([^a-zA-Z]|$)`, 'i');
          if (regex.test(rawSize)) {
            targetSizeStr = s.toUpperCase() === 'FREE' ? 'Free' : s.toUpperCase();
            break;
          }
        }
        let sizeClicked = false;
        if (targetSizeStr) {
          try {
            sizeClicked = await page.evaluate((txt: string) => {
              const els = Array.from(document.querySelectorAll('button, div, span, li')) as HTMLElement[];
              for (let i = els.length - 1; i >= 0; i--) {
                const el = els[i];
                const tagName = el.tagName.toLowerCase();
                if (!['button', 'span', 'div', 'li'].includes(tagName)) continue;
                if (el.innerText && el.innerText.trim() === txt) {
                  const rect = el.getBoundingClientRect();
                  if (rect.width > 0 && rect.height > 0) {
                    el.scrollIntoView({ block: 'center' });
                    el.click();
                    return true;
                  }
                }
              }
              return false;
            }, targetSizeStr);
            if (!sizeClicked) {
              const btns = page.getByText(targetSizeStr, { exact: true });
              const count = await btns.count();
              for (let i = count - 1; i >= 0; i--) {
                const b = btns.nth(i);
                if (await b.isVisible()) {
                  await b.scrollIntoViewIfNeeded({ timeout: 200 }).catch(() => {});
                  await b.click({ force: true, timeout: 500 }).catch(() => {});
                  sizeClicked = true;
                  break;
                }
              }
            }
            await page.waitForTimeout(300);
          } catch {}
        }
        if (!sizeClicked) {
          try {
            const etcBtn = page.getByText('기타 (상품설명에 작성)').last();
            await etcBtn.scrollIntoViewIfNeeded({ timeout: 200 }).catch(() => {});
            await etcBtn.click({ force: true, timeout: 200 });
          } catch {}
        }
        const completeBtn = page.getByRole('button', { name: '완료' }).last();
        await completeBtn.scrollIntoViewIfNeeded({ timeout: 200 }).catch(() => {});
        await completeBtn.click({ force: true, timeout: 200 });
        await page.waitForTimeout(100);
      }
    } catch {} finally {
      await page.keyboard.press('Escape').catch(() => {});
      await page.mouse.click(0, 0).catch(() => {});
      await page.waitForTimeout(300);
    }

    await page
      .getByText(productData.isExchangeable ? '교환가능' : '교환불가', { exact: true })
      .last()
      .click({ timeout: 500 })
      .catch(() => {});

    const bunjangPriceInput = page.getByPlaceholder('가격을 입력해 주세요');
    await bunjangPriceInput.fill('');
    await bunjangPriceInput.fill(cleanPriceDigits);
    let verifyPriceDigits = (await bunjangPriceInput.inputValue().catch(() => '')).replace(/[^0-9]/g, '');
    if (verifyPriceDigits !== cleanPriceDigits) {
      await bunjangPriceInput.click({ clickCount: 3 }).catch(() => {});
      await bunjangPriceInput.fill(cleanPriceDigits);
      await page.waitForTimeout(200);
      verifyPriceDigits = (await bunjangPriceInput.inputValue().catch(() => '')).replace(/[^0-9]/g, '');
    }
    if (verifyPriceDigits !== cleanPriceDigits) {
      throw new Error(
        `번개장터 판매가격 불일치 차단: 요청 ${cleanPriceDigits}원 / 입력창 반영 ${verifyPriceDigits || '빈 값'}원`
      );
    }

    try {
      const descBox = page.locator('textarea').first();
      await descBox.scrollIntoViewIfNeeded().catch(() => {});
      await descBox.fill(productData.description || finalTitle);
    } catch {
      try {
        const contentEditable = page.locator('[contenteditable="true"]').first();
        await contentEditable.click({ force: true });
        await page.waitForTimeout(100);
        await page.keyboard.insertText(productData.description || finalTitle);
        await page.keyboard.press('Space');
        await page.keyboard.press('Backspace');
      } catch {}
    }

    if (productData.hashtags) {
      try {
        const tagInput = page.locator('input[placeholder*="태그를 입력해 주세요"]');
        if ((await tagInput.count()) > 0) {
          await tagInput.first().scrollIntoViewIfNeeded().catch(() => {});
          const tags = productData.hashtags
            .split(/\s+/)
            .map((t: string) => t.replace(/#/g, '').trim())
            .filter((t: string) => t.length > 0)
            .slice(0, 5);
          for (const tag of tags) {
            await tagInput.first().fill(tag);
            await page.waitForTimeout(300);
            await tagInput.first().press('Enter');
            await page.waitForTimeout(200);
          }
        }
      } catch {}
    }

    await page.mouse.click(0, 0).catch(() => {});
    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(300);

    const finalAttachedCount = await readBunjangAttachedImageCount(page);
    if (finalAttachedCount === null || finalAttachedCount <= 0) {
      throw new Error('번개장터 제출 직전 이미지 검증 실패 (첨부된 이미지 0장)');
    }
    if (finalAttachedCount > imgCount) {
      throw new Error(
        `번개장터 제출 직전 이미지 수량 무결성 오류: 요청 ${imgCount}장 / 폼 반영 ${finalAttachedCount}장`
      );
    }
    dialogPhase = 'submit';

    let apiCreatedPid = '';
    let apiErrorMsg = '';
    const bunjangResponseListener = async (res: any) => {
      try {
        const reqMethod = res.request().method();
        const resUrl = res.url();
        if (reqMethod !== 'POST' && reqMethod !== 'PUT') return;
        if (!/api\.bunjang\.co\.kr/i.test(resUrl) || !/product/i.test(resUrl)) return;
        const json = await res.json().catch(() => null);
        if (!json) return;
        const candPid = json?.data?.pid ?? json?.pid ?? json?.data?.product?.pid;
        if (candPid && /^\d{4,}$/.test(String(candPid))) {
          apiCreatedPid = String(candPid);
        }
        if (res.status() >= 400 || json?.errorCode || json?.result === 'fail') {
          const msg = json?.reason || json?.message || json?.errorCode || '';
          if (msg) apiErrorMsg = String(msg).trim();
        }
      } catch {}
    };
    page.on('response', bunjangResponseListener);

    let pid = '';
    try {
      const submitBtn = page.locator('button').filter({ hasText: /^등록하기$/ }).last();
      await submitBtn.scrollIntoViewIfNeeded().catch(() => {});
      try {
        await submitBtn.evaluate((btn: HTMLElement) => btn.click());
      } catch {
        await submitBtn.click({ force: true });
      }

      for (let i = 0; i < 60; i++) {
        await page.waitForTimeout(500);
        const currentUrl = page.url();
        const pidMatch = currentUrl.match(/\/products\/(\d{4,})/);
        if (pidMatch && pidMatch[1] && pidMatch[1] !== 'new') {
          pid = pidMatch[1];
          break;
        }
        if (apiCreatedPid && !currentUrl.includes('/products/new')) {
          pid = apiCreatedPid;
          break;
        }
        if (lastSubmitAlertMsg) {
          throw new Error(`번개장터 등록 알림 오류: ${lastSubmitAlertMsg}`);
        }
      }
    } finally {
      try {
        page.off('response', bunjangResponseListener);
      } catch {}
    }

    if (!pid && apiCreatedPid && !apiErrorMsg) {
      pid = apiCreatedPid;
    }
    if (!pid && !apiErrorMsg) {
      pid = await verifyBunjangPostInManage(page, titleCode, finalTitle);
    }

    if (!pid || !/^\d{4,}$/.test(pid)) {
      const detail = apiErrorMsg || lastSubmitAlertMsg || '필수 항목 누락 또는 번개장터 서버 응답 미확인';
      throw new Error(`번개장터 상품 등록 실패 (${detail})`);
    }

    await persistMarketSession(context, 'bunjang');
    return pid;
  } finally {
    activePage = null;
    try {
      page.off('dialog', bunjangDialogHandler);
    } catch {}
    await safeCloseMarketPage(context, page, BUNJANG_HOME_URL).catch(() => {});
  }
}

async function verifyBunjangProductAlreadyDeleted(page: any, rawPid: string): Promise<boolean> {
  try {
    const apiCheck = await page.evaluate(async (pidStr: string) => {
      try {
        const res = await fetch(`https://api.bunjang.co.kr/api/pms/v1/products-detail/${pidStr}?viewerUid=-1`, {
          method: 'GET',
          credentials: 'include',
        });
        if (res.status === 404 || res.status === 410) {
          return { deleted: true };
        }
        if (res.status === 429 || res.status >= 500) {
          return { deleted: false };
        }
        const json = await res.json().catch(() => null);
        if (!json) return { deleted: false };
        const errCodeStr = String(json.errorCode || json.reason || json.message || '');
        if (/NOT_FOUND|DELETED|삭제된|존재하지\s*않/i.test(errCodeStr)) {
          return { deleted: true };
        }
        if (res.status >= 200 && res.status < 300) {
          const prod = json?.data?.product;
          if (!prod) return { deleted: true };
          const status = String(prod.saleStatus || prod.status || '').toUpperCase();
          if (status === 'DELETED' || status === 'DELETE' || status === 'BLOCKED') {
            return { deleted: true };
          }
        }
        return { deleted: false };
      } catch {
        return { deleted: false };
      }
    }, rawPid);

    if (apiCheck && apiCheck.deleted) return true;

    let dialogMsg = '';
    const onDialog = async (dialog: any) => {
      dialogMsg = String(dialog.message() || '');
      await dialog.accept().catch(() => {});
    };
    page.on('dialog', onDialog);
    try {
      await page
        .goto(`https://m.bunjang.co.kr/products/${rawPid}`, {
          waitUntil: 'domcontentloaded',
          timeout: 15000,
        })
        .catch(() => {});
      await page.waitForTimeout(1500);
      if (/삭제|존재하지 않|찾을 수 없/.test(dialogMsg)) return true;
      const bodyText = await page.evaluate(() => document.body?.innerText || '').catch(() => '');
      if (/삭제된 상품|존재하지 않는 상품|상품이 존재하지 않거나|찾을 수 없는 상품|페이지를 찾을 수 없/.test(bodyText)) {
        return true;
      }
    } finally {
      page.off('dialog', onDialog);
    }
  } catch {}
  return false;
}

export async function deleteFromBunjang(pid: string, injectedBrowser?: any): Promise<string> {
  if (!pid) return '';
  const rawCandidate = String(pid).replace(/^d+/i, '').trim();
  const pidCheck = validateVerifiedMarketPid('bunjang', rawCandidate);
  if (!pidCheck.valid) {
    throw new Error(pidCheck.reason || `유효하지 않은 번개장터 PID입니다 (${pid})`);
  }
  const rawPid = pidCheck.normalizedPid;

  let browser = injectedBrowser;
  let context: any = null;
  let page: any = null;
  let deleteDialogHandler: any = null;
  let deleteActionDispatched = false;

  try {
    if (!browser) {
      browser = await connectBunjangBrowser();
    }
    context = browser.contexts().length > 0 ? browser.contexts()[0] : await browser.newContext();
    await restoreMarketSessionIfNeeded(context, 'bunjang');
    page = await acquireSingleMarketPage(context);
    activePage = page;

    const manageUrl = 'https://m.bunjang.co.kr/products/manage?tab=ALL&size=100&page=0';
    await page.goto(manageUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    await ensureBunjangLoggedIn(page, context, manageUrl);

    page.removeAllListeners('dialog');
    deleteDialogHandler = async (dialog: any) => {
      await dialog.accept().catch(() => {});
    };
    page.on('dialog', deleteDialogHandler);
    await page.waitForTimeout(2000);

    let productLink = page.locator(`a[href*="/products/${rawPid}"]`).first();
    if ((await productLink.count()) === 0) {
      for (let pageIdx = 1; pageIdx <= 4; pageIdx++) {
        const nextManageUrl = `https://m.bunjang.co.kr/products/manage?tab=ALL&size=100&page=${pageIdx}`;
        await page.goto(nextManageUrl, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
        await page.waitForTimeout(1600);
        const pageLinks = await page.locator('a[href*="/products/"]').count().catch(() => 0);
        if (pageLinks === 0) break;
        productLink = page.locator(`a[href*="/products/${rawPid}"]`).first();
        if ((await productLink.count()) > 0) break;
      }
    }

    if ((await productLink.count()) === 0) {
      const alreadyDeleted = await verifyBunjangProductAlreadyDeleted(page, rawPid);
      if (alreadyDeleted) {
        await persistMarketSession(context, 'bunjang').catch(() => {});
        await safeCloseMarketPage(context, page, BUNJANG_HOME_URL).catch(() => {});
        return rawPid;
      }
      throw new Error(`번개장터 상품 목록에서 ${rawPid} 상품을 찾을 수 없습니다.`);
    }

    const checkbox = productLink.locator('xpath=ancestor::*[.//input[@type="checkbox"]][1]//input[@type="checkbox"]').first();
    if ((await checkbox.count()) > 0) {
      await checkbox.evaluate((node: HTMLElement) => node.click()).catch(() => {});
    } else {
      await page.evaluate((pidStr: string) => {
        const link = document.querySelector(`a[href*="${pidStr}"]`);
        if (link) {
          const parent = link.closest('li') || link.closest('div[class*="row"]') || link.parentElement?.parentElement;
          if (parent) {
            const chk = parent.querySelector('input[type="checkbox"]') as HTMLElement | null;
            if (chk) chk.click();
          }
        }
      }, rawPid);
    }
    await page.waitForTimeout(500);

    const pcDeleteBtn = page.getByText('상품삭제').first();
    if ((await pcDeleteBtn.count()) > 0) {
      await pcDeleteBtn.click({ force: true });
      await page.waitForTimeout(1000);
      const confirmBtn = page.locator('button:has-text("삭제하기"), button:has-text("확인"), button:has-text("삭제")').last();
      if ((await confirmBtn.count()) > 0) {
        await confirmBtn.click({ force: true }).catch(() => {});
      }
      deleteActionDispatched = true;
    } else {
      const stateChangeBtn = page.getByText('판매상태변경').first();
      if ((await stateChangeBtn.count()) > 0) {
        await stateChangeBtn.click({ force: true });
      }
      await page.waitForTimeout(1000);
      const deleteOptionBtn = page.getByRole('button', { name: '삭제', exact: true }).last();
      if ((await deleteOptionBtn.count()) > 0) {
        await deleteOptionBtn.click({ force: true });
      } else {
        await page.getByText('삭제').last().click({ force: true }).catch(() => {});
      }
      await page.waitForTimeout(500);
      const completeBtn = page.locator('button:has-text("삭제하기"), button:has-text("완료"), button:has-text("확인")').last();
      if ((await completeBtn.count()) > 0) {
        await completeBtn.click({ force: true });
      } else {
        await page.keyboard.press('Enter');
      }
      deleteActionDispatched = true;
    }

    await page.waitForTimeout(3000);
    await page.keyboard.press('Escape').catch(() => {});
    await persistMarketSession(context, 'bunjang');
    await safeCloseMarketPage(context, page, BUNJANG_HOME_URL);
    return rawPid;
  } catch (error: any) {
    if (deleteActionDispatched) {
      if (page) await safeCloseMarketPage(context, page, BUNJANG_HOME_URL).catch(() => {});
      return rawPid;
    }
    if (page) await safeCloseMarketPage(context, page, BUNJANG_HOME_URL).catch(() => {});
    throw new Error(`번개장터 삭제 중 오류: ${error?.message || '알 수 없는 오류'}`);
  } finally {
    activePage = null;
    if (page && deleteDialogHandler) {
      try {
        page.off('dialog', deleteDialogHandler);
      } catch {}
    }
  }
}

export async function bumpBunjangProduct(
  pid: string,
  injectedBrowser?: any
): Promise<{ success: boolean; limitReached?: boolean; error?: string }> {
  let browser = injectedBrowser;
  let context: any = null;
  let page: any = null;
  try {
    if (!browser) {
      browser = await connectBunjangBrowser();
    }
    context = browser.contexts()[0];
    await restoreMarketSessionIfNeeded(context, 'bunjang');
    page = await acquireSingleMarketPage(context);
    activePage = page;

    const readBunjangBumpLimitToast = async () => {
      const toastTexts = await page
        .evaluate(() => {
          const nodes = Array.from(
            document.querySelectorAll(
              '.Toastify__toast-body, .sc-toast, [role="alert"], [role="dialog"], [class*="toast" i], [class*="modal" i]'
            )
          );
          return nodes.map((el) => (el.textContent || '').trim()).filter(Boolean);
        })
        .catch(() => []);
      return detectBumpLimitMessage(toastTexts);
    };

    const manageMobileUrl = 'https://m.bunjang.co.kr/products/manage?tab=SELLING&size=100&page=0';
    await page.goto(manageMobileUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await ensureBunjangLoggedIn(page, context, manageMobileUrl);
    await page.waitForTimeout(3000);

    const rowLocator = page.locator(`div[role="row"]:has(a[href*="/products/${pid}"])`).first();
    if ((await rowLocator.count()) > 0) {
      const rowUpBtn = rowLocator.locator('button', { hasText: 'UP하기' }).first();
      if ((await rowUpBtn.count()) > 0) {
        await rowUpBtn.click();
        await page.waitForTimeout(1500);
        const limitMsg = await readBunjangBumpLimitToast();
        if (limitMsg) {
          return { success: false, limitReached: true, error: limitMsg };
        }
        const confirmBtn = page.getByRole('button', { name: '확인' }).first();
        if ((await confirmBtn.count()) > 0) {
          await confirmBtn.click().catch(() => {});
        }
        return { success: true };
      }
    }

    const mobileProductUrl = `https://m.bunjang.co.kr/products/${pid}`;
    await page.goto(mobileProductUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await ensureBunjangLoggedIn(page, context, mobileProductUrl);
    await page.waitForTimeout(2000);
    const mUpButton = page.locator('button', { hasText: 'UP하기' }).first();
    if ((await mUpButton.count()) > 0) {
      await mUpButton.click();
      await page.waitForTimeout(1500);
      const limitMsg = await readBunjangBumpLimitToast();
      if (limitMsg) {
        return { success: false, limitReached: true, error: limitMsg };
      }
      return { success: true };
    }
    return { success: false, error: 'UP하기 버튼을 찾을 수 없습니다.' };
  } catch (error: any) {
    return { success: false, error: error?.message || '번개장터 상단업 오류' };
  } finally {
    activePage = null;
    if (context) await persistMarketSession(context, 'bunjang').catch(() => {});
    if (page) await safeCloseMarketPage(context, page, BUNJANG_HOME_URL);
  }
}

export async function updateBunjangProductPrice(
  pid: string,
  newPrice: number,
  priceLabelCode?: string,
  injectedBrowser?: any
): Promise<{ success: boolean; pid?: string; error?: string }> {
  if (!pid) return { success: false, error: 'PID가 없습니다.' };
  const rawPid = String(pid).replace(/^d+/i, '').trim();
  const pidCheck = validateVerifiedMarketPid('bunjang', rawPid);
  if (!pidCheck.valid) {
    return { success: false, error: pidCheck.reason || `유효하지 않은 번개장터 PID입니다 (${pid})` };
  }

  let cleanPrice = 0;
  try {
    cleanPrice = parseStrictMarketPrice(newPrice, 'bunjang', priceLabelCode);
  } catch (priceErr: any) {
    return { success: false, error: priceErr?.message || `유효하지 않은 가격입니다: ${newPrice}` };
  }

  let browser = injectedBrowser;
  let context: any = null;
  let page: any = null;
  let priceDialogPhase: MarketUploadDialogPhase = 'prepare';
  let priceDialogHandler: any = null;
  let lastPriceAlertMsg = '';

  try {
    if (!browser) {
      browser = await connectBunjangBrowser();
    }
    context = browser.contexts().length > 0 ? browser.contexts()[0] : await browser.newContext();
    await restoreMarketSessionIfNeeded(context, 'bunjang');
    page = await acquireSingleMarketPage(context);
    activePage = page;

    page.removeAllListeners('dialog');
    priceDialogHandler = async (dialog: any) => {
      if (priceDialogPhase === 'submit' && dialog.type() === 'alert') {
        lastPriceAlertMsg = String(dialog.message() || '').trim();
      }
      await handleMarketUploadDialog(dialog, {
        phase: priceDialogPhase,
        platformLabel: 'Bunjang Price',
      });
    };
    page.on('dialog', priceDialogHandler);

    const editUrl = `https://m.bunjang.co.kr/products/edit/${rawPid}`;
    await page.goto(editUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    await ensureBunjangLoggedIn(page, context, editUrl);
    await page.waitForTimeout(2000);

    let priceInput = page.getByPlaceholder('가격을 입력해 주세요').first();
    let isEditFormReady = await priceInput
      .waitFor({ state: 'visible', timeout: 3000 })
      .then(() => true)
      .catch(() => false);

    if (!isEditFormReady) {
      const detailUrl = `https://m.bunjang.co.kr/products/${rawPid}`;
      await page.goto(detailUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(2000);

      const editBtn = page.locator('button, a').filter({ hasText: /^(수정|수정하기|상품수정)$/ }).first();
      if ((await editBtn.count()) > 0 && (await editBtn.isVisible().catch(() => false))) {
        await editBtn.click({ force: true });
        await page.waitForTimeout(2500);
      } else {
        const manageUrl = 'https://m.bunjang.co.kr/products/manage?tab=SELLING&size=100&page=0';
        await page.goto(manageUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
        await page.waitForTimeout(2500);
        const rowEditBtn = page
          .locator(
            `a[href*="${rawPid}"][href*="edit"], div:has(a[href*="/products/${rawPid}"]) button:has-text("수정"), div:has(a[href*="/products/${rawPid}"]) a:has-text("수정")`
          )
          .first();
        if ((await rowEditBtn.count()) > 0) {
          await rowEditBtn.click({ force: true });
          await page.waitForTimeout(2500);
        }
      }
      priceInput = page.getByPlaceholder('가격을 입력해 주세요').first();
      isEditFormReady = await priceInput
        .waitFor({ state: 'visible', timeout: 5000 })
        .then(() => true)
        .catch(() => false);
    }

    if (!isEditFormReady) {
      throw new Error(`번개장터 가격 입력창을 찾을 수 없습니다 (PID: ${rawPid})`);
    }

    await priceInput.scrollIntoViewIfNeeded().catch(() => {});
    await priceInput.click({ clickCount: 3 }).catch(() => {});
    await priceInput.fill('');
    await priceInput.fill(String(cleanPrice));
    await page.waitForTimeout(300);

    const reflectedPrice = (await priceInput.inputValue().catch(() => '')).replace(/[^0-9]/g, '');
    if (reflectedPrice !== String(cleanPrice)) {
      throw new Error(`번개장터 수정 가격 입력값 불일치 (요청: ${cleanPrice}원, 반영: ${reflectedPrice || '빈 값'}원)`);
    }

    await page.mouse.click(0, 0).catch(() => {});
    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(300);

    let apiModifyOk = false;
    let apiModifyErr = '';
    const modifyResListener = async (res: any) => {
      try {
        const m = res.request().method();
        if (m !== 'PUT' && m !== 'POST' && m !== 'PATCH') return;
        if (!/api\.bunjang\.co\.kr/i.test(res.url()) || !/product/i.test(res.url())) return;
        if (res.status() >= 200 && res.status() < 300) {
          const j = await res.json().catch(() => null);
          if (!j || (!j.errorCode && j.result !== 'fail')) {
            apiModifyOk = true;
          } else if (j?.reason || j?.message) {
            apiModifyErr = String(j.reason || j.message);
          }
        } else if (res.status() >= 400) {
          const j = await res.json().catch(() => null);
          apiModifyErr = String(j?.reason || j?.message || `HTTP ${res.status()}`);
        }
      } catch {}
    };
    page.on('response', modifyResListener);

    priceDialogPhase = 'submit';
    let redirectedToDetail = false;
    try {
      const submitBtn = page.locator('button').filter({ hasText: /^(수정하기|등록하기|수정 완료|완료)$/ }).last();
      await submitBtn.scrollIntoViewIfNeeded().catch(() => {});
      try {
        await submitBtn.evaluate((btn: HTMLElement) => btn.click());
      } catch {
        await submitBtn.click({ force: true });
      }

      for (let i = 0; i < 30; i++) {
        await page.waitForTimeout(500);
        if (lastPriceAlertMsg) {
          throw new Error(`번개장터 수정 알림 오류: ${lastPriceAlertMsg}`);
        }
        const curUrl = page.url();
        if ((curUrl.includes(`/products/${rawPid}`) || apiModifyOk) && !curUrl.includes('/edit/')) {
          redirectedToDetail = true;
          break;
        }
      }
    } finally {
      try {
        page.off('response', modifyResListener);
      } catch {}
    }

    if (!redirectedToDetail && !apiModifyOk) {
      throw new Error(apiModifyErr || lastPriceAlertMsg || '수정 제출 후 상세 페이지 이동 및 서버 반영이 확인되지 않았습니다.');
    }

    await persistMarketSession(context, 'bunjang').catch(() => {});
    return { success: true, pid: rawPid };
  } catch (error: any) {
    return { success: false, error: error?.message || '번개장터 가격 수정 실패' };
  } finally {
    activePage = null;
    if (page && priceDialogHandler) {
      try {
        page.off('dialog', priceDialogHandler);
      } catch {}
    }
    if (page) {
      await safeCloseMarketPage(context, page, BUNJANG_HOME_URL).catch(() => {});
    }
  }
}
