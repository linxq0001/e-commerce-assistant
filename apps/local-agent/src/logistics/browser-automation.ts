import { lstat, mkdir, readlink, rm } from "node:fs/promises";
import { join } from "node:path";
import { launchPersistentContext } from "cloakbrowser";
import type { BrowserContext, Page } from "playwright-core";
import {
  LogisticsLoginRequiredError,
  LogisticsProfileInUseError,
  systemLabel,
  type LogisticsAutomation,
  type LogisticsAutomationProgress,
  type LogisticsSystem,
  type ProcurementLogistics,
  type ShopmellBindItemResult,
  type ShopmellBindMetrics,
  type ShopmellBindProgress,
  type ShopmellOnlineFulfillResult,
  type ShopmellOrderSyncResult,
  type ShopmellWaybillUpdateInput,
  type ShopmellWaybillUpdateResult,
} from "./types.js";
import { createShopmellColorAiMatcher, type ShopmellColorAiMatcher } from "./shopmell-bind-ai.js";
import { fillShopmellProductForm, type ShopmellProductWriter } from "./shopmell-product-creation.js";
import {
  matchShopmellCandidate,
  parseCandidateSku,
  parseOrderItemSpec,
  type ShopmellCandidateSku,
} from "./shopmell-product-matcher.js";

const miaoshouUrl = "https://erp.91miaoshou.com/order/package/index?appPackageTab=waitProcess";
const shopmellUrl = "https://erp.shopmell.com/#/wms/put-in";
const shopmellOrdersUrl = "https://erp.shopmell.com/#/orders/list/orders";
const fingerprintSeeds: Record<LogisticsSystem, string> = {
  miaoshou: "918301",
  shopmell: "839271",
};
const profileLockFiles = ["SingletonLock", "SingletonSocket", "SingletonCookie"] as const;

export interface BrowserContextBoundary {
  open(system: LogisticsSystem, visible: boolean): Promise<BrowserContext>;
}

export interface BrowserContextBoundaryOptions {
  beforeOpen?: () => Promise<void>;
}

export interface BrowserAutomationOptions {
  loginWaitMs?: number;
  headlessCheckMs?: number;
  pollIntervalMs?: number;
  shopmellImportVisible?: boolean;
  shopmellBindVisible?: boolean;
  isShopmellVisible?: () => boolean;
  aiMatcher?: ShopmellColorAiMatcher;
  productWriter?: ShopmellProductWriter;
  runExclusive?: <T>(fn: () => Promise<T>) => Promise<T>;
}

export function resolveShopmellVisible(
  explicit?: boolean,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (explicit !== undefined) return explicit;
  const rawHeadless = (
    env.LOGISTICS_SHOPMELL_HEADLESS ?? env.LOGISTICS_SHOPMELL_IMPORT_HEADLESS
  )?.trim().toLowerCase();
  if (rawHeadless === "true" || rawHeadless === "1") return false;
  if (rawHeadless === "false" || rawHeadless === "0") return true;
  return false;
}

export const resolveShopmellImportVisible = resolveShopmellVisible;

export function createBrowserContextBoundary(
  dataDir: string,
  options: BrowserContextBoundaryOptions = {},
): BrowserContextBoundary {
  return {
    async open(system, visible) {
      const profileDirectory = join(dataDir, "profiles", system);
      await mkdir(profileDirectory, { recursive: true });
      await cleanupStaleProfileLock(profileDirectory, system);
      await options.beforeOpen?.();
      try {
        return await launchPersistentContext({
          userDataDir: profileDirectory,
          headless: !visible,
          args: [`--fingerprint=${fingerprintSeeds[system]}`],
          releaseChannel: "stable",
          humanize: true,
        });
      } catch (error) {
        if (isProfileLockLaunchError(error)) {
          throw new LogisticsProfileInUseError(
            system,
            `${systemLabel(system)} 浏览器 Profile 正被其他进程占用，请关闭已打开的浏览器窗口后重试。`,
          );
        }
        throw error;
      }
    },
  };
}

