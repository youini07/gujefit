// @ts-nocheck
/**
 * [pc-helper/src/fruitsWebUploader.ts]
 * 구제핏 PC 헬퍼 전용 후르츠패밀리(fruitsfamily.com/upload) 사업자 웹 자동화 업로더 (CDP 포트 9324)
 *
 * 핵심 격리 및 무결성 원칙:
 * 1) 포트 9324 + ~/gujefit_chrome_profiles/fruits 독립 프로필 사용 (BandAdmin 9224와 충돌 제로)
 * 2) '사용감 없음' / '최상' / '아주 좋은 상태' -> '아주 좋은 상태' 명시적 상태 매핑 보장
 * 3) 관리품번 미표기(titleCode === '') 상품에 대해서도 내 상점 2차 검증 시 정규화 제목 접두어 대조 지원
 */

import { chromium } from 'playwright-core';
import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import {
  MARKET_CDP_PORTS,
  launchIsolatedChromeInstance,
  persistMarketSession,
  restoreMarketSessionIfNeeded,
  startMarketSessionWatcher,
  acquireSingleMarketPage,
  safeCloseMarketPage,
  syncFruitsLocalStorageAcrossPages,
  bringMarketWindowToFront,
  handleMarketUploadDialog,
  dismissInPageDraftModal,
  type MarketUploadDialogPhase,
} from './marketSessionHelper';
import {
  formatMarketTitleWithCode,
  buildNormalizedTitleNeedle,
  parseStrictMarketPrice,
  parseFruitsGraphqlProductSlug,
  DEFAULT_FRUITS_CATEGORIES,
  mapFruitsCategoryPure,
  type LiveStoreScanItem,
  type LiveStoreScanResult,
} from './marketCoreUtils';

const FRUITS_HOME_URL = 'https://fruitsfamily.com/';
const FRUITS_UPLOAD_URL = 'https://fruitsfamily.com/upload';
const FRUITS_CDP_PORT = MARKET_CDP_PORTS.fruits; // 9324
const FRUITS_CDP_URL = `http://localhost:${FRUITS_CDP_PORT}`;

let cachedFruitsBrowser: any = null;
let activeFruitsPage: any = null;
let isFruitsWebCancelled = false;

function loadFruitsCategories(): Record<string, Record<string, string[]>> {
  try {
    const candidates = [
      app?.isPackaged && process.resourcesPath ? path.join(process.resourcesPath, 'fruits_categories.json') : '',
      path.join(__dirname, '..', 'resources', 'fruits_categories.json'),
      typeof app?.getAppPath === 'function' ? path.join(app.getAppPath(), 'resources', 'fruits_categories.json') : '',
    ].filter(Boolean);

    for (const p of candidates) {
      if (fs.existsSync(p)) {
        return JSON.parse(fs.readFileSync(p, 'utf-8'));
      }
    }
  } catch (e: any) {
    console.warn('[Fruits Web] fruits_categories.json 로드 실패, 내장 데이터를 사용합니다:', e?.message);
  }
  return DEFAULT_FRUITS_CATEGORIES;
}

export function mapFruitsCategory(
  rawCategoryStr: string = '',
  rawGender: string = '',
  title: string = ''
): [string, string, string] {
  return mapFruitsCategoryPure(rawCategoryStr, rawGender, title, loadFruitsCategories());
}

export function mapFruitsSize(rawSizeStr: string = '', mainCat: string = '', title: string = ''): string {
  const combinedSource = `${rawSizeStr || ''} ${title || ''}`.trim();
  if (!combinedSource) return 'OS';
  const raw = combinedSource.toUpperCase();

  const osOnlyCats = ['액세서리', '주얼리', '라이프', '굿즈', '가방'];
  if (osOnlyCats.includes(mainCat)) return 'OS';

  if (mainCat === '신발') {
    const match = raw.match(/(2[2-9][05]|3[01][05])/);
    return match ? match[1] : 'OS';
  }

  if (mainCat === '향수') {
    const match = raw.match(/([0-9.]+)\s*ML/i);
    if (match) {
      let val = match[1];
      if (val.endsWith('.0')) val = val.slice(0, -2);
      return `${val}ml`;
    }
    return 'OS';
  }

  const alphaMatch = raw.replace(/[()]/g, ' ').match(/\b(5XL|4XL|3XL|XXL|2XL|XL|L|M|S|XS|XXS|OS|FREE)\b/);
  if (alphaMatch) {
    const found = alphaMatch[1];
    if (found === 'FREE') return 'OS';
    if (found === '2XL') return 'XXL';
    return found;
  }

  if (mainCat === '하의' || mainCat === '치마') {
    const inchMatch = raw.match(/\b(2[4-9]|3[0-9]|40)\b/);
    if (inchMatch) return inchMatch[1];
  }

  const numMatch = raw.match(/\b0?(85|90|95|100|105|110|115|120)\b/);
  if (numMatch) {
    const numMap: Record<string, string> = {
      '85': 'XS',
      '90': 'S',
      '95': 'M',
      '100': 'L',
      '105': 'XL',
      '110': 'XXL',
      '115': '3XL',
      '120': '4XL',
    };
    return numMap[numMatch[1]] || 'OS';
  }

  const digitMatch = String(rawSizeStr || '').toUpperCase().match(/\b([0-5])\b/);
  if (digitMatch) return digitMatch[1];

  return 'OS';
}

/**
 * 후르츠패밀리 웹의 4가지 상태 라벨('새상품' | '아주 좋은 상태' | '약간의 사용감' | '사용감 있음')로 매핑합니다.
 * - '사용감 없음' / '최상' -> '아주 좋은 상태'를 명시적으로 보장합니다.
 */
export function mapFruitsCondition(rawCondition: string = ''): string {
  const cond = String(rawCondition || '').trim().toUpperCase();
  const noSpace = cond.replace(/\s+/g, '');
  if (!cond) return '아주 좋은 상태';
  if (
    noSpace.includes('새상품') ||
    noSpace.includes('미사용') ||
    noSpace.includes('미개봉') ||
    noSpace.includes('새제품') ||
    cond === 'NEW' ||
    cond === 'S' ||
    cond === 'S급'
  ) {
    return '새상품';
  }
  if (
    noSpace.includes('아주좋은') ||
    noSpace.includes('사용감없음') ||
    noSpace.includes('최상') ||
    cond === 'A' ||
    cond === 'A+' ||
    cond === 'A급'
  ) {
    return '아주 좋은 상태';
  }
  if (
    noSpace.includes('약간의사용감') ||
    noSpace.includes('사용감적음') ||
    cond === 'B' ||
    cond === 'B+' ||
    cond === 'B급'
  ) {
    return '약간의 사용감';
  }
  if (
    noSpace.includes('사용감있음') ||
    noSpace.includes('사용감많음') ||
    cond === 'C' ||
    cond === 'C급' ||
    cond === 'D' ||
    cond === 'D급'
  ) {
    return '사용감 있음';
  }
  return '아주 좋은 상태';
}