export async function cleanupStaleProfileLock(
  profileDirectory: string,
  system: LogisticsSystem,
): Promise<void> {
  const lockPath = join(profileDirectory, "SingletonLock");
  let linkTarget: string | undefined;
  try {
    linkTarget = await readlink(lockPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return;
    if (code !== "EINVAL") throw error;
    try {
      await lstat(lockPath);
    } catch {
      return;
    }
  }
  const pidMatch = linkTarget?.match(/-(\d+)$/);
  const pid = pidMatch ? Number(pidMatch[1]) : undefined;
  if (pid && Number.isInteger(pid) && pid > 0 && isProcessAlive(pid)) {
    throw new LogisticsProfileInUseError(
      system,
      `检测到另一个浏览器进程（PID ${pid}）正在占用 ${systemLabel(system)} Profile，请先关闭对应浏览器窗口后重试。`,
    );
  }
  await Promise.all(
    profileLockFiles.map((file) => rm(join(profileDirectory, file), { force: true })),
  );
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function isProfileLockLaunchError(error: unknown): boolean {
  return error instanceof Error &&
    /SingletonLock|ProcessSingleton|user data directory is already in use|already in use/i.test(error.message);
}

export function createBrowserLogisticsAutomation(
  contexts: BrowserContextBoundary,
  options: BrowserAutomationOptions = {},
): LogisticsAutomation {
  const activeSystems = new Set<LogisticsSystem>();
  const loginWaitMs = options.loginWaitMs ?? Number(process.env.LOGISTICS_LOGIN_WAIT_MS ?? 120_000);
  const headlessCheckMs = options.headlessCheckMs ?? 8_000;
  const pollIntervalMs = options.pollIntervalMs ?? 1_000;
  const defaultVisible = resolveShopmellVisible();
  const resolveImportVisible = () => options.shopmellImportVisible ?? options.isShopmellVisible?.() ?? defaultVisible;
  const resolveBindVisible = () =>
    options.shopmellBindVisible ?? options.shopmellImportVisible ?? options.isShopmellVisible?.() ?? defaultVisible;
  const aiMatcher = options.aiMatcher ?? createShopmellColorAiMatcher();
  const runWithContext = <T>(
    system: LogisticsSystem,
    visible: boolean,
    work: (context: BrowserContext) => Promise<T>,
  ) => withContext(contexts, activeSystems, system, visible, work, options.runExclusive);

  return {
    async connect(system, visible) {
      return runWithContext(system, visible, async (context) => {
        const page = await firstPage(context);
        if (visible) await page.bringToFront().catch(() => undefined);
        const targetUrl = system === "miaoshou" ? miaoshouUrl : shopmellUrl;
        await page.goto(targetUrl, { waitUntil: "domcontentloaded" });
        const status = !visible
          ? await checkConnectedHeadless(page, system, headlessCheckMs)
          : await waitForVisibleLogin(context, page, system, loginWaitMs, pollIntervalMs);
        if (status === "connected") {
          await persistSessionCookies(context, system);
        }
        return status;
      });
    },

    collectMiaoshou(onProgress) {
      return runWithContext("miaoshou", false, async (context) => {
        const page = await firstPage(context);
        await page.goto(miaoshouUrl, { waitUntil: "domcontentloaded" });
        if (await loginMissing(page, 'input[value="hasPurchase"]')) {
          throw new LogisticsLoginRequiredError("miaoshou");
        }
        const rows = await collectMiaoshouRows(page, onProgress);
        await persistSessionCookies(context, "miaoshou");
        return rows;
      });
    },

    syncShopmellOrders(syncOptions) {
      const visible = resolveBindVisible();
      return runWithContext("shopmell", visible, async (context) => {
        const page = await firstPage(context);
        if (visible) await page.bringToFront().catch(() => undefined);
        await openReadyShopmellOrdersPage(page);
        const result = await syncShopmellOrdersOnPage(page, syncOptions);
        await persistSessionCookies(context, "shopmell");
        return result;
      });
    },

    importShopmellInboundExcel(filePath, importOptions) {
      const visible = resolveImportVisible();
      return runWithContext("shopmell", visible, async (context) => {
        const page = await firstPage(context);
        if (visible) await page.bringToFront().catch(() => undefined);
        await openReadyShopmellOrdersPage(page);
        const result = await importShopmellInboundExcelOnPage(page, filePath, importOptions);
        await persistSessionCookies(context, "shopmell");
        return result;
      });
    },

    bindShopmellOrderProducts(bindOptions) {
      const visible = resolveBindVisible();
      return runWithContext("shopmell", visible, async (context) => {
        const page = await firstPage(context);
        if (visible) await page.bringToFront().catch(() => undefined);
        await openReadyShopmellOrdersPage(page);
        const results = await bindShopmellOrdersOnPage(page, {
          ...(bindOptions?.orderNos ? { orderNos: bindOptions.orderNos } : {}),
          ...(bindOptions?.onProgress ? { onProgress: bindOptions.onProgress } : {}),
          ...(bindOptions?.onMetrics ? { onMetrics: bindOptions.onMetrics } : {}),
          ...(bindOptions?.historicalColorSlugs ? { historicalColorSlugs: bindOptions.historicalColorSlugs } : {}),
          aiMatcher,
          productWriter: options.productWriter,
        });
        await persistSessionCookies(context, "shopmell");
        return results;
      });
    },

    onlineFulfillShopmellOrders(fulfillOptions) {
      const visible = resolveBindVisible();
      return runWithContext("shopmell", visible, async (context) => {
        const page = await firstPage(context);
        if (visible) await page.bringToFront().catch(() => undefined);
        await openReadyShopmellOrdersPage(page);
        const result = await onlineFulfillOrdersOnPage(page, fulfillOptions);
        await persistSessionCookies(context, "shopmell");
        return result;
      });
    },

    runShopmellOrdersSession(work) {
      const visible = resolveBindVisible() || resolveImportVisible();
      return runWithContext("shopmell", visible, async (context) => {
        const page = await firstPage(context);
        if (visible) await page.bringToFront().catch(() => undefined);
        await openReadyShopmellOrdersPage(page);
        const result = await work({
          syncOrders: (syncOptions) => syncShopmellOrdersOnPage(page, syncOptions),
          bindOrderProducts: (bindOptions) =>
            bindShopmellOrdersOnPage(page, {
              ...(bindOptions?.orderNos ? { orderNos: bindOptions.orderNos } : {}),
              ...(bindOptions?.onProgress ? { onProgress: bindOptions.onProgress } : {}),
              ...(bindOptions?.onMetrics ? { onMetrics: bindOptions.onMetrics } : {}),
              ...(bindOptions?.historicalColorSlugs ? { historicalColorSlugs: bindOptions.historicalColorSlugs } : {}),
              aiMatcher,
              productWriter: options.productWriter,
            }),
          onlineFulfillOrders: (fulfillOptions) => onlineFulfillOrdersOnPage(page, fulfillOptions),
          importInboundExcel: (filePath, importOptions) =>
            importShopmellInboundExcelOnPage(page, filePath, importOptions),
        });
        await persistSessionCookies(context, "shopmell");
        return result;
      });
    },

    syncShopmellWaybills(items) {
      const visible = resolveBindVisible();
      return runWithContext("shopmell", visible, async (context) => {
        const page = await firstPage(context);
        if (visible) await page.bringToFront().catch(() => undefined);
        await page.goto(shopmellUrl, { waitUntil: "domcontentloaded" });
        const shippedTab = findShopmellShippedTab(page);
        try {
          await shippedTab.waitFor({ state: "visible", timeout: 15_000 });
        } catch {
          throw new LogisticsLoginRequiredError("shopmell");
        }
        await shippedTab.click().catch(() => undefined);
        await page.waitForTimeout(800);

        const results: ShopmellWaybillUpdateResult[] = [];
        const syncedCache = new Map<string, { planNo?: string }>();
        for (const item of items) {
          const cached = findCachedWaybillResult(syncedCache, item);
          if (cached) {
            results.push({
              orderNo: item.orderNo,
              ...(cached.planNo ? { planNo: cached.planNo } : {}),
              status: "synced",
              detail: `已回写 ShopMell${cached.planNo ? `（${cached.planNo}）` : ""}：${item.carrier} ${item.tracking}`,
            });
            continue;
          }
          const result = await syncSingleShopmellWaybill(page, item);
          if (result.status === "synced") {
            cacheSyncedWaybillResult(syncedCache, item, result.planNo);
          }
          results.push(result);
        }
        await persistSessionCookies(context, "shopmell");
        return results;
      });
    },
  };
}

export interface ShopmellWaybillCandidate {
  planNo: string;
  text: string;
  index: number;
}

function parseLatestTimestampMs(text: string): number {
  const matches = text.match(/\d{4}[-/]\d{2}[-/]\d{2}[ T]\d{2}:\d{2}(?::\d{2})?/g);
  if (!matches || matches.length === 0) return 0;
  let latest = 0;
  for (const raw of matches) {
    const normalized = raw.replace(/\//g, "-").replace(" ", "T");
    const parsed = Date.parse(normalized);
    if (!Number.isNaN(parsed) && parsed > latest) latest = parsed;
  }
  return latest;
}

export function rankShopmellWaybillCandidates(
  matches: ShopmellWaybillCandidate[],
): ShopmellWaybillCandidate[] {
  const seenPlans = new Set<string>();
  const deduped: ShopmellWaybillCandidate[] = [];
  for (const candidate of matches) {
    const key = candidate.planNo.trim().toUpperCase();
    if (key) {
      if (seenPlans.has(key)) continue;
      seenPlans.add(key);
    }
    deduped.push(candidate);
  }
  return deduped.sort((a, b) => {
    const timeDiff = parseLatestTimestampMs(b.text) - parseLatestTimestampMs(a.text);
    if (timeDiff !== 0) return timeDiff;
    if (a.planNo && b.planNo && a.planNo !== b.planNo) {
      return b.planNo.localeCompare(a.planNo);
    }
    return a.index - b.index;
  });
}

async function listMatchingShopmellWaybillRows(
  page: Page,
  keyword: string,
): Promise<ShopmellWaybillCandidate[]> {
  return page.evaluate((term) => {
    const bodyWrapperRows = [
      ...document.querySelectorAll(".el-table__body-wrapper > table > tbody > tr"),
    ].filter((row) => !row.closest(".el-table__fixed, .el-table__fixed-right"));
    const rawRows = bodyWrapperRows.length > 0
      ? bodyWrapperRows
      : [...document.querySelectorAll("tbody tr")].filter(
          (row) => !row.closest(".el-table__fixed, .el-table__fixed-right"),
        );

    const hasRects = rawRows.some((row) => row.getClientRects().length > 0);
    const visibleRows = hasRects
      ? rawRows.filter((row) => row.getClientRects().length > 0)
      : rawRows;

    const matchedElements: Array<{ row: Element; planNo: string; text: string; index: number }> = [];
    visibleRows.forEach((row, index) => {
      const text = (row.textContent ?? "").replace(/\s+/g, " ").trim();
      if (!text.includes(term)) return;
      if (matchedElements.some((item) => item.row.contains(row))) return;
      const planMatch =
        text.match(/SPF[0-9A-Z]+/i) ?? text.match(/\b(?:SP|IN)[0-9A-Z]{6,}\b/i);
      matchedElements.push({ row, planNo: planMatch?.[0] ?? "", text, index });
    });

    return matchedElements.map(({ planNo, text, index }) => ({ planNo, text, index }));
  }, keyword);
}

async function tagMatchingWaybillRow(
  page: Page,
  target: { keyword: string; index?: number },
): Promise<boolean> {
  return page.evaluate(({ keyword, index }) => {
    document
      .querySelectorAll("[data-logistics-waybill-row], [data-logistics-waybill-fixed-row]")
      .forEach((el) => {
        el.removeAttribute("data-logistics-waybill-row");
        el.removeAttribute("data-logistics-waybill-fixed-row");
      });

    const bodyWrapperRows = [
      ...document.querySelectorAll(".el-table__body-wrapper > table > tbody > tr"),
    ].filter((row) => !row.closest(".el-table__fixed, .el-table__fixed-right"));
    const rawRows = bodyWrapperRows.length > 0
      ? bodyWrapperRows
      : [...document.querySelectorAll("tbody tr")].filter(
          (row) => !row.closest(".el-table__fixed, .el-table__fixed-right"),
        );

    const hasRects = rawRows.some((row) => row.getClientRects().length > 0);
    const visibleRows = hasRects
      ? rawRows.filter((row) => row.getClientRects().length > 0)
      : rawRows;

    let chosen: Element | undefined;
    if (index !== undefined && visibleRows[index]) {
      const candidate = visibleRows[index]!;
      const text = (candidate.textContent ?? "").replace(/\s+/g, " ").trim();
      if (text.includes(keyword)) chosen = candidate;
    }
    if (!chosen) {
      chosen = visibleRows.find((row) => {
        const text = (row.textContent ?? "").replace(/\s+/g, " ").trim();
        return text.includes(keyword);
      });
    }
    if (!chosen) return false;

    chosen.setAttribute("data-logistics-waybill-row", "target");
    const tableRoot = chosen.closest(".el-table");
    if (tableRoot && chosen.parentElement) {
      const rowIndex = Array.from(chosen.parentElement.children).indexOf(chosen);
      if (rowIndex >= 0) {
        const fixedRightRow = tableRoot.querySelector(
          `.el-table__fixed-right tbody tr:nth-child(${rowIndex + 1})`,
        );
        fixedRightRow?.setAttribute("data-logistics-waybill-fixed-row", "target");
      }
    }
    return true;
  }, target);
}

async function editTaggedShopmellWaybillRow(
  page: Page,
  options: { carrier: string; tracking?: string; allowFreeTextCarrier?: boolean },
): Promise<{ ok: true } | { ok: false; detail: string }> {
  const candidateRows = [
    page.locator('[data-logistics-waybill-fixed-row="target"]').first(),
    page.locator('[data-logistics-waybill-row="target"]').first(),
  ];
  let editButton: ReturnType<Page["locator"]> | undefined;
  for (const row of candidateRows) {
    if ((await row.count().catch(() => 0)) === 0) continue;
    const roleEditButton = row.getByRole("button", { name: /编辑运单信息/ }).first();
    if (await roleEditButton.isVisible().catch(() => false)) {
      editButton = roleEditButton;
      break;
    }
    const textEditButton = row.getByText(/编辑运单信息/).first();
    if (await textEditButton.isVisible().catch(() => false)) {
      editButton = textEditButton;
      break;
    }
  }
  if (!editButton) {
    return {
      ok: false,
      detail: "本次未找到 ShopMell「编辑运单信息」入口，将在下次刷新时重试。",
    };
  }

  await editButton.click();
  await page.waitForTimeout(300);
  const dialog = await findVisibleWaybillDialog(page);
  try {
    await dialog.waitFor({ state: "visible", timeout: 8_000 });
  } catch {
    return { ok: false, detail: "未能打开 ShopMell「编辑运单信息」弹窗。" };
  }

  const carrierApplied = await applyShopmellCarrier(page, dialog, options.carrier, {
    allowFreeText: options.allowFreeTextCarrier === true,
  });
  if (!carrierApplied) {
    await closeDialogGracefully(dialog);
    return { ok: false, detail: `ShopMell 弹窗中未匹配到承运商「${options.carrier}」。` };
  }

  if (options.tracking !== undefined) {
    const trackingInput = await findWaybillTrackingInput(dialog);
    if (!trackingInput) {
      await closeDialogGracefully(dialog);
      return { ok: false, detail: "ShopMell 弹窗中未找到运单号输入框。" };
    }
    await pasteInputValue(trackingInput, options.tracking);
  }

  const confirmButton = dialog.getByRole("button", { name: /^(确认|确定|保存|提交)$/ }).first();
  await confirmButton.click();
  const dialogHidden = await dialog.waitFor({ state: "hidden", timeout: 10_000 }).then(() => true).catch(() => false);

  const errorNotice = await readShopmellErrorBanner(page, dialog);
  if (errorNotice) {
    return { ok: false, detail: `ShopMell 保存运单失败：${errorNotice}` };
  }
  if (!dialogHidden && (await dialog.isVisible?.().catch(() => false))) {
    await closeDialogGracefully(dialog);
    return { ok: false, detail: "ShopMell 保存运单后弹窗未关闭，请检查页面表单校验。" };
  }
  await page.waitForTimeout(400);
  return { ok: true };
}

async function syncSingleShopmellWaybill(
  page: Page,
  item: ShopmellWaybillUpdateInput,
): Promise<ShopmellWaybillUpdateResult> {
  const searchTerms = [
    item.planNo?.trim(),
    item.previousTracking?.trim(),
    item.purchaseOrderNo?.trim(),
    item.tracking.trim(),
    item.orderNo.trim(),
  ].filter((value, index, list): value is string => Boolean(value) && list.indexOf(value) === index);

  let matchedTerm = "";
  let rankedCandidates: ShopmellWaybillCandidate[] = [];

  for (const term of searchTerms) {
    if (!/^SPF/i.test(term) && /^GSU/i.test(term)) {
      // #/wms/put-in 仅支持按「库存计划单ID」(SPF...) 或「运单号」查询，跳过 GSU 订单号查询
      continue;
    }
    await searchShopmellPutInList(page, term);
    const matches = await listMatchingShopmellWaybillRows(page, term);
    if (matches.length >= 1) {
      matchedTerm = term;
      rankedCandidates = rankShopmellWaybillCandidates(matches);
      break;
    }
  }

  if (rankedCandidates.length === 0) {
    return {
      orderNo: item.orderNo,
      status: "failed",
      detail: "在 ShopMell「已发货(已发往仓库)」中未找到匹配的 SPF 入库计划。",
    };
  }

  const newest = rankedCandidates[0]!;
  const olderDuplicates = rankedCandidates.slice(1);
  const matchedPlanNo = newest.planNo || item.planNo?.trim() || undefined;
  let voidedCount = 0;
  const voidWarnings: string[] = [];

  for (const duplicate of olderDuplicates) {
    if (duplicate.text.includes("重复作废")) continue;
    let tagged = duplicate.planNo
      ? await tagMatchingWaybillRow(page, { keyword: duplicate.planNo })
      : await tagMatchingWaybillRow(page, { keyword: matchedTerm, index: duplicate.index });
    if (!tagged && duplicate.planNo) {
      await searchShopmellPutInList(page, duplicate.planNo);
      tagged = await tagMatchingWaybillRow(page, { keyword: duplicate.planNo });
    }
    if (!tagged) {
      voidWarnings.push(`${duplicate.planNo || "旧计划"}未定位`);
      continue;
    }
    const voided = await editTaggedShopmellWaybillRow(page, {
      carrier: "重复作废",
      allowFreeTextCarrier: true,
    });
    if (voided.ok) {
      voidedCount += 1;
    } else {
      voidWarnings.push(`${duplicate.planNo || "旧计划"}标记作废失败：${voided.detail}`);
    }
  }

  const duplicateSuffix = [
    ...(voidedCount > 0 ? [`其余 ${voidedCount} 条重复计划已标记为重复作废`] : []),
    ...voidWarnings,
  ].join("；");

  const targetTracking = item.tracking.trim();
  const targetCarrier = item.carrier.trim();
  const normalizedCarrier = normalizeCarrierName(targetCarrier);
  if (
    targetCarrier &&
    targetCarrier !== "xxx" &&
    targetTracking &&
    newest.text.includes(targetTracking) &&
    (newest.text.includes(targetCarrier) || (normalizedCarrier.length >= 2 && newest.text.includes(normalizedCarrier)))
  ) {
    return {
      orderNo: item.orderNo,
      ...(matchedPlanNo ? { planNo: matchedPlanNo } : {}),
      status: "synced",
      detail: `已回写 ShopMell${matchedPlanNo ? `（${matchedPlanNo}）` : ""}：${item.carrier} ${item.tracking}${duplicateSuffix ? `；${duplicateSuffix}` : ""}`,
    };
  }

  let taggedNewest = newest.planNo
    ? await tagMatchingWaybillRow(page, { keyword: newest.planNo })
    : await tagMatchingWaybillRow(page, { keyword: matchedTerm, index: newest.index });
  if (!taggedNewest) {
    await searchShopmellPutInList(page, newest.planNo || matchedTerm);
    taggedNewest = await tagMatchingWaybillRow(page, { keyword: newest.planNo || matchedTerm });
  }
  if (!taggedNewest) {
    return {
      orderNo: item.orderNo,
      ...(matchedPlanNo ? { planNo: matchedPlanNo } : {}),
      status: "failed",
      detail: "未能重新定位最新的 SPF 入库计划行，将在下次刷新时重试。",
    };
  }

  const edited = await editTaggedShopmellWaybillRow(page, {
    carrier: item.carrier,
    tracking: item.tracking,
  });
  if (!edited.ok) {
    return {
      orderNo: item.orderNo,
      ...(matchedPlanNo ? { planNo: matchedPlanNo } : {}),
      status: "failed",
      detail: edited.detail,
    };
  }

  return {
    orderNo: item.orderNo,
    ...(matchedPlanNo ? { planNo: matchedPlanNo } : {}),
    status: "synced",
    detail: `已回写 ShopMell${matchedPlanNo ? `（${matchedPlanNo}）` : ""}：${item.carrier} ${item.tracking}${duplicateSuffix ? `；${duplicateSuffix}` : ""}`,
  };
}

async function searchShopmellPutInList(page: Page, term: string): Promise<void> {
  const targetMode = /^SPF/i.test(term) ? "库存计划单ID" : "运单号";
  const prependSelectInput = page.locator(".input-with-select .el-input-group__prepend .el-select input").first();
  if (await prependSelectInput.isVisible().catch(() => false)) {
    const currentMode = (await prependSelectInput.inputValue().catch(() => "")).trim();
    if (currentMode !== targetMode) {
      await prependSelectInput.click();
      await page.waitForTimeout(200);
      const option = page
        .locator(".el-select-dropdown__item:visible")
        .filter({ hasText: new RegExp(`^${targetMode}$`) })
        .first();
      if (await option.isVisible().catch(() => false)) {
        await option.click();
        await page.waitForTimeout(200);
      }
    }
  }

  const searchInput = page.locator(
    '.input-with-select input[placeholder="多个以空格隔开"], input[placeholder="多个以空格隔开"], input[placeholder*="入库"], input[placeholder*="运单"], input[placeholder*="采购"]',
  ).first();
  if (await searchInput.isVisible().catch(() => false)) {
    await pasteInputValue(searchInput, term);
    const searchButton = page.getByRole("button", { name: /^(搜索|查询)$/ }).first();
    if (await searchButton.isVisible().catch(() => false)) {
      await searchButton.click();
    } else {
      await searchInput.press("Enter").catch(() => undefined);
    }
    if (typeof page.waitForFunction === "function") {
      await page.waitForFunction(
        (keyword) => [...document.querySelectorAll("tbody tr")].some((row) => (row.textContent ?? "").includes(keyword)),
        term,
        { timeout: 5_000 },
      ).catch(() => undefined);
    }
    await page.waitForTimeout(400);
  }
}

async function findVisibleWaybillDialog(page: Page): Promise<ReturnType<Page["locator"]>> {
  const all = page.locator(".el-dialog, [role=dialog]").filter({ hasText: /确认发货|承运商|运单号|运单|物流/ });
  if (typeof all.count === "function") {
    const count = await all.count().catch(() => 0);
    for (let index = count - 1; index >= 0; index -= 1) {
      const candidate = all.nth(index);
      if (await candidate.isVisible().catch(() => false)) {
        return candidate;
      }
    }
  }
  return all.last();
}

async function applyShopmellCarrier(
  page: Page,
  dialog: ReturnType<Page["locator"]>,
  carrier: string,
  options?: { allowFreeText?: boolean },
): Promise<boolean> {
  const selectInput = dialog.locator(".el-select input").first();
  if (await selectInput.isVisible().catch(() => false)) {
    return selectShopmellCarrierFromDropdown(page, selectInput, carrier, options?.allowFreeText);
  }

  const carrierFormItem = dialog.locator(".el-form-item").filter({ hasText: "承运商" }).first();
  const formInput = (await carrierFormItem.count().catch(() => 0)) > 0
    ? carrierFormItem.locator("input").first()
    : dialog.locator('input[placeholder*="承运商"], input[placeholder*="物流"], input.el-input__inner').first();
  if (!(await formInput.isVisible().catch(() => false))) return false;
  await pasteInputValue(formInput, carrier);
  return true;
}

async function findWaybillTrackingInput(
  dialog: ReturnType<Page["locator"]>,
): Promise<ReturnType<Page["locator"]> | undefined> {
  const trackingFormItem = dialog.locator(".el-form-item").filter({ hasText: "运单号" }).first();
  if ((await trackingFormItem.count().catch(() => 0)) > 0) {
    const itemInput = trackingFormItem.locator("input").first();
    if (await itemInput.isVisible().catch(() => false)) return itemInput;
  }

  const placeholderInput = dialog.locator(
    'input[placeholder*="运单"], input[placeholder*="物流单号"], input[placeholder*="单号"]',
  ).last();
  if (await placeholderInput.isVisible().catch(() => false)) return placeholderInput;

  const fallbackSecondInput = dialog.locator("input.el-input__inner").nth(1);
  if (await fallbackSecondInput.isVisible().catch(() => false)) return fallbackSecondInput;
  return undefined;
}

async function selectShopmellCarrierFromDropdown(
  page: Page,
  selectInput: ReturnType<Page["locator"]>,
  carrier: string,
  allowFreeText = false,
): Promise<boolean> {
  await selectInput.click();
  await page.waitForTimeout(300);

  const normalizedTarget = normalizeCarrierName(carrier);
  const options = page.locator(".el-select-dropdown__item:visible");
  const count = await options.count().catch(() => 0);
  if (count === 0) {
    await pasteInputValue(selectInput, carrier).catch(() => undefined);
    return true;
  }

  for (let index = 0; index < count; index += 1) {
    const option = options.nth(index);
    const label = (await option.innerText().catch(() => "")).trim();
    if (
      label === carrier ||
      normalizeCarrierName(label) === normalizedTarget ||
      (normalizedTarget.length >= 2 && normalizeCarrierName(label).includes(normalizedTarget))
    ) {
      await option.click();
      return true;
    }
  }
  if (allowFreeText) {
    const isReadonly = await selectInput
      .evaluate((el) => el instanceof HTMLInputElement && el.readOnly)
      .catch(() => false);
    if (!isReadonly) {
      await pasteInputValue(selectInput, carrier).catch(() => undefined);
      await page.waitForTimeout(200);
      const createdOption = page
        .locator(".el-select-dropdown__item:visible")
        .filter({ hasText: carrier })
        .first();
      if (await createdOption.isVisible().catch(() => false)) {
        await createdOption.click().catch(() => undefined);
      } else {
        await selectInput.press("Enter").catch(() => undefined);
      }
      return true;
    }
  }
  return false;
}

function normalizeCarrierName(name: string): string {
  return name.trim().replace(/(速递|快递|物流|快运|速运)$/g, "");
}

function waybillCacheKeys(item: ShopmellWaybillUpdateInput, resolvedPlanNo?: string): string[] {
  const carrier = item.carrier.trim();
  const tracking = item.tracking.trim();
  if (!carrier || !tracking) return [];
  const suffix = `${carrier}::${tracking}`;
  const keys: string[] = [];
  const planNo = resolvedPlanNo?.trim() || item.planNo?.trim();
  if (planNo) keys.push(`plan:${planNo}::${suffix}`);
  const prev = item.previousTracking?.trim();
  if (prev) keys.push(`prev:${prev}::${suffix}`);
  const po = item.purchaseOrderNo?.trim();
  if (po) keys.push(`po:${po}::${suffix}`);
  return keys;
}

function findCachedWaybillResult(
  cache: Map<string, { planNo?: string }>,
  item: ShopmellWaybillUpdateInput,
): { planNo?: string } | undefined {
  for (const key of waybillCacheKeys(item)) {
    const hit = cache.get(key);
    if (!hit) continue;
    if (item.planNo?.trim() && hit.planNo && item.planNo.trim() !== hit.planNo) {
      continue;
    }
    return hit;
  }
  return undefined;
}

function cacheSyncedWaybillResult(
  cache: Map<string, { planNo?: string }>,
  item: ShopmellWaybillUpdateInput,
  planNo?: string,
): void {
  const entry = planNo ? { planNo } : {};
  for (const key of waybillCacheKeys(item, planNo)) {
    cache.set(key, entry);
  }
}

async function withContext<T>(
  boundary: BrowserContextBoundary,
  activeSystems: Set<LogisticsSystem>,
  system: LogisticsSystem,
  visible: boolean,
  work: (context: BrowserContext) => Promise<T>,
  runExclusive?: <R>(fn: () => Promise<R>) => Promise<R>,
): Promise<T> {
  const execute = async (): Promise<T> => {
    if (activeSystems.has(system)) {
      throw new LogisticsProfileInUseError(
        system,
        `${systemLabel(system)} 浏览器正在执行连接或同步操作，请等待完成后重试。`,
      );
    }
    activeSystems.add(system);
    let context: BrowserContext | undefined;
    try {
      context = await boundary.open(system, visible);
      return await work(context);
    } finally {
      try {
        await context?.close().catch(() => undefined);
      } finally {
        activeSystems.delete(system);
      }
    }
  };
  return runExclusive ? runExclusive(execute) : execute();
}

async function firstPage(context: BrowserContext): Promise<Page> {
  return context.pages().find((page) => !page.isClosed()) ?? context.newPage();
}

async function checkConnectedHeadless(
  page: Page,
  system: LogisticsSystem,
  timeoutMs: number,
): Promise<"connected" | "needs_login"> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isTargetReady(page, system)) return "connected";
    if (await isExplicitLoginPage(page, system)) return "needs_login";
    await sleep(250);
  }
  return (await isTargetReady(page, system)) ? "connected" : "needs_login";
}

async function waitForVisibleLogin(
  context: BrowserContext,
  initialPage: Page,
  system: LogisticsSystem,
  loginWaitMs: number,
  pollIntervalMs: number,
): Promise<"connected" | "needs_login"> {
  const deadline = Date.now() + loginWaitMs;
  const targetUrl = system === "miaoshou" ? miaoshouUrl : shopmellUrl;
  let readyChecks = 0;
  let lastRedirectAttemptAt = 0;

  while (Date.now() < deadline) {
    const openPages = context.pages().filter((candidate) => !candidate.isClosed());
    if (openPages.length === 0) return "needs_login";

    const activePage = openPages.find((candidate) => isSystemAppHost(candidate.url(), system))
      ?? (initialPage.isClosed() ? openPages[openPages.length - 1]! : initialPage);

    try {
      if (await isTargetReady(activePage, system)) {
        readyChecks += 1;
        if (readyChecks >= 2) return "connected";
      } else {
        readyChecks = 0;
        const canNavigateToTarget =
          isSystemAppHost(activePage.url(), system) &&
          !(await isExplicitLoginPage(activePage, system)) &&
          !(await isOnTargetRoute(activePage, system)) &&
          Date.now() - lastRedirectAttemptAt >= 4_000;
        if (canNavigateToTarget) {
          lastRedirectAttemptAt = Date.now();
          await activePage.goto(targetUrl, { waitUntil: "domcontentloaded" }).catch(() => undefined);
          if (await isTargetReady(activePage, system)) {
            readyChecks = 1;
          }
        }
      }
    } catch (error) {
      if (isTargetClosedError(error)) {
        if (context.pages().every((candidate) => candidate.isClosed())) {
          return "needs_login";
        }
      }
      readyChecks = 0;
    }

    await sleep(pollIntervalMs);
  }

  return "needs_login";
}

function isSystemAppHost(urlString: string, system: LogisticsSystem): boolean {
  try {
    const parsed = new URL(urlString);
    return system === "miaoshou"
      ? parsed.hostname === "erp.91miaoshou.com"
      : parsed.hostname === "erp.shopmell.com";
  } catch {
    return false;
  }
}

async function isOnTargetRoute(page: Page, system: LogisticsSystem): Promise<boolean> {
  try {
    const parsed = new URL(page.url());
    if (system === "miaoshou") {
      return parsed.hostname === "erp.91miaoshou.com" && parsed.pathname.includes("/order/package/index");
    }
    return parsed.hostname === "erp.shopmell.com" && parsed.hash.includes("/wms/put-in");
  } catch {
    return false;
  }
}