function extractBrandKeywordCandidates(explicitBrand?: string, title?: string): string[] {
  const candidates: string[] = [];
  const ignoredWords = new Set(['기타', '없음', '-', '노브랜드', 'nobrand', 'no brand', '빈티지', '구제', '일본빈티지']);

  const pushCandidate = (raw?: string) => {
    const cleaned = String(raw || '')
      .replace(/^\[[^\]]+\]\s*/, '')
      .replace(/[()[\]]/g, ' ')
      .trim();
    if (!cleaned || cleaned.length < 2) return;
    if (/^[0-9]+$/.test(cleaned)) return;
    if (ignoredWords.has(cleaned.toLowerCase())) return;
    if (!candidates.includes(cleaned)) {
      candidates.push(cleaned);
    }
  };

  const cleanBrand = String(explicitBrand || '').trim();
  if (cleanBrand) {
    pushCandidate(cleanBrand);
    const firstBrandToken = cleanBrand.split(/\s+/)[0] || '';
    pushCandidate(firstBrandToken);
  }

  const cleanTitle = String(title || '')
    .replace(/\s*\(No-[^)]+\)\s*$/i, '')
    .replace(/^\[[^\]]+\]\s*/, '')
    .trim();
  if (cleanTitle) {
    const firstTitleToken = cleanTitle.split(/\s+/)[0] || '';
    pushCandidate(firstTitleToken);
  }

  return candidates;
}

export function extractFruitsMeasurements(
  realSize: string = '',
  description: string = '',
  mainCategory: string = '',
  subCategory: string = ''
): { chest?: string; waist?: string; totalLength?: string } {
  const isBottom =
    mainCategory === '하의' ||
    mainCategory === '치마' ||
    /(바지|팬츠|데님|슬랙스|쇼츠|스커트|치마|레깅스)/.test(subCategory);

  let widthVal = '';
  let lengthVal = '';

  const descStr = String(description || '');
  const widthMatch = descStr.match(
    /(?:가슴\s*\(\s*허리\s*\)\s*단면|가슴\s*단면|허리\s*단면|가슴|허리)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(?:cm)?/i
  );
  const lengthMatch = descStr.match(/총장\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(?:cm)?/i);

  if (widthMatch && widthMatch[1]) widthVal = widthMatch[1];
  if (lengthMatch && lengthMatch[1]) lengthVal = lengthMatch[1];

  const rawReal = String(realSize || '').trim();
  if ((!widthVal || !lengthVal) && rawReal) {
    const nums = rawReal
      .split(/[,/]/)
      .map((s) => {
        const parenMatch = s.match(/\((\d+(?:\.\d+)?)\s*cm\)/i);
        if (parenMatch) return parenMatch[1];
        return s.replace(/[^0-9.]/g, '').trim();
      })
      .filter((s) => s && !isNaN(parseFloat(s)) && parseFloat(s) > 0);

    if (nums.length >= 2) {
      if (!widthVal) widthVal = nums[0];
      if (!lengthVal) lengthVal = nums[1];
    }
  }

  return {
    chest: !isBottom && widthVal ? widthVal : undefined,
    waist: isBottom && widthVal ? widthVal : undefined,
    totalLength: lengthVal || undefined,
  };
}

export async function connectFruitsBrowser(onLog?: (msg: string) => void) {
  if (cachedFruitsBrowser && cachedFruitsBrowser.isConnected()) {
    const ctx = cachedFruitsBrowser.contexts()[0];
    if (ctx) {
      await restoreMarketSessionIfNeeded(ctx, 'fruits');
    }
    return cachedFruitsBrowser;
  }

  try {
    const browser = await chromium.connectOverCDP(FRUITS_CDP_URL);
    cachedFruitsBrowser = browser;
    const ctx = browser.contexts()[0];
    if (ctx) {
      await restoreMarketSessionIfNeeded(ctx, 'fruits');
      startMarketSessionWatcher(browser, ctx, 'fruits');
    }
    return browser;
  } catch {
    onLog?.(`[후르츠 웹] 전용 크롬(포트 ${FRUITS_CDP_PORT})을 자동 실행합니다...`);
    launchIsolatedChromeInstance('fruits', FRUITS_UPLOAD_URL);

    for (let i = 0; i < 20; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      try {
        const browser = await chromium.connectOverCDP(FRUITS_CDP_URL);
        cachedFruitsBrowser = browser;
        const ctx = browser.contexts()[0];
        if (ctx) {
          await restoreMarketSessionIfNeeded(ctx, 'fruits');
          startMarketSessionWatcher(browser, ctx, 'fruits');
        }
        return browser;
      } catch {
        // 재시도
      }
    }
    throw new Error(`후르츠패밀리 전용 크롬(포트 ${FRUITS_CDP_PORT}) 자동 실행에 실패했습니다. PC에 Google Chrome이 설치되어 있는지 확인해주세요.`);
  }
}

export async function ensureFruitsLoggedIn(
  page: any,
  context: any,
  targetUrl: string = FRUITS_UPLOAD_URL
): Promise<boolean> {
  if (!page || !context) return false;
  try {
    await page.waitForTimeout(800);
    const isLoginScreen =
      page.url().includes('/login') ||
      (await page.locator('input[name="email"], button.KakaoLoginButton').count().catch(() => 0)) > 0;

    if (!isLoginScreen) {
      await persistMarketSession(context, 'fruits');
      return true;
    }

    await restoreMarketSessionIfNeeded(context, 'fruits');
    const synced = await syncFruitsLocalStorageAcrossPages(context);
    const hasRestoredToken = Object.keys(synced || {}).some((k) => k.startsWith('@secure.'));

    if (hasRestoredToken) {
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
      await page.waitForTimeout(1500);
      if (!page.url().includes('/login')) {
        await persistMarketSession(context, 'fruits');
        return true;
      }
    }
  } catch {}
  return false;
}