async function isExplicitLoginPage(page: Page, system: LogisticsSystem): Promise<boolean> {
  const url = page.url();
  if (/\/(login|passport|signin|sso|auth)(?:[/?#]|$)|#\/login(?:[/?]|$)/i.test(url)) {
    return true;
  }
  if (!isSystemAppHost(url, system)) {
    return /91miaoshou\.com|shopmell\.com/i.test(url);
  }
  const passwordInputs = await page.locator('input[type="password"]').count().catch(() => 0);
  if (passwordInputs > 0) {
    const visiblePassword = await page.locator('input[type="password"]').first().isVisible().catch(() => false);
    if (visiblePassword) return true;
  }
  const qrLoginHint = await page.getByText(/扫码登录|账号密码登录|手机验证码登录/).first().isVisible().catch(() => false);
  if (qrLoginHint) return true;
  return false;
}

async function isTargetReady(page: Page, system: LogisticsSystem): Promise<boolean> {
  if (page.isClosed()) return false;
  if (!isSystemAppHost(page.url(), system)) return false;
  if (await isExplicitLoginPage(page, system)) return false;
  if (system === "miaoshou") {
    return (await page.locator('input[value="hasPurchase"]').count().catch(() => 0)) > 0;
  }
  return (await findShopmellShippedTab(page).count().catch(() => 0)) > 0;
}

function findShopmellShippedTab(page: Page) {
  return page.getByText(/^\s*已发货\s*[（(]已发往仓库[）)](?:\s*\(\d+\))?\s*$/).first();
}

function isTargetClosedError(error: unknown): boolean {
  return error instanceof Error &&
    /Target page, context or browser has been closed|Browser has been closed/i.test(error.message);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function persistSessionCookies(
  context: BrowserContext,
  system: LogisticsSystem,
): Promise<void> {
  if (typeof context.cookies !== "function" || typeof context.addCookies !== "function") return;
  const domainSuffix = system === "miaoshou" ? "91miaoshou.com" : "shopmell.com";
  const cookies = await context.cookies().catch(() => []);
  const sessionCookies = cookies.filter(
    (cookie) =>
      (cookie.expires === undefined || cookie.expires <= 0) &&
      cookie.domain.toLowerCase().endsWith(domainSuffix),
  );
  if (sessionCookies.length === 0) return;
  const expires = Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60;
  await context.addCookies(
    sessionCookies.map((cookie) => ({
      name: cookie.name,
      value: cookie.value,
      ...(cookie.domain.startsWith(".")
        ? { domain: cookie.domain, path: cookie.path || "/" }
        : { url: `${cookie.secure ? "https" : "http"}://${cookie.domain}${cookie.path || "/"}` }),
      expires,
      httpOnly: cookie.httpOnly,
      secure: cookie.secure,
      sameSite: cookie.sameSite,
    })),
  ).catch(() => undefined);
}

async function loginMissing(page: Page, selector: string): Promise<boolean> {
  try {
    await page.locator(selector).waitFor({ state: "attached", timeout: 15_000 });
    return false;
  } catch {
    return true;
  }
}

async function collectMiaoshouRows(
  page: Page,
  onProgress?: (progress: LogisticsAutomationProgress) => Promise<void> | void,
): Promise<ProcurementLogistics[]> {
  await selectMiaoshouFilter(page, "hasPurchase");
  await selectMiaoshouFilter(page, "waitApplyTrackingNo");
  const total = await page.locator(".jx-pagination__total").innerText().then((text) => Number(text.match(/\d+/)?.[0] ?? 0));
  await onProgress?.({
    processed: 0,
    total,
    summary: `已筛选妙手「有采购 + 待申请运单号」，共 ${total} 条，正在读取第 1 页…`,
  });
  const rows: ProcurementLogistics[] = [];
  for (let pageNumber = 1; pageNumber <= 100; pageNumber += 1) {
    await waitForMiaoshouPage(page, pageNumber);
    rows.push(...await page.evaluate(() => [...document.querySelectorAll(".package-virtual-table__row-wrapper")].map((card) => {
      const invalidPlaceholders = new Set(["-", "--", "暂无", "未知", "待发货", "无", "null", "undefined"]);
      const purchaseBoxes = [...card.querySelectorAll(".purchase-order-item")];
      const anchorNos = purchaseBoxes
        .flatMap((box) => [...box.querySelectorAll('.purchase-order-sn a[href*="orderId="]')])
        .map((anchor) => anchor.textContent?.trim() ?? "")
        .filter(Boolean);
      const fallbackNos = [...card.querySelectorAll(".purchase-order-sn")]
        .flatMap((node) => (node.textContent ?? "").match(/\b\d{12,}\b/g) ?? [])
        .map((value) => value.trim())
        .filter(Boolean);
      const purchaseNos = [...new Set(anchorNos.length > 0 ? anchorNos : fallbackNos)];
      const logistics = purchaseBoxes.map((box) => {
        const carrierRow = [...box.querySelectorAll(".column-item-info")].find((node) =>
          (node.querySelector(".column-item-label")?.textContent ?? "").includes("物流信息"));
        const rawCarrier = (carrierRow?.querySelector(".column-item-value")?.textContent ?? "").trim();
        const rawTracking = (box.querySelector(".warehouse-logistics")?.textContent ?? "").trim();
        return {
          carrier: !rawCarrier || invalidPlaceholders.has(rawCarrier) ? "" : rawCarrier,
          tracking: !rawTracking || invalidPlaceholders.has(rawTracking) ? "" : rawTracking,
        };
      });
      const selected = logistics.find((item) => item.carrier && item.tracking);
      const quantity = [...card.querySelectorAll(".column-item-quantity > span")]
        .map((node) => Number((node.textContent ?? "").trim()))
        .filter(Number.isFinite)
        .reduce((sum, value) => sum + value, 0);
      return {
        orderNo: card.querySelector(".platform-order-sn")?.textContent?.trim() ?? "",
        purchaseNos,
        quantity: quantity > 0 ? quantity : 1,
        carrier: selected?.carrier || "xxx",
        tracking: selected?.tracking || purchaseNos[0] || "",
      };
    })));
    await onProgress?.({
      processed: rows.length,
      total,
      summary: `正在读取妙手第 ${pageNumber} 页（${rows.length}/${total} 条）…`,
    });
    const next = page.locator('button[aria-label="下一页"]');
    if (
      await next.count() === 0 ||
      await next.isDisabled() ||
      await next.getAttribute("aria-disabled") === "true" ||
      (await next.getAttribute("class") ?? "").includes("is-disabled")
    ) break;
    await next.click();
    if (pageNumber === 100) throw new Error("妙手分页超过 100 页，已停止。");
  }
  if (rows.length !== total) throw new Error(`妙手分页数量不一致：页面 ${total}，采集 ${rows.length}。`);
  return rows;
}

async function selectMiaoshouFilter(page: Page, value: string): Promise<void> {
  const input = page.locator(`input[value="${value}"]`);
  const previousTotal = await page.locator(".jx-pagination__total").innerText().catch(() => "");
  if (!await input.isChecked()) {
    await input.evaluate((element: HTMLInputElement) => element.click());
  }
  await page.waitForFunction(({ filterValue }) => {
    const candidate = document.querySelector<HTMLInputElement>(`input[value="${filterValue}"]`);
    const count = Number((candidate?.closest("label")?.textContent ?? "").match(/\((\d+)\)/)?.[1] ?? "-1");
    const total = Number((document.querySelector(".jx-pagination__total")?.textContent ?? "").match(/\d+/)?.[0] ?? "0");
    return candidate?.checked === true && (count < 0 || total <= count);
  }, { filterValue: value, previousTotal });
  await page.waitForTimeout(800);
}

async function waitForMiaoshouPage(page: Page, expected: number): Promise<void> {
  await page.waitForFunction((pageNumber) => {
    const active = Number(document.querySelector("li.number.is-active, li.number.active")?.textContent?.trim() ?? "1");
    const cards = [...document.querySelectorAll(".package-virtual-table__row-wrapper")];
    return active === pageNumber && cards.every((card) => Boolean(card.querySelector(".platform-order-sn")?.textContent?.trim()));
  }, expected);
  await page.waitForFunction(() => {
    const cards = [...document.querySelectorAll(".package-virtual-table__row-wrapper")];
    if (cards.length === 0) return true;
    return cards.every((card) => {
      if (card.querySelector(".purchase-order-item, .purchase-order-sn")) return true;
      const text = card.textContent ?? "";
      return text.includes("代发采购") || text.includes("调用库存") || text.includes("未采购");
    });
  }, undefined, { timeout: 6_000 }).catch(() => undefined);
}

async function readShopmellErrorBanner(
  page: Page,
  dialog?: ReturnType<Page["locator"]>,
): Promise<string> {
  const messageLocator = page.locator?.(".el-message--error:visible, .el-message--warning:visible");
  if (messageLocator) {
    if (typeof messageLocator.allInnerTexts === "function") {
      const texts = await messageLocator
        .allInnerTexts()
        .then((items) => items.map((item) => item.trim()).filter(Boolean))
        .catch(() => []);
      if (texts.length > 0) return texts.join("；");
    }
    const firstMessage = messageLocator.first?.();
    if (firstMessage && (await firstMessage.isVisible?.().catch(() => false))) {
      const text = (await firstMessage.innerText?.().catch(() => ""))?.trim() ?? "";
      if (text) return text;
    }
  }
  if (dialog) {
    for (const selector of [
      ".el-alert--error, .el-alert.is-error, .el-alert--warning",
      ".el-form-item__error",
    ]) {
      const alertLocator = dialog.locator?.(selector)?.first?.();
      if (alertLocator && (await alertLocator.isVisible?.().catch(() => false))) {
        const text = (await alertLocator.innerText?.().catch(() => ""))?.trim() ?? "";
        if (text) return text;
      }
    }
  }
  return "";
}

async function fillQuickInboundPlanDialog(
  page: Page,
  planDialog: ReturnType<Page["locator"]>,
  options: { storageWarehouse: string; packingWarehouse: string },
): Promise<void> {
  const labelOption = planDialog
    .getByText("是的，在发货前我无法在我的商品单元贴上SKU标签", { exact: false })
    .first();
  if (await labelOption.isVisible().catch(() => false)) {
    await labelOption.click();
  }

  const selfShipOption = planDialog.getByText("自发货", { exact: true }).first();
  if (await selfShipOption.isVisible().catch(() => false)) {
    await selfShipOption.click();
  }

  await selectWarehouseInFormItem(page, planDialog, "选择您要存储商品的仓库", options.storageWarehouse, true);
  await selectWarehouseInFormItem(page, planDialog, "选择打包仓", options.packingWarehouse, false);
}

async function selectWarehouseInFormItem(
  page: Page,
  dialog: ReturnType<Page["locator"]>,
  labelText: string,
  targetOption: string,
  skipIfAlreadyMatched: boolean,
): Promise<void> {
  const formItem = dialog.locator(".el-form-item").filter({ hasText: labelText }).first();
  const selectInput = (await formItem.count().catch(() => 0)) > 0
    ? formItem.locator(".el-select input, input").first()
    : dialog.locator(`input[placeholder*="${labelText}"]`).first();
  if (!(await selectInput.isVisible().catch(() => false))) return;

  if (skipIfAlreadyMatched) {
    const currentValue = (await selectInput.inputValue().catch(() => "")).trim();
    if (currentValue === targetOption) return;
  }

  await selectInput.click();
  await page.waitForTimeout(300);

  const exactDropdownOption = page
    .locator(".el-select-dropdown__item:visible")
    .filter({ hasText: targetOption })
    .first();
  if (await exactDropdownOption.isVisible().catch(() => false)) {
    await exactDropdownOption.click();
    await page.waitForTimeout(200);
  }
}

interface ScrapedOrderItemCard {
  token: string;
  orderNo: string;
  rawSku: string;
  rawSpec: string;
  bound: boolean;
  boundSku0?: string;
}

async function bindShopmellOrdersOnPage(
  page: Page,
  options: {
    orderNos?: string[];
    onProgress?: (progress: ShopmellBindProgress) => Promise<void> | void;
    onMetrics?: (metrics: ShopmellBindMetrics) => void;
    aiMatcher?: ShopmellColorAiMatcher | undefined;
    productWriter?: ShopmellProductWriter | undefined;
    historicalColorSlugs?: ReadonlyMap<string, string> | undefined;
  },
): Promise<ShopmellBindItemResult[]> {
  const results: ShopmellBindItemResult[] = [];

  const uniqueOrders = [...new Set(options.orderNos?.map((no) => no.trim()).filter(Boolean) ?? [])];
  if (uniqueOrders.length > 0) {
    const pending = new Set(uniqueOrders);
    const metrics: ShopmellBindMetrics = { orderSearches: 0, orderSearchMs: 0, productSearchMs: 0, productCreateMs: 0, matchMs: 0, confirmMs: 0 };
    const processSearch = async (targets: string[]) => {
      const started = performance.now();
      metrics.orderSearches += 1;
      const response = await searchShopmellOrderList(page, targets.join(" "))
        .finally(() => { metrics.orderSearchMs += performance.now() - started; });
      if (response !== "loaded") return response;
      const targetSet = new Set(targets);
      for (let pageIndex = 0; pageIndex < targets.length; pageIndex += 1) {
        const cards = await scanOrderCardsOnPage(page, targets.length === 1 ? targets[0] : undefined);
        const ordersOnPage = new Set(cards.map((card) => card.orderNo));
        let tableMutated = false;
        for (const orderNo of ordersOnPage) {
          if (!targetSet.has(orderNo) || !pending.has(orderNo)) continue;
          const processed = uniqueOrders.length - pending.size;
          await options.onProgress?.({
            processed,
            total: uniqueOrders.length,
            summary: `正在核查订单 ${orderNo} 的 ShopMell 商品绑定（${processed + 1}/${uniqueOrders.length}）…`,
          });
          const orderResults = await bindCardsForOrder(
            page,
            orderNo,
            cards.filter((card) => card.orderNo === orderNo),
            options,
            metrics,
            tableMutated,
          );
          if (orderResults.some((item) => item.status === "bound")) {
            tableMutated = true;
          }
          results.push(...orderResults);
          pending.delete(orderNo);
        }
        if (!targets.some((orderNo) => pending.has(orderNo)) || pageIndex + 1 === targets.length) return;
        const next = page.locator('.el-pagination button.btn-next:visible, button[aria-label="下一页"]:visible').first();
        if (!await next.isVisible() || await next.isDisabled()
          || await next.getAttribute("aria-disabled") === "true") return;

        const pageLoadStarted = performance.now();
        const nextPage = await waitForShopmellQuery(page, "/erp/dealer/order/page", targets.join(" "),
          () => next.click({ timeout: 4_000 }));
        metrics.orderSearchMs += performance.now() - pageLoadStarted;
        if (nextPage !== "loaded") return;
      }
    };
    try {
      await options.onProgress?.({ processed: 0, total: uniqueOrders.length, summary: `正在批量搜索 ${uniqueOrders.length} 个 ShopMell 订单…` });
      const batchStatus = await processSearch(uniqueOrders);
      if (batchStatus === "rejected" && uniqueOrders.length > 20) {
        for (let index = 0; index < uniqueOrders.length; index += 20) {
          await processSearch(uniqueOrders.slice(index, index + 20));
        }
      }
      if (batchStatus === undefined && pending.size > 1) {
        const retryTargets = [...pending];
        const retryStatus = await processSearch(retryTargets);
        if (retryStatus === "rejected" && retryTargets.length > 20) {
          for (let index = 0; index < retryTargets.length; index += 20) {
            await processSearch(retryTargets.slice(index, index + 20));
          }
        }
      }
      for (const orderNo of pending) {
        const searchStatus = uniqueOrders.length > 1 ? await processSearch([orderNo]) : batchStatus;
        if (!pending.has(orderNo)) continue;
        results.push({
          orderNo,
          orderSku: "",
          status: "failed",
          detail: searchStatus === "timeout" ? "ShopMell 订单搜索超时，无法核查商品绑定。"
            : searchStatus === "rejected" ? "ShopMell 拒绝了订单搜索，无法核查商品绑定。"
            : "在 ShopMell 订单列表中未找到该订单或其商品卡片。",
        });
      }
      return results;
    } finally {
      options.onMetrics?.(metrics);
    }
  }

  const visitedKeys = new Set<string>();
  for (let pageIndex = 1; pageIndex <= 50; pageIndex += 1) {
    const cards = (await scanOrderCardsOnPage(page)).filter((card) => !card.bound);
    for (const card of cards) {
      const key = `${card.orderNo}::${card.rawSku}::${card.token}`;
      if (visitedKeys.has(key)) continue;
      visitedKeys.add(key);
      await options.onProgress?.({
        processed: results.length,
        summary: `第 ${pageIndex} 页：正在自动绑定 ${card.orderNo || "订单"}（${card.rawSku}）…`,
      });
      results.push(await bindSingleScrapedCard(page, card, options));
    }
    const nextButton = page.locator('button.btn-next, button[aria-label="下一页"]').first();
    const canNext = (await nextButton.count().catch(() => 0)) > 0
      && !(await nextButton.isDisabled().catch(() => true))
      && (await nextButton.getAttribute("aria-disabled").catch(() => null)) !== "true"
      && !((await nextButton.getAttribute("class").catch(() => "")) ?? "").includes("is-disabled");
    if (!canNext) break;
    await nextButton.click();
    await page.waitForTimeout(800);
  }

  return results;
}

async function bindCardsForOrder(
  page: Page,
  orderNo: string,
  cards: ScrapedOrderItemCard[],
  binding: {
    aiMatcher?: ShopmellColorAiMatcher | undefined;
    productWriter?: ShopmellProductWriter | undefined;
    historicalColorSlugs?: ReadonlyMap<string, string> | undefined;
  },
  metrics: ShopmellBindMetrics,
  tableMutated = true,
): Promise<ShopmellBindItemResult[]> {
  const results: ShopmellBindItemResult[] = [];
  for (const card of cards) {
    if (card.bound) {
      results.push({
        orderNo,
        orderSku: card.rawSku,
        ...(card.boundSku0 ? { matchedSku0: card.boundSku0 } : {}),
        status: "already_bound",
        detail: card.boundSku0 ? `已绑定 ${card.boundSku0}` : "订单商品已绑定。",
      });
    }
  }

  // Keep failed items in the count when the table re-renders, since they are still unbound.
  const failedBySpec = new Map<string, number>();
  const unboundCount = cards.filter((card) => !card.bound).length;
  if (unboundCount === 0) return results;
  let currentCards = tableMutated ? await scanOrderCardsOnPage(page, orderNo) : cards;
  for (let index = 0; index < unboundCount; index += 1) {
    const seenBySpec = new Map<string, number>();
    const card = currentCards.find((item) => {
      if (item.bound) return false;
      const key = JSON.stringify([item.rawSku, item.rawSpec]);
      const seen = (seenBySpec.get(key) ?? 0) + 1;
      seenBySpec.set(key, seen);
      return seen > (failedBySpec.get(key) ?? 0);
    });
    if (!card) {
      results.push({ orderNo, orderSku: "", status: "failed", detail: "订单商品列表已变化，无法核验剩余待绑定商品。" });
      break;
    }
    const result = await bindSingleScrapedCard(page, card, binding, metrics);
    const previousCards = currentCards;
    if (result.status === "bound" || index + 1 < unboundCount) {
      currentCards = await scanOrderCardsOnPage(page, orderNo);
    }
    if (result.status === "bound") {
      const sameBinding = (item: ScrapedOrderItemCard) => item.bound
        && item.rawSku === card.rawSku && item.rawSpec === card.rawSpec
        && item.boundSku0 === result.matchedSku0;
      if (currentCards.filter(sameBinding).length <= previousCards.filter(sameBinding).length) {
        result.status = "failed";
        result.detail = `ShopMell 未在订单卡片上确认绑定 ${result.matchedSku0}。`;
      }
    }
    results.push(result);
    if (result.status !== "bound") {
      const key = JSON.stringify([card.rawSku, card.rawSpec]);
      failedBySpec.set(key, (failedBySpec.get(key) ?? 0) + 1);
    }
  }
  return results;
}

type ShopmellSearchStatus = "loaded" | "rejected" | "timeout";

async function waitForShopmellQuery(
  page: Page,
  pathname: string,
  query: string,
  submit: () => Promise<void>,
  { requireSuccessCode = false, timeoutMs = 8_000 } = {},
): Promise<ShopmellSearchStatus> {
  const terms = query.split(/\s+/);
  const response = page.waitForResponse((candidate) => {
    const request = candidate.request();
    const url = new URL(request.url());
    if (request.method() !== "POST" || url.hostname !== "api.shopmell.com" || url.pathname !== pathname) return false;
    const parts = new Set((request.postData() ?? "").split(/[^0-9A-Za-z]+/));
    return terms.every((term) => parts.has(term));
  }, { timeout: timeoutMs }).catch(() => undefined);
  await submit();
  const completed = await response;
  if (!completed || await completed.finished()) return "timeout";
  const body = await completed.json().catch(() => undefined) as { code?: number | string } | undefined;
  if (!completed.ok() || ((requireSuccessCode || body?.code !== undefined) && String(body?.code) !== "200")) return "rejected";
  const loaded = await page.locator(".el-loading-mask:visible").first()
    .waitFor({ state: "hidden", timeout: 5_000 }).then(() => true, () => false);
  return loaded ? "loaded" : "timeout";
}

async function searchShopmellOrderList(page: Page, orderNo: string): Promise<ShopmellSearchStatus> {
  const modeInput = page.locator(".el-select.labelSelect input").first();
  if (await modeInput.isVisible().catch(() => false)) {
    const modeValue = (await modeInput.inputValue().catch(() => "")).trim();
    if (modeValue !== "订单号") {
      await modeInput.click();
      const orderNoOption = page
        .locator(".el-select-dropdown__item:visible")
        .filter({ hasText: /^订单号$/ })
        .first();
      if (typeof orderNoOption.waitFor === "function") {
        await orderNoOption.waitFor({ state: "visible", timeout: 1_500 }).catch(() => undefined);
      } else {
        await page.waitForTimeout(200);
      }
      if (await orderNoOption.isVisible().catch(() => false)) {
        await orderNoOption.click();
      }
    }
  }

  const searchInput = page.locator(
    'input[placeholder="搜索"], input[placeholder*="订单号"], input[placeholder*="订单"], input[placeholder*="搜索"], input[placeholder*="Order"]',
  ).first();
  if (!await searchInput.isVisible()) return "timeout";
  await pasteInputValue(searchInput, orderNo);
  const icon = page.locator(".el-icon-search.btn-search, .btn-search").first();
  const button = page.getByRole("button", { name: /^(搜索|查询)$/ }).first();
  return waitForShopmellQuery(page, "/erp/dealer/order/page", orderNo, async () => {
    if (await icon.isVisible()) await icon.click({ timeout: 4_000 });
    else if (await button.isVisible()) await button.click({ timeout: 4_000 });
    else await searchInput.press("Enter", { timeout: 4_000 });
  });
}

async function pasteInputValue(
  input: ReturnType<Page["locator"]>,
  value: string,
): Promise<void> {
  if (typeof input.evaluate === "function") {
    await input.evaluate((el, nextValue) => {
      const element = el as HTMLInputElement | HTMLTextAreaElement;
      element.focus();
      const proto =
        element instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
      if (descriptor?.set) {
        descriptor.set.call(element, nextValue);
      } else {
        element.value = nextValue;
      }
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    }, value);
    return;
  }
  await input.fill("");
  await input.fill(value);
}

async function scanOrderCardsOnPage(
  page: Page,
  targetOrderNo?: string,
): Promise<ScrapedOrderItemCard[]> {
  if (typeof page.evaluate !== "function") return [];
  return page.evaluate((filterOrderNo) => {
    const chunkNodes = [...document.querySelectorAll(".ccb_chunk")];
    const candidateContainers: Element[] = chunkNodes.length > 0 ? chunkNodes : [];

    if (candidateContainers.length === 0) {
      const allElements = [...document.querySelectorAll("div, td, li, section, article")];
      for (const el of allElements) {
        const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
        if (!/SKU\s*[:：]/i.test(text)) continue;
        if (!/商品\s*[:：]/i.test(text)) continue;
        // 仅保留不包含更小同级卡片的最内层商品容器
        const hasInnerCard = [...el.querySelectorAll("div, td, li, section, article")].some((child) => {
          const childText = (child.textContent ?? "").replace(/\s+/g, " ").trim();
          return /SKU\s*[:：]/i.test(childText) && /商品\s*[:：]/i.test(childText);
        });
        if (!hasInnerCard) candidateContainers.push(el);
      }
    }

    const cards: ScrapedOrderItemCard[] = [];
    candidateContainers.forEach((container, index) => {
      const text = (container.textContent ?? "").replace(/\s+/g, " ").trim();
      const rowEl = container.closest("tr");
      const headerEl = rowEl?.previousElementSibling;
      // Rendered text keeps adjacent labels separate from the order number.
      const headerText = headerEl instanceof HTMLElement ? headerEl.innerText : "";
      const rowText = rowEl?.innerText ?? "";

      let scopedText = `${headerText} ${rowText} ${text}`;
      if (!headerText && !rowText) {
        let current: Element | null = container;
        for (let depth = 0; depth < 6 && current; depth += 1) {
          if (current.tagName === "TBODY" || current.tagName === "TABLE") break;
          scopedText += " " + (current.textContent ?? "");
          current = current.parentElement;
        }
      }
      const orderPattern = /\bGSU[0-9A-Z]{6,}\b/i;
      const matchedHeaderOrder = (orderPattern.exec(headerText) ?? orderPattern.exec(rowText)
        ?? orderPattern.exec(scopedText))?.[0] ?? "";
      if (filterOrderNo && matchedHeaderOrder !== filterOrderNo) return;

      const skuMatch = /SKU\s*[:：]\s*([^\n]+?)(?=\s*(?:规格|商品|数量|$))/i.exec(text);
      const specMatch = /规格\s*[:：]\s*([^\n]+?)(?=\s*(?:商品|数量|$))/i.exec(text);
      const hasUnbind = text.includes("解绑商品");
      const boundMatch = hasUnbind
        ? /商品\s*[:：]\s*(?!解绑商品)(.+?)(?=\s*(?:解绑商品|数量|规格|$))/.exec(text)
        : null;
      const boundSku0 = boundMatch?.[1]?.trim();

      let token = `card-${index}`;
      const bindAction = [...container.querySelectorAll("button, a, span, [role=button]")].find((node) => {
        const label = (node.textContent ?? "").replace(/\s+/g, " ").trim();
        return label === "绑定";
      });
      if (!hasUnbind && bindAction) {
        token = `bind-${Date.now()}-${index}`;
        bindAction.setAttribute("data-logistics-bind-trigger", token);
        container.setAttribute("data-logistics-bind-card", token);
      }

      cards.push({
        token,
        orderNo: matchedHeaderOrder,
        rawSku: (skuMatch?.[1] ?? "").replace(/\s+/g, " ").trim(),
        rawSpec: (specMatch?.[1] ?? "").replace(/\s+/g, " ").trim(),
        bound: hasUnbind,
        ...(boundSku0 ? { boundSku0 } : {}),
      });
    });

    return cards;
  }, targetOrderNo ?? null);
}

async function bindSingleScrapedCard(
  page: Page,
  card: ScrapedOrderItemCard,
  {
    aiMatcher,
    productWriter,
    historicalColorSlugs,
  }: {
    aiMatcher?: ShopmellColorAiMatcher | undefined;
    productWriter?: ShopmellProductWriter | undefined;
    historicalColorSlugs?: ReadonlyMap<string, string> | undefined;
  },
  metrics?: ShopmellBindMetrics,
): Promise<ShopmellBindItemResult> {
  const parsed = parseOrderItemSpec(card.rawSku, card.rawSpec);
  if (!parsed) {
    return {
      orderNo: card.orderNo,
      orderSku: card.rawSku || card.rawSpec,
      status: "failed",
      detail: `无法从订单 SKU「${card.rawSku || card.rawSpec}」解析货号、颜色和码数。`,
    };
  }

  const trigger = page.locator(`[data-logistics-bind-trigger="${card.token}"]`).first();
  if (!(await trigger.isVisible().catch(() => false))) {
    return {
      orderNo: card.orderNo,
      orderSku: parsed.rawSku,
      spu: parsed.spu,
      status: "failed",
      detail: "未在订单卡片上找到可点击的「绑定」按钮。",
    };
  }

  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "绑定商品", exact: true });
  try {
    await dialog.waitFor({ state: "visible", timeout: 8_000 });
  } catch {
    return {
      orderNo: card.orderNo,
      orderSku: parsed.rawSku,
      spu: parsed.spu,
      status: "failed",
      detail: "未能打开「绑定商品」弹窗。",
    };
  }

  try {
    const searchStarted = performance.now();
    const search = async () => {
      const spuAbsent = await ensureBindDialogSpuSearch(page, dialog, parsed.spu);
      return { candidates: spuAbsent ? [] : await collectBindDialogCandidates(page, dialog), spuAbsent };
    };
    let { candidates, spuAbsent } = await search().finally(() => {
      if (metrics) metrics.productSearchMs += performance.now() - searchStarted;
    });
    const foundExact = (items: ShopmellCandidateSku[]) => items.some((item) =>
      parseCandidateSku(item)?.spu.toLowerCase() === parsed.spu.toLowerCase());
    let createdProduct = false;
    if (productWriter && foundExact(candidates)) await productWriter.confirm(parsed.spu);
    if (productWriter && spuAbsent) {
      const createStarted = performance.now();
      try {
        const data = await productWriter.prepare(parsed);
        await productWriter.reserve(parsed.spu);
        let submitted = false;
        const editor = await page.context().newPage().catch(async (error: unknown) => {
          await productWriter.confirm(parsed.spu);
          throw error;
        });
        try {
          await fillShopmellProductForm(editor, data);
          ({ candidates, spuAbsent } = await search());
          if (spuAbsent) {
            const save = editor.getByRole("button", { name: "保存", exact: true });
            await save.waitFor({ state: "visible", timeout: 5_000 });
            submitted = true;
            await save.click({ timeout: 5_000 }).catch(() => undefined);
            await editor.waitForURL(/#\/product\/list(?:\?|$)/, { timeout: 12_000 }).catch(() => undefined);
            ({ candidates, spuAbsent } = await search().catch(() => ({ candidates: [], spuAbsent: false })));
            if (!foundExact(candidates)) throw new Error(`SPU ${parsed.spu} 创建结果待确认，已阻止重复提交。`);
            await productWriter.confirm(parsed.spu);
            createdProduct = true;
          }
        } finally {
          await editor.close().catch(() => undefined);
          if (!submitted) await productWriter.confirm(parsed.spu);
        }
      } finally {
        if (metrics) metrics.productCreateMs = (metrics.productCreateMs ?? 0) + (performance.now() - createStarted);
      }
    }
    if (candidates.length === 0) {
      await closeDialogGracefully(dialog);
      return {
        orderNo: card.orderNo,
        orderSku: parsed.rawSku,
        spu: parsed.spu,
        status: "failed",
        detail: spuAbsent ? `ShopMell 中不存在 SPU ${parsed.spu}。`
          : `弹窗搜索 SPU ${parsed.spu} 未返回任何候选子 SKU。`,
      };
    }

    const matchStarted = performance.now();
    const matchCandidates = createdProduct ? candidates.filter((candidate) => {
      const sku = parseCandidateSku(candidate);
      return sku?.spu.toLowerCase() === parsed.spu.toLowerCase();
    }) : candidates;
    const match = await matchShopmellCandidate(
      parsed,
      matchCandidates,
      aiMatcher,
      historicalColorSlugs ? { historicalColorSlugs } : undefined,
    ).finally(() => {
      if (metrics) metrics.matchMs += performance.now() - matchStarted;
    });
    if (match.status === "unmatched") {
      await closeDialogGracefully(dialog);
      return {
        orderNo: card.orderNo,
        orderSku: parsed.rawSku,
        spu: parsed.spu,
        status: match.reasonCode === "ambiguous" ? "skipped" : "failed",
        detail: createdProduct ? `已创建 ShopMell 商品 ${parsed.spu}。${match.detail}` : match.detail,
      };
    }

    const confirmStarted = performance.now();
    try {
      const candidateTarget = dialog
        .locator(`[data-logistics-bind-candidate="${match.candidate.sku0}"]`)
        .first();
      if (typeof candidateTarget.evaluate === "function") {
        await candidateTarget.evaluate((el) => {
          el.scrollIntoView({ block: "center", inline: "nearest" });
        }).catch(() => undefined);
      }
      await candidateTarget.click();

      const confirmButton = dialog
        .getByRole("button", { name: /^(确认|确定|保存|提交|绑定)$/ })
        .first();
      await confirmButton.waitFor({ state: "visible", timeout: 4_000 });
      if (typeof confirmButton.isEnabled === "function") {
        let enabled = await waitForButtonEnabled(page, confirmButton, 400);
        if (!enabled) {
          if (typeof candidateTarget.evaluate === "function") {
            await candidateTarget.evaluate((el) => {
              el.scrollIntoView({ block: "center", inline: "nearest" });
              const inner = el.querySelector<HTMLElement>(".el-radio__inner, input[type=\"radio\"]") ?? (el as HTMLElement);
              inner.click();
            }).catch(() => undefined);
          } else {
            await candidateTarget.click({ force: true }).catch(() => undefined);
          }
          enabled = await waitForButtonEnabled(page, confirmButton, 2_000);
        }
        if (!enabled) {
          throw new Error(`已点击候选商品 ${match.candidate.sku0}，但「确认」按钮仍处于禁用状态，请检查弹窗滚动或单选状态。`);
        }
      }
      // CloakBrowser can send a coordinate click to the page after the SKU list scrolls.
      await confirmButton.evaluate(confirmShopmellBinding, match.candidate.sku0);
      const outcome = await Promise.race([
        dialog.waitFor({ state: "hidden", timeout: 10_000 }).then(() => "closed", () => "timeout"),
        page.locator(".el-message--error:visible, .el-message--warning:visible").first()
          .innerText({ timeout: 10_000 }).catch(() => "timeout"),
      ]);
      if (outcome === "timeout") {
        throw new Error(`绑定 ${match.candidate.sku0} 后弹窗未关闭，请核对订单绑定状态。`);
      }
      if (outcome !== "closed") throw new Error(`ShopMell 绑定报错：${outcome}`);
      await page.locator(".el-loading-mask:visible").first().waitFor({ state: "hidden", timeout: 5_000 });

      const errorBanner = await readShopmellErrorBanner(page, dialog);
      if (errorBanner) {
        await closeDialogGracefully(dialog);
        return {
          orderNo: card.orderNo,
          orderSku: parsed.rawSku,
          spu: parsed.spu,
          status: "failed",
          detail: `ShopMell 绑定报错：${errorBanner}`,
        };
      }

      const cardText = metrics ? "" : await page
        .locator(`[data-logistics-bind-card="${card.token}"]`)
        .first()
        .innerText({ timeout: 2_000 })
        .catch(() => "");
      if ((!metrics && createdProduct && (!cardText.includes("解绑商品") || !cardText.includes(match.candidate.sku0))) ||
        (cardText && !cardText.includes("解绑商品") && !cardText.includes(match.candidate.sku0))) {
        return {
          orderNo: card.orderNo,
          orderSku: parsed.rawSku,
          spu: parsed.spu,
          status: "failed",
          detail: `已点击绑定 ${match.candidate.sku0}，但订单卡片未变为「解绑商品」。`,
        };
      }

      return {
        orderNo: card.orderNo,
        orderSku: parsed.rawSku,
        spu: parsed.spu,
        matchedSku0: match.candidate.sku0,
        matchedSpsku: match.candidate.spsku,
        status: "bound",
        detail: createdProduct ? `已创建 ShopMell 商品 ${parsed.spu}。${match.detail}` : match.detail,
      };
    } finally {
      if (metrics) metrics.confirmMs += performance.now() - confirmStarted;
    }
  } catch (error) {
    await closeDialogGracefully(dialog);
    return {
      orderNo: card.orderNo,
      orderSku: parsed.rawSku,
      spu: parsed.spu,
      status: "failed",
      detail: error instanceof Error ? error.message : "ShopMell 绑定过程发生未知错误。",
    };
  }
}

async function ensureBindDialogSpuSearch(
  page: Page,
  dialog: ReturnType<Page["locator"]>,
  spu: string,
): Promise<boolean> {
  const selectInput = dialog.locator(".input-with-select .el-select input").first();
  let exactSpuSearch = false;
  if (await selectInput.isVisible().catch(() => false)) {
    const modeValue = (await selectInput.inputValue().catch(() => "")).trim();
    if (modeValue !== "SPU") {
      await selectInput.click();
      const spuOption = page.locator(".el-select-dropdown__item:visible").filter({ hasText: /^SPU$/ }).first();
      if (typeof spuOption.waitFor === "function") {
        await spuOption.waitFor({ state: "visible", timeout: 1_500 }).catch(() => undefined);
      } else {
        await page.waitForTimeout(200);
      }
      if (await spuOption.isVisible().catch(() => false)) {
        await spuOption.click();
      }
    }
    exactSpuSearch = (await selectInput.inputValue().catch(() => "")).trim() === "SPU";
  }

  const searchInput = dialog.locator('.input-with-select input[type="text"]:not([readonly]):visible').first();
  await pasteInputValue(searchInput, spu);
  const searchButton = dialog.getByRole("button", { name: "搜索" }).first();
  const status = await waitForShopmellQuery(page, "/erp/dealer/product/page", spu, async () => {
    try {
      await searchButton.click({ timeout: 4_000 });
    } catch (error) {
      // CloakBrowser raises this before sending the click while the dialog is moving.
      if (!(error instanceof Error) || error.name !== "ElementNotStableError") throw error;
      await searchButton.click({ timeout: 4_000 });
    }
  }, { requireSuccessCode: true, timeoutMs: 12_000 });
  if (status !== "loaded") {
    const reason = status === "timeout" ? "超时" : "被 ShopMell 拒绝";
    throw new Error(`搜索 SPU ${spu} ${reason}，无法确认候选子 SKU。`);
  }

  if (exactSpuSearch) {
    const productsTable = dialog.locator(".el-table:visible").first();
    const emptyProducts = productsTable.locator(":scope > .el-table__body-wrapper > .el-table__empty-block:visible");
    if (await emptyProducts.isVisible().catch(() => false)) return true;
  }

  const expandIcon = dialog.locator(".el-table__expand-icon:not(.el-table__expand-icon--expanded)").first();
  if (await expandIcon.isVisible().catch(() => false)) {
    await expandIcon.click();
    await dialog.locator(".el-table__expanded-cell .productItem, .el-table__expanded-cell .el-table__empty-block")
      .first().waitFor({ state: "visible", timeout: 4_000 });
  }
  return false;
}

async function collectBindDialogCandidates(
  page: Page,
  dialog: ReturnType<Page["locator"]>,
): Promise<ShopmellCandidateSku[]> {
  if (typeof page.evaluate !== "function") return [];
  const dialogId = `bind-dialog-${Date.now()}`;
  if (typeof dialog.evaluate === "function") {
    await dialog.evaluate((el, id) => {
      el.setAttribute("data-logistics-active-bind-dialog", id);
    }, dialogId).catch(() => undefined);
  }

  return page.evaluate((id) => {
    const root = document.querySelector(`[data-logistics-active-bind-dialog="${id}"]`) ?? document;
    const candidates: ShopmellCandidateSku[] = [];
    const seenSku0 = new Set<string>();

    const nodes = [...root.querySelectorAll(".productItem")];
    const targetNodes = nodes.length > 0 ? nodes : [...root.querySelectorAll("div, li, label")];
    for (const node of targetNodes) {
      const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
      if (!/SKU0\s*[:：]/i.test(text) || !/SPSKU\s*[:：]/i.test(text)) continue;
      if (nodes.length === 0) {
        const hasInnerCard = [...node.querySelectorAll("div, li")].some((child) => {
          const childText = (child.textContent ?? "").replace(/\s+/g, " ").trim();
          return /SKU0\s*[:：]/i.test(childText) && /SPSKU\s*[:：]/i.test(childText);
        });
        if (hasInnerCard) continue;
      }

      const spskuMatch = /SPSKU\s*[:：]\s*([A-Za-z0-9_-]+)/i.exec(text);
      const sku0Match = /SKU0\s*[:：]\s*([^\s]+)/i.exec(text);
      const specMatch = /规格\s*[:：]\s*(.+?)(?=\s*(?:SPSKU|SKU0|\d+-\d+\s*$|$))/i.exec(text);
      const spsku = (spskuMatch?.[1] ?? "").replace(/\s+/g, " ").trim();
      const sku0 = (sku0Match?.[1] ?? "").replace(/\s+/g, " ").trim();
      if (!sku0 || seenSku0.has(sku0)) continue;
      seenSku0.add(sku0);

      const radioTarget =
        node.querySelector('.el-radio.designRadio, .el-radio, [role="radio"], input[type="radio"]') ?? node;
      radioTarget.setAttribute("data-logistics-bind-candidate", sku0);

      candidates.push({
        spsku,
        sku0,
        specText: (specMatch?.[0] ?? specMatch?.[1] ?? "").replace(/\s+/g, " ").trim(),
      });
    }
    return candidates;
  }, dialogId);
}

export function confirmShopmellBinding(button: HTMLButtonElement, sku0: string): void {
  const selected = button.closest('[role="dialog"]')?.querySelector(
    '[data-logistics-bind-candidate]:is(.is-checked, [aria-checked="true"], :checked, :has(input:checked))',
  );
  if (selected?.getAttribute("data-logistics-bind-candidate") !== sku0) {
    throw new Error(`未选中目标商品 ${sku0}，已停止绑定。`);
  }
  button.click();
}

async function closeDialogGracefully(dialog: ReturnType<Page["locator"]>): Promise<void> {
  const closeButton = dialog.locator(".el-dialog__headerbtn").first();
  if (await closeButton.isVisible().catch(() => false)) {
    await closeButton.click().catch(() => undefined);
    return;
  }
  const cancelButton = dialog.getByRole("button", { name: /^(取消|关闭)$/ }).first();
  if (await cancelButton.isVisible().catch(() => false)) {
    await cancelButton.click().catch(() => undefined);
  }
}

async function openReadyShopmellOrdersPage(page: Page): Promise<void> {
  await page.goto(shopmellOrdersUrl, { waitUntil: "domcontentloaded" });
  const quickInbound = page.getByText("快捷入库", { exact: true }).first();
  try {
    await quickInbound.waitFor({ state: "visible", timeout: 15_000 });
  } catch {
    throw new LogisticsLoginRequiredError("shopmell");
  }
}

async function syncShopmellOrdersOnPage(
  page: Page,
  options?: { dateRangeLabel?: string },
): Promise<ShopmellOrderSyncResult> {
  const explicitDateRange = options?.dateRangeLabel?.trim()
    || process.env.LOGISTICS_SHOPMELL_SYNC_ORDERS_RANGE?.trim()
    || "";

  const syncButton = page.getByRole("button", { name: "同步订单", exact: true }).first();
  await syncButton.waitFor({ state: "visible", timeout: 10_000 });
  await syncButton.click();

  const dialog = page.locator(".el-dialog, [role=dialog]").filter({ hasText: "选择目标店铺" }).first();
  await dialog.waitFor({ state: "visible", timeout: 10_000 });
  await page.waitForTimeout(400);

  const typeTile = dialog.locator(".types > div").first();
  const sheinTypeTrigger = dialog.locator(".types svg.svgIcon, svg.svgIcon").first();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const cls = typeof typeTile.getAttribute === "function"
      ? (await typeTile.getAttribute("class").catch(() => "")) ?? ""
      : "";
    if (cls.includes("active")) break;
    if (await sheinTypeTrigger.isVisible().catch(() => false)) {
      await sheinTypeTrigger.click({ force: true });
    } else if (await typeTile.isVisible().catch(() => false)) {
      await typeTile.click({ force: true });
    }
    await page.waitForTimeout(400);
    const clsAfter = typeof typeTile.getAttribute === "function"
      ? (await typeTile.getAttribute("class").catch(() => "")) ?? ""
      : "";
    if (!clsAfter || clsAfter.includes("active")) break;
  }

  const storeItem = dialog.locator(".storeList .name").first();
  await storeItem.waitFor({ state: "visible", timeout: 10_000 }).catch(() => undefined);

  const selectAllButton = dialog.getByRole("button", { name: /全选/ }).first();
  await selectAllButton.waitFor({ state: "visible", timeout: 8_000 }).catch(() => undefined);

  if (await selectAllButton.isVisible().catch(() => false)) {
    await selectAllButton.click();
    await page.waitForTimeout(300);
  }

  let selectedStoreCount = await readSelectedStoreCount(dialog);
  if (selectedStoreCount === 0) {
    const storeNames = dialog.locator(".storeList .name");
    const storeTotal = await storeNames.count().catch(() => 0);
    for (let index = 0; index < storeTotal; index += 1) {
      await storeNames.nth(index).click().catch(() => undefined);
    }
    await page.waitForTimeout(200);
    selectedStoreCount = await readSelectedStoreCount(dialog);
  }

  if (!selectedStoreCount) {
    await closeDialogGracefully(dialog);
    throw new Error("ShopMell 同步店铺订单未选中任何店铺，请检查 SHEIN 店铺列表。");
  }

  // 默认保持页面原有同步订单日期（如「最近30天」）；仅当显式传入/配置时才切换下拉选项
  const dateSelectInput = dialog.locator(".el-select input").last();
  let effectiveDateRange = explicitDateRange || "默认日期";
  if (await dateSelectInput.isVisible().catch(() => false)) {
    const currentDate = (await dateSelectInput.inputValue().catch(() => "")).trim();
    if (currentDate) {
      effectiveDateRange = currentDate;
    }
    if (explicitDateRange && currentDate !== explicitDateRange) {
      await dateSelectInput.click();
      await page.waitForTimeout(300);
      const exactOption = page
        .locator(".el-select-dropdown__item:visible")
        .filter({ hasText: new RegExp(`^\\s*${escapeRegExp(explicitDateRange)}\\s*$`) })
        .first();
      if (await exactOption.isVisible().catch(() => false)) {
        await exactOption.click();
        await page.waitForTimeout(200);
        effectiveDateRange = explicitDateRange;
      } else {
        const fallbackOption = page
          .locator(".el-select-dropdown__item:visible")
          .filter({ hasText: explicitDateRange })
          .first();
        if (await fallbackOption.isVisible().catch(() => false)) {
          await fallbackOption.click();
          await page.waitForTimeout(200);
          effectiveDateRange = explicitDateRange;
        }
      }
    }
  }

  const confirmButton = dialog.getByRole("button", { name: /^(确认|确定|提交|同步)$/ }).first();
  await confirmButton.click();
  const dialogHidden = await dialog.waitFor({ state: "hidden", timeout: 30_000 }).then(() => true).catch(() => false);
  await page.waitForTimeout(800);
  const loadingMask = page.locator(".el-loading-mask").first();
  if (await loadingMask.isVisible?.().catch(() => false)) {
    await loadingMask.waitFor?.({ state: "hidden", timeout: 15_000 }).catch(() => undefined);
  }

  const errorNotice = await readShopmellErrorBanner(page, dialog);
  if (errorNotice) {
    if (!dialogHidden) await closeDialogGracefully(dialog);
    throw new Error(`ShopMell 同步店铺订单失败：${errorNotice}`);
  }
  if (!dialogHidden && (await dialog.isVisible?.().catch(() => false))) {
    await closeDialogGracefully(dialog);
    throw new Error("ShopMell 同步店铺订单弹窗提交后未关闭，请检查页面状态。");
  }

  const successNotice = await readOptionalLocatorText(page.locator(".el-message--success").first());
  const countLabel = selectedStoreCount !== undefined ? `${selectedStoreCount} 个店铺` : "全部店铺";
  return {
    detail: successNotice || `已触发 ShopMell 同步${countLabel}（${effectiveDateRange}）订单。`,
    ...(selectedStoreCount !== undefined ? { selectedStoreCount } : {}),
    dateRangeLabel: effectiveDateRange,
  };
}

async function readSelectedStoreCount(dialog: ReturnType<Page["locator"]>): Promise<number | undefined> {
  const countText = (await readOptionalLocatorText(dialog.locator(".selected-count").first()))
    || (await readOptionalLocatorText(dialog, 1_000));
  const matched = countText.match(/已选择\s*(\d+)\s*个店铺/);
  return matched ? Number(matched[1]) : undefined;
}

async function readOptionalLocatorText(
  locator: ReturnType<Page["locator"]>,
  timeoutMs = 1_000,
): Promise<string> {
  if (typeof locator.isVisible === "function") {
    const visible = await locator.isVisible().catch(() => false);
    if (!visible) return "";
  }
  return (await locator.innerText({ timeout: timeoutMs }).catch(() => "")).trim();
}

async function readShopmellFulfillmentOrders(page: Page, orderNos: string[]) {
  return page.evaluate((targets) => {
    type Order = { id: string | number; orderNo: string; isSubmit?: number; orderStatus?: number; isCancel?: number };
    type Table = { $parent?: { $refs?: { multipleTable?: Table }; multipleSelection?: Order[] }; data?: Order[] };

    for (const table of document.querySelectorAll<HTMLElement>(".el-table")) {
      if (table.getClientRects().length === 0) continue;
      const vm = (table as HTMLElement & { __vue__?: Table }).__vue__;
      if (!vm?.data || vm.$parent?.$refs?.multipleTable !== vm) continue;

      const rows = table.querySelectorAll(":scope > .el-table__body-wrapper > table > tbody > tr.el-table__row");
      const orders = vm.data.flatMap((order, index) => {
        if (!targets.includes(order.orderNo)) return [];
        // The main table renders one main row per order, excluding expanded detail rows.
        const row = rows[index];
        const cell = row?.querySelector("td.el-table-column--selection");
        const checkbox = cell?.querySelector(".el-checkbox:not(.is-disabled)");
        checkbox?.setAttribute("data-logistics-fulfill-order", order.orderNo);
        return [{
          orderNo: order.orderNo,
          id: String(order.id),
          selectable: Boolean(checkbox),
          submittedOnline: order.isSubmit === 1 && order.isCancel !== 1
            && typeof order.orderStatus === "number" && order.orderStatus > 0 && order.orderStatus !== 11,
        }];
      });
      const header = table.querySelector(":scope > .el-table__header-wrapper th.el-table-column--selection .el-checkbox:not(.is-disabled)");
      const canSelectAll = Boolean(header) && orders.length > 0 && orders.length === vm.data.length &&
        orders.every((order) => order.selectable && !order.submittedOnline);
      if (canSelectAll) header?.setAttribute("data-logistics-fulfill-select-all", "");
      const hasNextPage = [...document.querySelectorAll<HTMLButtonElement>(".el-pagination .btn-next")]
        .some((button) => button.getClientRects().length > 0 && !button.disabled && button.getAttribute("aria-disabled") !== "true");
      return { orders, selectedIds: (vm.$parent.multipleSelection ?? []).map((order) => String(order.id)), canSelectAll, hasNextPage };
    }
    return { orders: [], selectedIds: [], canSelectAll: false, hasNextPage: false };
  }, orderNos);
}

async function onlineFulfillOrdersOnPage(
  page: Page,
  options: { orderNos: string[] },
): Promise<ShopmellOnlineFulfillResult> {
  const uniqueOrders = [...new Set(options.orderNos.map((no) => no.trim()).filter(Boolean))];
  const fulfilledOrderNos: string[] = [];
  const alreadyFulfilledOrderNos: string[] = [];
  const failedItems: ShopmellOnlineFulfillResult["failedItems"] = [];

  if (uniqueOrders.length === 0) {
    return { fulfilledOrderNos, alreadyFulfilledOrderNos, failedItems, detail: "暂无需要执行线上履行的订单。" };
  }

  const newOrdersTab = page.locator("a").filter({ hasText: /^\s*新订单\s*$/ }).first();
  await newOrdersTab.click();
  const fulfillButton = page.locator(".orderToolbar__actions").getByRole("button", { name: "线上履行", exact: true });
  await fulfillButton.waitFor({ state: "visible", timeout: 10_000 });

  const clearButton = page.getByRole("button", { name: /清空/ }).first();
  async function search(orderNos: string[]) {
    if (await clearButton.isVisible().catch(() => false)) {
      await clearButton.click({ timeout: 2_000 }).catch(() => undefined);
    }
    const status = await searchShopmellOrderList(page, orderNos.join(" "));
    return status === "loaded" ? readShopmellFulfillmentOrders(page, orderNos) : undefined;
  }

  async function* searchBatches(targets: string[]): AsyncGenerator<{
    targets: string[];
    result: Awaited<ReturnType<typeof search>>;
  }> {
    const initial = await search(targets);
    if ((initial && !initial.hasNextPage) || (!initial && targets.length <= 20) || targets.length === 1) {
      yield { targets, result: initial };
      return;
    }
    const batchSize = Math.min(20, Math.ceil(targets.length / 2));
    for (let offset = 0; offset < targets.length; offset += batchSize) {
      yield* searchBatches(targets.slice(offset, offset + batchSize));
    }
  }

  const needsStatusCheck: string[] = [];
  const attemptedOrderNos = new Set<string>();
  const submissionDetails = new Map<string, string>();
  for await (const { targets: chunk, result } of searchBatches(uniqueOrders)) {
    const orders = result?.orders ?? [];
    const toSubmit = orders.filter((order) => order.selectable && !order.submittedOnline);
    needsStatusCheck.push(...chunk.filter((no) => !toSubmit.some((order) => order.orderNo === no)));
    if (toSubmit.length === 0) continue;

    if (result?.canSelectAll && toSubmit.length > 1) {
      const selectAll = page.locator("[data-logistics-fulfill-select-all]:visible");
      if (!await selectAll.locator('input[type="checkbox"]').isChecked({ timeout: 5_000 })) {
        await selectAll.click({ timeout: 5_000 });
      }
    } else {
      for (const order of toSubmit) {
        const checkbox = page.locator(`[data-logistics-fulfill-order="${order.orderNo}"]`).first();
        if (!await checkbox.locator('input[type="checkbox"]').isChecked({ timeout: 5_000 })) {
          await checkbox.click({ timeout: 5_000 });
        }
      }
    }

    const expectedIds = new Set(toSubmit.map((order) => order.id));
    const selectionDeadline = Date.now() + 2_000;
    let { selectedIds } = await readShopmellFulfillmentOrders(page, chunk);
    // ShopMell updates its order selection asynchronously after the header checkbox changes.
    while (selectedIds.length < expectedIds.size && selectedIds.every((id) => expectedIds.has(id))
      && Date.now() < selectionDeadline) {
      await sleep(50);
      ({ selectedIds } = await readShopmellFulfillmentOrders(page, chunk));
    }
    if (expectedIds.size !== toSubmit.length || selectedIds.length !== expectedIds.size
      || new Set(selectedIds).size !== expectedIds.size || selectedIds.some((id) => !expectedIds.has(id))) {
      throw new Error("ShopMell 实际勾选的订单与待履行订单不一致，已停止提交。");
    }

    await fulfillButton.click({ timeout: 5_000 });
    const confirmBox = page.locator(".el-message-box:visible").filter({ hasText: "确认提交线上履行" }).first();
    const confirmVisible = await confirmBox.waitFor({ state: "visible", timeout: 8_000 }).then(() => true, () => false);
    if (!confirmVisible) {
      const toastText = await page
        .locator(".el-message--error:visible, .el-message--warning:visible, .el-message:visible")
        .allInnerTexts()
        .then((texts) => texts.map((text) => text.trim()).filter(Boolean).join("；"))
        .catch(() => "");
      const otherBox = page.locator(".el-message-box:visible").first();
      const otherBoxText = await otherBox.isVisible().catch(() => false)
        ? await otherBox.innerText().then((text) => text.replace(/\s+/g, " ").trim()).catch(() => "")
        : "";
      if (otherBoxText) {
        await otherBox
          .locator(".el-message-box__headerbtn, button")
          .filter({ hasText: /^(取消|关闭|知道了|确定|确认)$/ })
          .first()
          .click({ timeout: 2_000 })
          .catch(() => otherBox.locator(".el-message-box__headerbtn").first().click({ timeout: 2_000 }).catch(() => undefined));
      }
      const captured = [toastText, otherBoxText].filter(Boolean).join("；");
      const detail = captured
        ? `点击「线上履行」后未弹出确认对话框：${captured}`
        : "点击「线上履行」后未弹出确认对话框，请检查订单是否全部绑定商品。";
      for (const order of toSubmit) {
        failedItems.push({ orderNo: order.orderNo, detail });
      }
      continue;
    }
    const confirm = confirmBox.getByRole("button", { name: /^(确认|确定)$/, exact: true });
    await confirm.waitFor({ state: "visible", timeout: 5_000 });
    const isSubmitRequest = (request: { method(): string; url(): string }) => {
      const url = new URL(request.url());
      return request.method() === "POST" && (url.hostname === "api.shopmell.com" || url.hostname === "erp.shopmell.com")
        && url.pathname.endsWith("/erp/dealer/order/online/submit");
    };
    const [request, response, clicked] = await Promise.all([
      page.waitForRequest(isSubmitRequest, { timeout: 15_000 }).catch(() => undefined),
      page.waitForResponse((candidate) => isSubmitRequest(candidate.request()), { timeout: 15_000 })
        .catch(() => undefined),
      confirm.evaluate((element) => {
        if (!(element instanceof HTMLButtonElement) || element.disabled) return false;
        element.click();
        return true;
      }, undefined, { timeout: 5_000 }).catch(() => false),
    ]);
    const body: { code?: number; message?: string; data?: unknown } | undefined =
      await response?.json().catch(() => undefined);
    const errors = new Map<string, string>();
    if (response?.ok() && body?.code === 200 && Array.isArray(body.data)) {
      for (const item of body.data) {
        if (item && expectedIds.has(String(item.id))) {
          errors.set(String(item.id), typeof item.note === "string" && item.note.trim() ? item.note : "ShopMell 拒绝了该订单");
        }
      }
    }
    const confirmed = response?.ok() && body?.code === 200 && Array.isArray(body.data)
      && body.data.every((item: { id?: string | number } | null) => item && errors.has(String(item.id)));
    const responseMessage = typeof body?.message === "string" && body.message.trim()
      ? body.message.trim()
      : response && !response.ok() ? `ShopMell HTTP ${response.status()}`
      : response ? "ShopMell 返回了无法识别的提交结果。"
      : request ? `提交请求已发出，${request.failure()?.errorText || "ShopMell 未返回响应"}。`
      : clicked ? "确认后浏览器未发出 ShopMell 提交请求。" : "未能激活 ShopMell 确认按钮。";

    for (const order of toSubmit) {
      const orderError = errors.get(order.id);
      attemptedOrderNos.add(order.orderNo);
      needsStatusCheck.push(order.orderNo);
      if (orderError) submissionDetails.set(order.orderNo, orderError);
      else if (!confirmed) submissionDetails.set(order.orderNo, `线上履行未确认：${responseMessage}`);
    }
    const dialogClosed = await confirmBox.waitFor({ state: "hidden", timeout: 8_000 }).then(() => true, () => false);
    if (!dialogClosed) {
      await page.reload({ waitUntil: "domcontentloaded" });
      await newOrdersTab.click({ timeout: 10_000 });
      await fulfillButton.waitFor({ state: "visible", timeout: 10_000 });
    }
  }

  if (needsStatusCheck.length > 0) {
    const allTab = page.locator("a").filter({ hasText: /^\s*全部\s*$/ }).first();
    await allTab.click();
    for await (const { targets: chunk, result } of searchBatches(needsStatusCheck)) {
      const orders = result?.orders ?? [];
      for (const orderNo of chunk) {
        if (orders.some((order) => order.orderNo === orderNo && order.submittedOnline)) {
          if (attemptedOrderNos.has(orderNo)) {
            fulfilledOrderNos.push(orderNo);
          } else {
            alreadyFulfilledOrderNos.push(orderNo);
          }
        } else {
          failedItems.push({ orderNo, detail: submissionDetails.get(orderNo) ?? "ShopMell 未确认该订单已提交线上履行，请检查订单状态。" });
        }
      }
    }
    await newOrdersTab.click();
    await fulfillButton.waitFor({ state: "visible", timeout: 10_000 });
  }

  const parts = [
    `已确认提交线上履行 ${fulfilledOrderNos.length} 单`,
    ...(alreadyFulfilledOrderNos.length > 0 ? [`已确认此前提交线上履行 ${alreadyFulfilledOrderNos.length} 单`] : []),
    ...(failedItems.length > 0 ? [`失败或未确认 ${failedItems.length} 单`] : []),
  ];
  return { fulfilledOrderNos, alreadyFulfilledOrderNos, failedItems, detail: `${parts.join("，")}。` };
}

async function importShopmellInboundExcelOnPage(
  page: Page,
  filePath: string,
  importOptions?: {
    storageWarehouse?: string;
    packingWarehouse?: string;
  },
): Promise<{ detail: string }> {
  const quickInbound = page.getByText("快捷入库", { exact: true }).first();
  await quickInbound.waitFor({ state: "visible", timeout: 10_000 });
  await quickInbound.click();
  const excelOption = page.getByText("通过Excel导入", { exact: true }).first();
  await excelOption.waitFor({ state: "visible", timeout: 5_000 });
  await excelOption.click();

  const uploadDialog = page.locator(".el-dialog, [role=dialog]").filter({ hasText: "导入Excel模版" }).first();
  await uploadDialog.waitFor({ state: "visible", timeout: 10_000 });
  await uploadDialog.locator('input[type="file"]').first().setInputFiles(filePath);
  const previewReady = await uploadDialog.locator("tbody tr").filter({ hasText: /GSU/ }).first()
    .waitFor({ state: "visible", timeout: 15_000 }).then(() => true, () => false);
  if (!previewReady) {
    const error = await readShopmellErrorBanner(page, uploadDialog);
    throw new Error(error ? `ShopMell Excel 校验失败：${error}`
      : "ShopMell 未显示 Excel 订单预览，未建立入库单。请确认订单已同步到 ShopMell，再重新导入。");
  }
  await uploadDialog.getByRole("button", { name: "下一步", exact: true }).click();
  await page.waitForTimeout(800);

  const stepError = await readShopmellErrorBanner(page, uploadDialog);
  if (stepError) {
    throw new Error(`ShopMell Excel 校验失败：${stepError}`);
  }

  const storageWarehouse = importOptions?.storageWarehouse?.trim()
    || process.env.LOGISTICS_SHOPMELL_STORAGE_WAREHOUSE?.trim()
    || "义乌仓1";
  const packingWarehouse = importOptions?.packingWarehouse?.trim()
    || process.env.LOGISTICS_SHOPMELL_PACKING_WAREHOUSE?.trim()
    || "shopmell国内打包仓";

  const planDialog = page.locator(".el-dialog, [role=dialog]").filter({ hasText: "快捷创建入库计划" }).first();
  const hasPlanDialog = await planDialog.waitFor({ state: "visible", timeout: 10_000 }).then(() => true).catch(() => false);
  if (!hasPlanDialog) {
    let detail = await readShopmellErrorBanner(page, uploadDialog);
    if (!detail) {
      detail = await uploadDialog
        .locator(".el-table__body .is-error, .error-text, .text-danger")
        .allInnerTexts()
        .then((items) => items.map((item) => item.trim()).filter(Boolean).join("；"))
        .catch(() => "");
    }
    throw new Error(
      detail
        ? `ShopMell 点击「下一步」后未弹出「快捷创建入库计划」对话框：${detail}`
        : "ShopMell 点击「下一步」后未弹出「快捷创建入库计划」对话框，未建立入库单。",
    );
  }

  await fillQuickInboundPlanDialog(page, planDialog, {
    storageWarehouse,
    packingWarehouse,
  });

  const confirmButton = planDialog
    .getByRole("button", { name: /^(确认|确定|提交|创建|立即创建|保存|生成入库单|导入)$/ })
    .first();
  const primaryFallback = planDialog.locator(".el-dialog__footer .el-button--primary").first();
  const submitButton = (await confirmButton.isVisible().catch(() => false))
    ? confirmButton
    : (await primaryFallback.isVisible().catch(() => false))
      ? primaryFallback
      : undefined;
  if (!submitButton) {
    throw new Error("ShopMell「快捷创建入库计划」对话框缺少提交按钮，未建立入库单。");
  }

  await submitButton.click();
  const dialogClosed = await planDialog.waitFor({ state: "hidden", timeout: 15_000 }).then(() => true, () => false);

  const errorNotice = await readShopmellErrorBanner(page, planDialog);
  if (errorNotice) {
    throw new Error(`ShopMell 导入失败：${errorNotice}`);
  }
  const successNotice = await readOptionalLocatorText(page.locator(".el-message--success:visible").first());
  if (!dialogClosed && !successNotice) {
    throw new Error("ShopMell 提交入库计划后对话框未关闭，可能存在表单校验未通过或接口失败，未确认建立入库单。");
  }
  return {
    detail: successNotice || "已上传 Excel 并在 ShopMell 提交建立入库单。",
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function waitForButtonEnabled(
  page: Page,
  button: ReturnType<Page["locator"]>,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await button.isEnabled().catch(() => true)) return true;
    await page.waitForTimeout(30);
  }
  return button.isEnabled().catch(() => true);
}