export async function checkFruitsSession(onLog?: (msg: string) => void) {
  const browser = await connectFruitsBrowser(onLog);
  const context = browser.contexts()[0];
  if (!context) {
    throw new Error('후르츠패밀리 브라우저 컨텍스트를 찾을 수 없습니다.');
  }
  await restoreMarketSessionIfNeeded(context, 'fruits');
  const page = await acquireSingleMarketPage(context);
  await page.goto(FRUITS_UPLOAD_URL, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  await ensureFruitsLoggedIn(page, context, FRUITS_UPLOAD_URL);
  await bringMarketWindowToFront(context, page);
  await persistMarketSession(context, 'fruits');
  startMarketSessionWatcher(browser, context, 'fruits');
}

export async function cancelActiveFruitsWebUpload() {
  isFruitsWebCancelled = true;
  if (activeFruitsPage) {
    const target = activeFruitsPage;
    const cancelGuard = async (dialog: any) => {
      await handleMarketUploadDialog(dialog, { phase: 'cleanup', platformLabel: 'Fruits Cancel' });
    };
    try {
      target.on?.('dialog', cancelGuard);
      await target.goto('about:blank', { timeout: 3000 }).catch(() => {});
    } catch {} finally {
      try {
        target.off?.('dialog', cancelGuard);
      } catch {}
      activeFruitsPage = null;
    }
  }
}

async function countFruitsPreviewItems(page: any): Promise<number> {
  return await page
    .evaluate(() => {
      const items = document.querySelectorAll('.ImageUpload-previewItem');
      if (items.length > 0) return items.length;
      return document.querySelectorAll('.ImageUpload-deleteButton').length;
    })
    .catch(() => 0);
}

async function clearFruitsPreviewItems(page: any): Promise<number> {
  const deleteBtns = page.locator('.ImageUpload-deleteButton');
  for (let guard = 0; guard < 20; guard++) {
    const cnt = await deleteBtns.count().catch(() => 0);
    if (cnt <= 0) break;
    await deleteBtns.first().click({ force: true }).catch(() => {});
    await page.waitForTimeout(140);
  }
  return await countFruitsPreviewItems(page);
}

async function selectRadioByValue(page: any, inputName: string, targetValue: string): Promise<boolean> {
  const matchedValue: string | null = await page.evaluate(
    ({ name, val }: { name: string; val: string }) => {
      const inputs = Array.from(document.querySelectorAll(`input[type="radio"][name="${name}"]`)) as HTMLInputElement[];
      if (inputs.length === 0) return null;

      const normVal = val.replace(/\s+/g, '').toLowerCase();
      let matched = inputs.find((el) => el.value === val && !el.disabled);
      if (!matched) {
        matched = inputs.find((el) => el.value.replace(/\s+/g, '').toLowerCase() === normVal && !el.disabled);
      }
      return matched ? matched.value : null;
    },
    { name: inputName, val: targetValue }
  );

  if (!matchedValue) return false;

  const checked = await page.evaluate(
    ({ name, val }: { name: string; val: string }) => {
      const inputs = Array.from(document.querySelectorAll(`input[type="radio"][name="${name}"]`)) as HTMLInputElement[];
      const matched = inputs.find((el) => el.value === val && !el.disabled);
      if (!matched) return false;
      const label = matched.closest('label') as HTMLElement | null;
      if (label) {
        label.scrollIntoView({ block: 'nearest', behavior: 'instant' as ScrollBehavior });
        label.click();
      }
      if (!matched.checked) {
        matched.click();
      }
      return Boolean(matched.checked);
    },
    { name: inputName, val: matchedValue }
  );

  await page.waitForTimeout(100);
  return Boolean(checked);
}

async function dismissFruitsWebNoticeModals(page: any): Promise<void> {
  try {
    await page.evaluate(() => {
      const modalRoots = Array.from(
        document.querySelectorAll('[role="dialog"], [class*="Modal"], [class*="modal"], [class*="Popup"], [class*="popup"]')
      ) as HTMLElement[];
      const safeTexts = ['오늘 하루 보지 않기', '다시 보지 않기', '오늘 그만 보기', '닫기', '확인했어요', '나중에'];
      for (const root of modalRoots) {
        const rootText = (root.innerText || '').trim();
        if (/임시\s*저장|이어서\s*작성/.test(rootText)) continue;
        const btns = Array.from(root.querySelectorAll('button, [role="button"]')) as HTMLElement[];
        for (const btn of btns) {
          const label = (btn.innerText || btn.getAttribute('aria-label') || '').trim();
          if (safeTexts.some((t) => label === t || label.includes(t)) || btn.className.toLowerCase().includes('close')) {
            btn.click();
            break;
          }
        }
      }
    });
  } catch {}
}

async function verifyFruitsWebPostInMyShop(
  page: any,
  prodCode: string,
  expectedTitle: string
): Promise<string> {
  const cleanCode = String(prodCode || '').trim().replace(/^#/, '');
  const titleNeedle = buildNormalizedTitleNeedle(expectedTitle);
  if (!cleanCode && !titleNeedle) return '';

  try {
    let sellerHref = await page
      .evaluate(() => {
        const link = document.querySelector('a[href^="/seller/"]') as HTMLAnchorElement | null;
        return link ? link.getAttribute('href') || '' : '';
      })
      .catch(() => '');

    if (!sellerHref) {
      await page.goto(FRUITS_HOME_URL, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
      await page.waitForTimeout(1800);
      sellerHref = await page
        .evaluate(() => {
          const link = document.querySelector('a[href^="/seller/"]') as HTMLAnchorElement | null;
          return link ? link.getAttribute('href') || '' : '';
        })
        .catch(() => '');
    }

    if (!sellerHref) return '';

    const fullShopUrl = sellerHref.startsWith('http') ? sellerHref : `https://fruitsfamily.com${sellerHref}`;

    for (let attempt = 0; attempt < 2; attempt++) {
      await page.goto(fullShopUrl, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
      await page.waitForTimeout(attempt === 0 ? 2200 : 2800);

      const matchedSlug = await page
        .evaluate(
          ({ code, needle }: { code: string; needle: string }) => {
            const escaped = code ? code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '';
            const exactCodeRe = escaped
              ? new RegExp(`(?:^|[(\\[\\s])no-\\s*${escaped}(?=$|[)\\]\\s,/|.\\u3000]|[^0-9a-zA-Z_-])`, 'i')
              : null;
            const soldOrDeletedRe = /판매\s*완료|삭제된\s*상품|\bsold\s*out\b/i;
            const reservedSlugRe = /^(edit|new|upload|login|seller)$/i;

            const anchors = Array.from(document.querySelectorAll('a[href*="/product/"]')) as HTMLAnchorElement[];
            for (const a of anchors) {
              const href = a.getAttribute('href') || a.href || '';
              const m = href.match(/\/product\/([a-z0-9_-]+)/i);
              if (!m || !m[1] || reservedSlugRe.test(m[1])) continue;
              const targetSlug = m[1];

              let cardEl: HTMLElement = a;
              let cur: HTMLElement | null = a.parentElement;
              for (let depth = 0; depth < 6 && cur && cur !== document.body; depth++) {
                const innerLinks = Array.from(cur.querySelectorAll('a[href*="/product/"]'));
                const distinctSlugs = new Set<string>();
                for (const link of innerLinks) {
                  const lh = link.getAttribute('href') || (link as HTMLAnchorElement).href || '';
                  const lm = lh.match(/\/product\/([a-z0-9_-]+)/i);
                  if (lm && lm[1] && !reservedSlugRe.test(lm[1])) distinctSlugs.add(lm[1]);
                }
                if (distinctSlugs.size > 1) break;
                cardEl = cur;
                cur = cur.parentElement;
              }

              const cardText = `${a.innerText || a.textContent || ''} ${cardEl.innerText || cardEl.textContent || ''}`;
              if (soldOrDeletedRe.test(cardText)) continue;

              if (exactCodeRe) {
                if (exactCodeRe.test(cardText)) return targetSlug;
              } else if (needle) {
                const normalizedCard = cardText.replace(/\s+/g, ' ').toLowerCase();
                if (normalizedCard.includes(needle)) return targetSlug;
              }
            }
            return '';
          },
          { code: cleanCode, needle: titleNeedle }
        )
        .catch(() => '');

      if (matchedSlug) {
        return matchedSlug;
      }
    }
    return '';
  } catch {
    return '';
  }
}

export async function tryRecoverFruitsPidFromWebSession(
  prodCode: string,
  expectedTitle: string = ''
): Promise<string> {
  if (!prodCode && !expectedTitle) return '';
  let page: any = null;
  let context: any = null;
  try {
    const res = await fetch(`${FRUITS_CDP_URL}/json/version`, { signal: AbortSignal.timeout(1200) }).catch(() => null);
    if (!res || !res.ok) return '';
    const browser = await connectFruitsBrowser();
    context = browser.contexts()[0];
    if (!context) return '';
    await restoreMarketSessionIfNeeded(context, 'fruits');
    page = await context.newPage();
    await page.goto(FRUITS_HOME_URL, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const slug = await verifyFruitsWebPostInMyShop(page, prodCode, expectedTitle);
    return slug ? `f_${slug}` : '';
  } catch {
    return '';
  } finally {
    if (page) {
      await page.close().catch(() => {});
    }
  }
}

/**
 * 후르츠패밀리 웹 판매자 상점 페이지를 1회 사전 스캔하여 현재 판매중 상품 목록을 수집합니다.
 * - Fail-Open 원칙: 세션 만료/네트워크 오류 등 어떤 예외가 발생해도 절대 throw하지 않고 빈 목록을 반환합니다.
 */
export async function scanFruitsWebSellingStore(
  onLog?: (msg: string) => void
): Promise<LiveStoreScanResult> {
  const scannedAt = Date.now();
  let context: any = null;
  let page: any = null;
  try {
    const browser = await connectFruitsBrowser(onLog);
    context = browser.contexts().length > 0 ? browser.contexts()[0] : await browser.newContext();
    await restoreMarketSessionIfNeeded(context, 'fruits');
    page = await acquireSingleMarketPage(context);
    activeFruitsPage = page;

    await page.goto(FRUITS_HOME_URL, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
    const loggedIn = await ensureFruitsLoggedIn(page, context, FRUITS_HOME_URL);
    if (!loggedIn || String(page.url() || '').includes('/login')) {
      onLog?.('[사전 스캔] 후르츠패밀리 웹 로그인이 확인되지 않아 사전 스캔을 건너뜁니다.');
      return { items: [], scannedAt: Date.now() };
    }

    await page.waitForTimeout(1200);
    let sellerHref = await page
      .evaluate(() => {
        const link = document.querySelector('a[href^="/seller/"]') as HTMLAnchorElement | null;
        return link ? link.getAttribute('href') || '' : '';
      })
      .catch(() => '');

    if (!sellerHref) {
      await page.waitForTimeout(1200);
      sellerHref = await page
        .evaluate(() => {
          const link = document.querySelector('a[href^="/seller/"]') as HTMLAnchorElement | null;
          return link ? link.getAttribute('href') || '' : '';
        })
        .catch(() => '');
    }

    if (!sellerHref) {
      onLog?.('[사전 스캔] 후르츠패밀리 판매자 상점 링크를 찾지 못해 사전 스캔을 건너뜁니다.');
      return { items: [], scannedAt: Date.now() };
    }

    const fullShopUrl = sellerHref.startsWith('http') ? sellerHref : `https://fruitsfamily.com${sellerHref}`;
    await page.goto(fullShopUrl, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
    await page.waitForSelector('a[href*="/product/"]', { timeout: 6000 }).catch(() => {});
    await page.waitForTimeout(1000);

    // 최대 3회 하단 스크롤로 최근 판매중 상품 카드들을 추가 로드합니다.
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
        const soldOrDeletedRe = /판매\s*완료|삭제된\s*상품|\bsold\s*out\b/i;
        const reservedSlugRe = /^(edit|new|upload|login|seller)$/i;
        const seen = new Map<string, string>();

        const anchors = Array.from(document.querySelectorAll('a[href*="/product/"]')) as HTMLAnchorElement[];
        for (const a of anchors) {
          const href = a.getAttribute('href') || a.href || '';
          const m = href.match(/\/product\/([a-z0-9_-]+)/i);
          if (!m || !m[1] || reservedSlugRe.test(m[1])) continue;
          const targetSlug = m[1];
          const normalizedPid = `f_${targetSlug}`;

          let cardEl: HTMLElement = a;
          let cur: HTMLElement | null = a.parentElement;
          for (let depth = 0; depth < 6 && cur && cur !== document.body; depth++) {
            const innerLinks = Array.from(cur.querySelectorAll('a[href*="/product/"]'));
            const distinctSlugs = new Set<string>();
            for (const link of innerLinks) {
              const lh = link.getAttribute('href') || (link as HTMLAnchorElement).href || '';
              const lm = lh.match(/\/product\/([a-z0-9_-]+)/i);
              if (lm && lm[1] && !reservedSlugRe.test(lm[1])) distinctSlugs.add(lm[1]);
            }
            if (distinctSlugs.size > 1) break;
            cardEl = cur;
            cur = cur.parentElement;
          }

          const cardText = `${a.innerText || a.textContent || ''} ${cardEl.innerText || cardEl.textContent || ''}`
            .replace(/\s+/g, ' ')
            .trim();
          if (!cardText || soldOrDeletedRe.test(cardText)) continue;

          const prev = seen.get(normalizedPid);
          if (!prev || cardText.length > prev.length) {
            seen.set(normalizedPid, cardText);
          }
        }

        return Array.from(seen.entries()).map(([pid, title]) => ({ pid, title }));
      })
      .catch(() => []);

    await persistMarketSession(context, 'fruits').catch(() => {});
    return { items, scannedAt: Date.now() };
  } catch (err: any) {
    onLog?.(`[사전 스캔] 후르츠패밀리 상점 목록 조회 중 경고(건너뜀): ${err?.message || String(err)}`);
    return { items: [], scannedAt };
  } finally {
    activeFruitsPage = null;
    if (context && page) {
      await safeCloseMarketPage(context, page, FRUITS_HOME_URL).catch(() => {});
    }
  }
}

export async function uploadToFruitsWeb(data: {
  titleCode?: string;
  priceLabelCode?: string;
  title: string;
  baseTitle?: string;
  price: number;
  description: string;
  category?: string;
  gender?: string;
  size?: string;
  realSize?: string;
  condition?: string;
  brand?: string;
  shippingFee?: number;
  shippingFeeIsland?: number;
  imagePaths: string[];
  onLog?: (msg: string) => void;
}): Promise<{ success: boolean; pid?: string; error?: string }> {
  isFruitsWebCancelled = false;
  let browser: any = null;
  let context: any = null;
  let page: any = null;
  let lastAlertMessage = '';
  let dialogPhase: MarketUploadDialogPhase = 'prepare';

  const dialogHandler = async (dialog: any) => {
    await handleMarketUploadDialog(dialog, {
      phase: dialogPhase,
      platformLabel: 'Fruits Web',
      onMessage: (msg, type) => {
        if (type === 'alert') {
          lastAlertMessage = msg;
        }
      },
    });
  };

  try {
    const validFiles = (data.imagePaths || [])
      .filter((p) => {
        if (!p || !fs.existsSync(p)) return false;
        try {
          const st = fs.statSync(p);
          return st.isFile() && st.size > 0;
        } catch {
          return false;
        }
      })
      .slice(0, 10);
    if (validFiles.length === 0) {
      return { success: false, error: '업로드할 유효한 로컬 이미지 파일이 존재하지 않습니다.' };
    }

    const titleCode = String(data.titleCode ?? '').trim();
    const labelCode = String(data.priceLabelCode || titleCode || '').trim();
    const salePrice = parseStrictMarketPrice(data.price, 'fruits', labelCode);

    browser = await connectFruitsBrowser(data.onLog);
    context = browser.contexts()[0];
    if (!context) {
      return { success: false, error: '크롬 브라우저 컨텍스트를 가져올 수 없습니다.' };
    }

    await restoreMarketSessionIfNeeded(context, 'fruits');
    page = await acquireSingleMarketPage(context);
    activeFruitsPage = page;
    page.removeAllListeners('dialog');
    page.on('dialog', dialogHandler);

    if (String(page.url() || '').includes('/upload')) {
      await page.goto('about:blank', { waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
    }
    await page.goto(FRUITS_UPLOAD_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await ensureFruitsLoggedIn(page, context, FRUITS_UPLOAD_URL);
    await page.waitForTimeout(1000);

    if (lastAlertMessage.includes('PC 업로드 기능을 사용할 수 없습니다')) {
      return {
        success: false,
        error: '현재 로그인된 후르츠패밀리 계정은 사업자 웹 업로드 권한이 없습니다. 사업자 계정으로 로그인하거나 PC 헬퍼에서 [LDPlayer 앱 모드]로 변경해주세요.',
      };
    }

    if (page.url().includes('/login') || (await page.locator('input[name="email"], h1.page-title:has-text("로그인")').count()) > 0) {
      await page.bringToFront().catch(() => {});
      const loginStart = Date.now();
      let loggedIn = false;
      while (Date.now() - loginStart < 60000) {
        if (isFruitsWebCancelled) throw new Error('사용자에 의해 업로드가 취소되었습니다.');
        await page.waitForTimeout(1500);
        const curUrl = page.url();
        if (!curUrl.includes('/login') && !curUrl.includes('/signUp')) {
          loggedIn = true;
          break;
        }
      }
      if (!loggedIn) {
        return {
          success: false,
          error: '후르츠패밀리 로그인이 되어 있지 않습니다. PC 헬퍼에서 [후르츠 웹 로그인 창 열기] 버튼으로 먼저 로그인해주세요.',
        };
      }
      await persistMarketSession(context, 'fruits');
      if (!page.url().includes('/upload')) {
        await page.goto(FRUITS_UPLOAD_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.waitForTimeout(1500);
      }
    }

    await page.waitForSelector('input#title', { state: 'visible', timeout: 15000 });
    await page.waitForSelector('input#image-upload', { state: 'attached', timeout: 15000 });
    await page.waitForSelector('input[type="radio"][name="category"]', { state: 'attached', timeout: 10000 }).catch(() => {});
    await persistMarketSession(context, 'fruits');

    if (isFruitsWebCancelled) throw new Error('사용자에 의해 업로드가 취소되었습니다.');

    await dismissInPageDraftModal(page, 'Fruits Web');
    await dismissFruitsWebNoticeModals(page);
    let remainingPreCount = await clearFruitsPreviewItems(page);
    if (remainingPreCount > 0) {
      await page.goto('about:blank', { waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
      await page.goto(FRUITS_UPLOAD_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForSelector('input#title', { state: 'visible', timeout: 15000 });
      await page.waitForSelector('input#image-upload', { state: 'attached', timeout: 15000 });
      await dismissInPageDraftModal(page, 'Fruits Web');
      remainingPreCount = await clearFruitsPreviewItems(page);
      if (remainingPreCount > 0) {
        throw new Error(`후르츠패밀리 폼에 이전 상품 이미지(${remainingPreCount}장)가 남아 있어 업로드를 중단했습니다.`);
      }
    }

    const fileInput = page.locator('input#image-upload[type="file"]').first();
    await fileInput.setInputFiles([]).catch(() => {});
    await fileInput.setInputFiles(validFiles);

    try {
      await page.waitForFunction(
        (expectedCount: number) => {
          const busyOverlay = document.querySelector('.ImageUpload-processingOverlay, .ImageUpload-dropzone--processing');
          const items = document.querySelectorAll('.ImageUpload-previewItem');
          const count = items.length > 0 ? items.length : document.querySelectorAll('.ImageUpload-deleteButton').length;
          return !busyOverlay && count >= expectedCount;
        },
        validFiles.length,
        { timeout: 30000 }
      );
    } catch {
      await page.waitForFunction(
        () => {
          const busyOverlay = document.querySelector('.ImageUpload-processingOverlay, .ImageUpload-dropzone--processing');
          const items = document.querySelectorAll('.ImageUpload-previewItem');
          const count = items.length > 0 ? items.length : document.querySelectorAll('.ImageUpload-deleteButton').length;
          return !busyOverlay && count >= 1;
        },
        undefined,
        { timeout: 10000 }
      );
    }
    await page.waitForTimeout(400);

    const attachedCount = await countFruitsPreviewItems(page);
    if (attachedCount <= 0) {
      throw new Error('후르츠패밀리 이미지 첨부 반영 실패 (프리뷰 0장)');
    }
    if (attachedCount > validFiles.length) {
      throw new Error(`후르츠패밀리 이미지 수량 무결성 오류: 요청 ${validFiles.length}장 / 폼 반영 ${attachedCount}장`);
    }

    if (isFruitsWebCancelled) throw new Error('사용자에 의해 업로드가 취소되었습니다.');

    const baseTitle = String(data.baseTitle || data.title || '')
      .replace(/(?:\s*\(No-[^)]+\))+\s*$/gi, '')
      .trim();
    const finalTitle =
      String(data.title || '').trim() ||
      formatMarketTitleWithCode(baseTitle, titleCode, 50);

    const titleInput = page.locator('input#title[name="title"]');
    await titleInput.click();
    await titleInput.fill(finalTitle);
    const verifiedTitleVal = (await titleInput.inputValue().catch(() => '')).trim();
    if (!verifiedTitleVal) {
      throw new Error('후르츠패밀리 웹 제목 입력창에 상품명이 반영되지 않아 업로드를 중단합니다.');
    }

    const suggWaitStart = Date.now();
    while (Date.now() - suggWaitStart < 3500) {
      await page.waitForTimeout(300);
      const clickedBrandName = await page.evaluate(() => {
        const existingBrand = (document.querySelector('input[name="brand"]') as HTMLInputElement | null)?.value?.trim();
        if (existingBrand) return existingBrand;

        const sections = Array.from(document.querySelectorAll('.SuggestionList-section'));
        for (const sec of sections) {
          const labelText = (sec.querySelector('.label')?.textContent || '').trim();
          if (labelText.includes('브랜드 추천')) {
            const firstOpt = sec.querySelector('label.common-option') as HTMLElement | null;
            if (firstOpt) {
              const radioInput = firstOpt.querySelector('input[type="radio"]') as HTMLElement | null;
              if (radioInput) {
                radioInput.click();
              } else {
                firstOpt.click();
              }
              return (firstOpt.querySelector('.common-label')?.textContent || firstOpt.innerText || '').trim();
            }
          }
        }
        return null;
      });
      if (clickedBrandName) {
        await page.waitForTimeout(250);
        const verifiedBrand = await page
          .evaluate(() => (document.querySelector('input[name="brand"]') as HTMLInputElement | null)?.value?.trim() || '')
          .catch(() => '');
        if (verifiedBrand) break;
      }
    }

    let finalDesc = String(data.description || '').trim();
    if (finalDesc.length < 10) {
      finalDesc = `${finalTitle}\n${finalDesc}\n상세 사진 참고 부탁드립니다.`.trim();
    }
    if (finalDesc.length > 2500) {
      finalDesc = finalDesc.slice(0, 2500);
    }
    const descTextarea = page.locator('textarea#description[name="description"]');
    await descTextarea.click();
    await descTextarea.fill(finalDesc);
    await page.waitForTimeout(300);

    if (isFruitsWebCancelled) throw new Error('사용자에 의해 업로드가 취소되었습니다.');

    const [mappedGender, mappedMainCat, mappedSubCat] = mapFruitsCategory(
      data.category || '',
      data.gender || '남성',
      baseTitle
    );

    await selectRadioByValue(page, 'gender', mappedGender);
    await page.waitForTimeout(450);
    await page.waitForFunction(
      () => {
        const loading = document.querySelector('.ProductDetailInfo-loadingIndicator');
        const catRadios = Array.from(document.querySelectorAll('input[type="radio"][name="category"]')) as HTMLInputElement[];
        return !loading && catRadios.length > 0 && catRadios.some((r) => !r.disabled);
      },
      null,
      { timeout: 10000 }
    );
    await page.waitForTimeout(200);

    let actualMainCat = mappedMainCat;
    const catSelected = await selectRadioByValue(page, 'category', mappedMainCat);
    if (!catSelected) {
      actualMainCat = '상의';
      await selectRadioByValue(page, 'category', '상의');
    }
    await page.waitForTimeout(300);
    await page.waitForFunction(
      () => {
        const loading = document.querySelector('.ProductDetailInfo-loadingIndicator');
        const subRadios = Array.from(document.querySelectorAll('input[type="radio"][name="subCategory"]')) as HTMLInputElement[];
        return !loading && subRadios.length > 0 && subRadios.some((r) => !r.disabled);
      },
      null,
      { timeout: 10000 }
    );
    await page.waitForTimeout(200);

    let subSelected = await selectRadioByValue(page, 'subCategory', mappedSubCat);
    if (!subSelected) {
      const fallbackSub = `기타(${actualMainCat})`;
      subSelected = await selectRadioByValue(page, 'subCategory', fallbackSub);
    }
    if (!subSelected) {
      const lastAvailableSub = await page.evaluate(() => {
        const subs = Array.from(document.querySelectorAll('input[type="radio"][name="subCategory"]:not(:disabled)')) as HTMLInputElement[];
        return subs.length > 0 ? subs[subs.length - 1].value : null;
      });
      if (lastAvailableSub) {
        await selectRadioByValue(page, 'subCategory', lastAvailableSub);
      }
    }

    await page.waitForTimeout(450);
    await page
      .waitForFunction(
        () => {
          const loading = document.querySelector('.ProductDetailInfo-loadingIndicator');
          const sizeRadios = Array.from(document.querySelectorAll('input[type="radio"][name="size"]')) as HTMLInputElement[];
          return !loading && sizeRadios.length > 0 && sizeRadios.some((r) => !r.disabled);
        },
        null,
        { timeout: 10000 }
      )
      .catch(() => {});
    await page.waitForTimeout(200);

    const targetSize = mapFruitsSize(data.size || '', actualMainCat, baseTitle);
    let sizeSelected = await selectRadioByValue(page, 'size', targetSize);
    if (!sizeSelected && targetSize !== 'OS') {
      sizeSelected = await selectRadioByValue(page, 'size', 'OS');
    }
    if (!sizeSelected) {
      const firstAvailableSize = await page.evaluate(() => {
        const sizes = Array.from(document.querySelectorAll('input[type="radio"][name="size"]:not(:disabled)')) as HTMLInputElement[];
        return sizes.length > 0 ? sizes[0].value : null;
      });
      if (firstAvailableSize) {
        await selectRadioByValue(page, 'size', firstAvailableSize);
      }
    }
    await page.waitForTimeout(200);

    const targetCondition = mapFruitsCondition(data.condition || '');
    let condSelected = await selectRadioByValue(page, 'condition', targetCondition);
    if (!condSelected) {
      condSelected = await selectRadioByValue(page, 'condition', '아주 좋은 상태');
    }
    if (!condSelected) {
      const firstAvailableCond = await page.evaluate(() => {
        const conds = Array.from(document.querySelectorAll('input[type="radio"][name="condition"]:not(:disabled)')) as HTMLInputElement[];
        return conds.length > 0 ? conds[0].value : null;
      });
      if (firstAvailableCond) {
        await selectRadioByValue(page, 'condition', firstAvailableCond);
      }
    }
    await page.waitForTimeout(200);

    let currentBrandVal = await page
      .evaluate(() => {
        const el = document.querySelector('input[name="brand"]') as HTMLInputElement | null;
        return el ? el.value.trim() : '';
      })
      .catch(() => '');

    if (!currentBrandVal) {
      const lateSuggestedBrand = await page
        .evaluate(() => {
          const sections = Array.from(document.querySelectorAll('.SuggestionList-section'));
          for (const sec of sections) {
            const labelText = (sec.querySelector('.label')?.textContent || '').trim();
            if (labelText.includes('브랜드 추천')) {
              const firstOpt = sec.querySelector('label.common-option') as HTMLElement | null;
              if (firstOpt) {
                const radioInput = firstOpt.querySelector('input[type="radio"]') as HTMLElement | null;
                if (radioInput) {
                  radioInput.click();
                } else {
                  firstOpt.click();
                }
                return (firstOpt.querySelector('.common-label')?.textContent || firstOpt.innerText || '').trim();
              }
            }
          }
          return null;
        })
        .catch(() => null);

      if (lateSuggestedBrand) {
        await page.waitForTimeout(250);
        currentBrandVal = await page
          .evaluate(() => {
            const el = document.querySelector('input[name="brand"]') as HTMLInputElement | null;
            return el ? el.value.trim() : '';
          })
          .catch(() => '');
      }
    }

    const brandCandidates = extractBrandKeywordCandidates(data.brand, baseTitle);
    if (!currentBrandVal && brandCandidates.length > 0) {
      try {
        const brandSearchInput = page.locator('.ProductBrandInfo-searchContainer input.form-input').first();
        if ((await brandSearchInput.count()) > 0) {
          await brandSearchInput
            .evaluate((el: HTMLElement) => el.scrollIntoView({ block: 'nearest', behavior: 'instant' as ScrollBehavior }))
            .catch(() => {});

          for (const kw of brandCandidates) {
            await brandSearchInput.click({ force: true });
            await brandSearchInput.fill('');
            await brandSearchInput.fill(kw);

            const itemWaitStart = Date.now();
            let resultCount = 0;
            const resultItems = page.locator('.ProductBrandInfo-brandSearchResults .ProductBrandInfo-brandResultItem');
            while (Date.now() - itemWaitStart < 1500) {
              await page.waitForTimeout(250);
              resultCount = await resultItems.count().catch(() => 0);
              if (resultCount > 0) break;
            }

            if (resultCount > 0) {
              await resultItems.first().click({ force: true });
              await page.waitForTimeout(250);
              currentBrandVal = await page
                .evaluate(() => {
                  const el = document.querySelector('input[name="brand"]') as HTMLInputElement | null;
                  return el ? el.value.trim() : '';
                })
                .catch(() => '');
              if (currentBrandVal) break;
            }
          }

          if (!currentBrandVal && (await brandSearchInput.count()) > 0) {
            await brandSearchInput.fill('').catch(() => {});
          }
        }
      } catch {}
    }

    try {
      const actualSubCat = await page
        .evaluate(() => {
          const el = document.querySelector('input[type="radio"][name="subCategory"]:checked') as HTMLInputElement | null;
          return el ? el.value : '';
        })
        .catch(() => mappedSubCat);

      const meas = extractFruitsMeasurements(data.realSize || '', finalDesc, actualMainCat, actualSubCat || mappedSubCat);

      if (meas.totalLength || meas.chest || meas.waist) {
        await page
          .waitForFunction(() => !document.querySelector('.ProductMeasurementInfo-loadingIndicator'), null, { timeout: 5000 })
          .catch(() => {});
        await page.waitForTimeout(150);

        if (meas.totalLength) {
          const lengthInput = page.locator('input.ProductMeasurementInfo-input[aria-label^="총장"]').first();
          if ((await lengthInput.count()) > 0) {
            await lengthInput
              .evaluate((el: HTMLElement) => el.scrollIntoView({ block: 'nearest', behavior: 'instant' as ScrollBehavior }))
              .catch(() => {});
            await lengthInput.fill(String(meas.totalLength));
            await lengthInput.dispatchEvent('blur').catch(() => {});
          }
        }
        if (meas.chest) {
          const chestInput = page.locator('input.ProductMeasurementInfo-input[aria-label="가슴 단면"]').first();
          if ((await chestInput.count()) > 0) {
            await chestInput
              .evaluate((el: HTMLElement) => el.scrollIntoView({ block: 'nearest', behavior: 'instant' as ScrollBehavior }))
              .catch(() => {});
            await chestInput.fill(String(meas.chest));
            await chestInput.dispatchEvent('blur').catch(() => {});
          }
        }
        if (meas.waist) {
          const waistInput = page.locator('input.ProductMeasurementInfo-input[aria-label="허리 단면"]').first();
          if ((await waistInput.count()) > 0) {
            await waistInput
              .evaluate((el: HTMLElement) => el.scrollIntoView({ block: 'nearest', behavior: 'instant' as ScrollBehavior }))
              .catch(() => {});
            await waistInput.fill(String(meas.waist));
            await waistInput.dispatchEvent('blur').catch(() => {});
          }
        }
        await page.waitForTimeout(150);
      }
    } catch {}

    const shippingFee = Math.max(0, Math.min(100000, Math.round(Number(data.shippingFee) || 0)));
    const shippingFeeIsland = Math.max(0, Math.min(100000, Math.round(Number(data.shippingFeeIsland) || 0)));

    const shipInput = page.locator('input[name="shipping_fee"]').first();
    if ((await shipInput.count()) > 0) {
      await shipInput
        .evaluate((el: HTMLElement) => el.scrollIntoView({ block: 'nearest', behavior: 'instant' as ScrollBehavior }))
        .catch(() => {});
      await shipInput.fill(String(shippingFee));
    }

    const islandInput = page.locator('input[name="shipping_fee_island"]').first();
    if ((await islandInput.count()) > 0) {
      await islandInput
        .evaluate((el: HTMLElement) => el.scrollIntoView({ block: 'nearest', behavior: 'instant' as ScrollBehavior }))
        .catch(() => {});
      await islandInput.fill(String(shippingFeeIsland));
    }

    const priceInput = page.locator('input#price[name="price"]').first();
    await priceInput
      .evaluate((el: HTMLElement) => el.scrollIntoView({ block: 'nearest', behavior: 'instant' as ScrollBehavior }))
      .catch(() => {});
    await priceInput.click({ force: true });
    await priceInput.fill('');
    await priceInput.fill(String(salePrice));
    await page.waitForTimeout(300);
    const verifiedPriceVal = (await priceInput.inputValue().catch(() => '')).replace(/[^0-9]/g, '');
    if (verifiedPriceVal !== String(salePrice)) {
      throw new Error(`후르츠패밀리 웹 판매가 불일치 차단: 요청 ${salePrice}원 / 입력창 반영 ${verifiedPriceVal || '빈 값'}원`);
    }

    if (isFruitsWebCancelled) throw new Error('사용자에 의해 업로드가 취소되었습니다.');

    let graphqlProductId: string | null = null;
    let graphqlErrorMessage = '';
    const responseListener = async (res: any) => {
      try {
        if (res.url().includes('graphql') && res.request().method() === 'POST') {
          const json = await res.json().catch(() => null);
          const parsedSlug = parseFruitsGraphqlProductSlug(
            json?.data?.uploadProduct?.id,
            json?.data?.uploadProduct?.slug
          );
          if (parsedSlug) {
            graphqlProductId = parsedSlug;
          }
          const gqlErr = json?.errors?.[0]?.message;
          if (gqlErr && /uploadProduct|등록|가격|카테고리|브랜드|권한|제한/i.test(String(gqlErr))) {
            graphqlErrorMessage = String(gqlErr).trim();
          }
        }
      } catch {}
    };
    page.on('response', responseListener);

    const finalPreviewCount = await countFruitsPreviewItems(page);
    if (finalPreviewCount <= 0 || finalPreviewCount > validFiles.length) {
      throw new Error(`후르츠패밀리 제출 직전 이미지 수량 무결성 오류: 요청 ${validFiles.length}장 / 현재 ${finalPreviewCount}장`);
    }

    lastAlertMessage = '';
    dialogPhase = 'submit';
    const submitBtn = page.locator('button.UploadHeader-upload-button[type="submit"]').first();
    await submitBtn.click({ force: true });

    const waitStart = Date.now();
    let extractedSlug = '';
    while (Date.now() - waitStart < 45000) {
      if (isFruitsWebCancelled) throw new Error('사용자에 의해 업로드가 취소되었습니다.');

      if (graphqlProductId) {
        extractedSlug = graphqlProductId;
        break;
      }

      const curUrl = page.url();
      const prodMatch = curUrl.match(/\/product\/([a-z0-9_-]+)/i);
      if (prodMatch && prodMatch[1] && !/^(edit|new|upload|login|seller)$/i.test(prodMatch[1])) {
        extractedSlug = prodMatch[1];
        break;
      }

      if (lastAlertMessage) {
        throw new Error(`후르츠패밀리 웹 알림: ${lastAlertMessage}`);
      }
      if (graphqlErrorMessage) {
        throw new Error(`후르츠패밀리 서버 등록 거부: ${graphqlErrorMessage}`);
      }

      const formErr = await page
        .evaluate(() => {
          const errs = Array.from(document.querySelectorAll('.error-message'))
            .map((el) => (el.textContent || '').trim())
            .filter(Boolean);
          return errs.length > 0 ? errs.join(', ') : '';
        })
        .catch(() => '');
      if (formErr) {
        throw new Error(`후르츠패밀리 입력값 오류: ${formErr}`);
      }

      await page.waitForTimeout(500);
    }

    page.off('response', responseListener);

    if (!extractedSlug) {
      extractedSlug = await verifyFruitsWebPostInMyShop(page, titleCode, finalTitle);
    }

    if (!extractedSlug) {
      return {
        success: false,
        error: '업로드 후 상세 페이지 이동 및 내 상점 실물 조회에서 상품 등록이 확인되지 않았습니다.',
      };
    }

    const finalPid = `f_${extractedSlug}`;
    await persistMarketSession(context, 'fruits');
    return { success: true, pid: finalPid };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  } finally {
    if (page) {
      page.off('dialog', dialogHandler);
    }
    activeFruitsPage = null;
    if (context && page) {
      await safeCloseMarketPage(context, page, FRUITS_HOME_URL).catch(() => {});
    }
  }
}
