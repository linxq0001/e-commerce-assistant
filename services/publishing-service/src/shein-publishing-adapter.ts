import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import {
  launchManagedCloakBrowserContext,
  resolvePinnedChromiumVersion,
} from "@commerce/service-runtime";
import { launchPersistentContext } from "cloakbrowser";
import type { BrowserContext, Page } from "playwright-core";
import {
  unavailablePublishingAdapters,
  type PublishingAdapters,
  type PublishingPlatformAdapter,
} from "./publishing-browser.js";
import type { StoreServiceConnection } from "./store-service-client.js";
import { PublishingRequestError } from "./target-store.js";

export const sheinSellerLoginUrl = "https://sso.geiwohuo.com/#/login";
const sheinSellerHomeUrl = "https://www.geiwohuo.com/#/oversea-home";

export interface PublishingBrowserSessionBoundary {
  openPersistentContext(options: {
    profileDirectory: string;
    fingerprintSeed: number;
    visible: boolean;
  }): Promise<BrowserContext>;
}

interface SheinAdapterOptions {
  loginWaitMs?: number;
  pollIntervalMs?: number;
}

interface ActiveStoreSession {
  context: BrowserContext;
  profileDirectory: string;
}

export function createCloakPublishingBrowserSessions(): PublishingBrowserSessionBoundary {
  return {
    openPersistentContext: ({ profileDirectory, fingerprintSeed, visible }) =>
      launchManagedCloakBrowserContext(
        () =>
          launchPersistentContext({
            userDataDir: profileDirectory,
            headless: !visible,
            args: [`--fingerprint=${fingerprintSeed}`],
            browserVersion: resolvePinnedChromiumVersion(),
            releaseChannel: "stable",
            humanize: true,
          }),
        { owner: "publishing:shein" },
      ),
  };
}

export function createProductionPublishingAdapters(storeService?: StoreServiceConnection): PublishingAdapters {
  const adapters = unavailablePublishingAdapters();
  adapters["shein-us-marketplace"] = storeService
    ? createStoreServicePublishingAdapter(storeService)
    : createSheinPublishingAdapter(createCloakPublishingBrowserSessions());
  return adapters;
}

export function createStoreServicePublishingAdapter(
  connection: StoreServiceConnection,
): PublishingPlatformAdapter {
  const localBaseUrl = connection.baseUrl.replace(/\/$/, "");
  const openApiBaseUrl = connection.openApiBaseUrl?.trim().replace(/\/$/, "") || localBaseUrl;
  const internalHeaders = connection.internalToken
    ? { "x-internal-token": connection.internalToken }
    : {};
  const request = async (
    path: string,
    init: RequestInit = {},
    target: "local" | "openapi" | "hybrid" = "local",
    retryable = false,
  ) => {
    const call = async (base: string) => fetch(`${base}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${connection.token}`,
        ...internalHeaders,
        ...init.headers,
      },
    });
    const runOnce = async () => {
      if (target === "local") return await call(localBaseUrl);
      if (target === "openapi") return await call(openApiBaseUrl);
      const primary = await call(openApiBaseUrl);
      if (primary.status === 501 && openApiBaseUrl !== localBaseUrl) {
        return await call(localBaseUrl);
      }
      return primary;
    };
    const maxAttempts = retryable ? 3 : 1;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        const response = await runOnce();
        if (retryable && [502, 503, 504].includes(response.status) && attempt < maxAttempts - 1) {
          await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1)));
          continue;
        }
        return response;
      } catch {
        if (!retryable || attempt >= maxAttempts - 1) {
          throw new Error("The store service could not be reached.");
        }
        await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1)));
      }
    }
    throw new Error("The store service could not be reached.");
  };
  // provider 切换期间的 409 是可重试的资源等待，不是填表差异或提交结果未知。
  const providerBusy = async (
    response: Response,
  ): Promise<{ state: "provider_busy"; reason: string } | undefined> => {
    if (response.status !== 409) return undefined;
    // 非 busy 的 409 还要由调用方读取真实错误；克隆后探测，不能提前消费响应体。
    const problem = await response.clone().json().catch(() => ({})) as { code?: unknown; detail?: unknown };
    if (problem.code !== "browser_provider_busy") return undefined;
    return {
      state: "provider_busy",
      reason: typeof problem.detail === "string" && problem.detail.trim()
        ? problem.detail.trim()
        : "The browser provider is switching.",
    };
  };
  return {
    platform: "shein-us-marketplace",
    connect: async (input) => {
      const response = await request(`/v1/stores/${encodeURIComponent(input.storeId)}/connect`, { method: "POST" });
      if (response.ok) return "connected";
      const problem = await response.json().catch(() => ({})) as { code?: string; detail?: string };
      if (problem.code === "store_identity_mismatch") return "store_mismatch";
      if (problem.code !== "store_connection_needs_login") {
        throw new PublishingRequestError(
          problem.code ?? "store_service_rejected",
          problem.detail ?? "The store service could not connect this store.",
          409,
        );
      }
      return "needs_login";
    },
    readRules: async (input) => {
      const response = await request(`/v1/stores/${encodeURIComponent(input.storeId)}/rules`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          categoryId: input.categoryId,
          ...(input.apiOnly ? { apiOnly: true } : {}),
          ...(input.scope ? { scope: input.scope } : {}),
          ...(input.categoryLabel ? { categoryLabel: input.categoryLabel } : {}),
        }),
      }, "hybrid", true);
      if (!response.ok) {
        const problem = await response.json().catch(() => ({})) as { code?: string; detail?: string };
        const status = response.status === 400 || response.status === 404 ||
          response.status === 409 || response.status === 422
          ? response.status
          : 409;
        throw new PublishingRequestError(
          problem.code ?? "store_service_rejected",
          problem.detail ?? "The store service could not read SHEIN rules.",
          status,
        );
      }
      return await response.json() as Awaited<ReturnType<PublishingPlatformAdapter["readRules"]>>;
    },
    readCategoryCatalog: async (input) => {
      const response = await request(`/v1/stores/${encodeURIComponent(input.storeId)}/category-catalog`, {
        method: "POST",
      }, "hybrid", true);
      if (!response.ok) {
        const problem = await response.json().catch(() => ({})) as { code?: string; detail?: string };
        throw new PublishingRequestError(
          problem.code ?? "store_service_rejected",
          problem.detail ?? "The store service could not read the SHEIN category catalog.",
          response.status === 400 || response.status === 404 || response.status === 409
            ? response.status
            : 409,
        );
      }
      return await response.json() as Awaited<
        ReturnType<NonNullable<PublishingPlatformAdapter["readCategoryCatalog"]>>
      >;
    },
    suggestCategories: async (input) => {
      let imageBase64: string | undefined;
      let imageFileName: string | undefined;
      const imagePath = input.imagePath?.trim();
      if (imagePath && !/^https?:\/\//i.test(imagePath) && shouldInlineLocalMedia(openApiBaseUrl, localBaseUrl)) {
        try {
          const buffer = await readFile(imagePath);
          imageBase64 = buffer.toString("base64");
          imageFileName = basename(imagePath);
        } catch {
          // Missing local files fall back to server error reporting or productInfo.
        }
      }
      const response = await request(`/v1/stores/${encodeURIComponent(input.storeId)}/category-suggestions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(input.url ? { url: input.url } : {}),
          ...(input.imagePath ? { imagePath: input.imagePath } : {}),
          ...(imageBase64 ? { imageBase64 } : {}),
          ...(imageFileName ? { imageFileName } : {}),
          ...(input.productInfo ? { productInfo: input.productInfo } : {}),
        }),
      }, "openapi", true);
      if (!response.ok) {
        const problem = await response.json().catch(() => ({})) as { code?: string; detail?: string };
        throw new PublishingRequestError(
          problem.code ?? "store_service_rejected",
          problem.detail ?? "The store service could not suggest SHEIN categories.",
          response.status === 400 || response.status === 404 || response.status === 409
            ? response.status
            : 409,
        );
      }
      const body = await response.json() as {
        items?: Awaited<ReturnType<NonNullable<PublishingPlatformAdapter["suggestCategories"]>>>;
      };
      return Array.isArray(body.items) ? body.items : [];
    },
    runPublicationStep: async (input) => {
      const retryableStep = input.step !== "automatic_submission";
      const remoteMedia = input.step === "media_upload" && shouldInlineLocalMedia(openApiBaseUrl, localBaseUrl)
        ? await prepareRemoteMediaPayload(input.content, input.mediaReceipts, input.mediaBatchSize)
        : undefined;
      let response: Response;
      try {
        response = await request(
          `/v1/stores/${encodeURIComponent(input.storeId)}/publication-steps/${encodeURIComponent(input.step)}`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              attemptId: input.attemptId,
              openApiTarget: input.openApiTarget,
              mediaReceipts: input.mediaReceipts,
              ...(input.mediaBatchSize !== undefined ? { mediaBatchSize: input.mediaBatchSize } : {}),
              ...(remoteMedia ? { inlineMedia: remoteMedia.inlineMedia, inlineImageHashes: remoteMedia.inlineImageHashes } : {}),
              reviewBatch: input.reviewBatch,
              categoryId: input.categoryId,
              content: input.content,
              submissionMode: input.submissionMode,
              revisionId: input.revisionId,
              productCode: input.productCode,
              ...(input.platformProductId ? { platformProductId: input.platformProductId } : {}),
              ...(input.submittedAt ? { submittedAt: input.submittedAt } : {}),
            }),
          },
          "hybrid",
          retryableStep,
        );
      } catch {
        if (retryableStep) {
          return {
            state: "resource_timeout",
            verified: false,
            reason: "The store service could not be reached.",
          };
        }
        throw new Error("The store service could not be reached.");
      }
      if (retryableStep && [502, 503, 504].includes(response.status)) {
        return {
          state: "resource_timeout",
          verified: false,
          reason: "The store service could not be reached.",
        };
      }
      if (response.ok) {
        return await response.json() as Awaited<
          ReturnType<NonNullable<PublishingPlatformAdapter["runPublicationStep"]>>
        >;
      }
      const busy = await providerBusy(response);
      if (busy) return { ...busy, verified: false };
      const problem = await response.json().catch(() => ({})) as {
        code?: unknown; detail?: unknown;
        identity?: unknown; expectedIdentity?: unknown; observedIdentity?: unknown;
      };
      const reason = typeof problem.detail === "string" && problem.detail.trim()
        ? problem.detail.trim()
        : "The store service rejected the publication step.";
      if (problem.code === "store_identity_mismatch") {
        return {
          state: "identity_mismatch",
          verified: false,
          reason,
          ...(problem.identity && typeof problem.identity === "object" ? { identity: problem.identity as never } : {}),
          ...(problem.expectedIdentity && typeof problem.expectedIdentity === "object"
            ? { expectedIdentity: problem.expectedIdentity as never }
            : {}),
          ...(problem.observedIdentity && typeof problem.observedIdentity === "object"
            ? { observedIdentity: problem.observedIdentity as never }
            : {}),
        };
      }
      if (problem.code === "store_connection_required") {
        // 任务停顿原因必须是稳定错误码：界面按码本地化，不解析服务端英文原文。
        return { state: "connection_required", verified: false, reason: problem.code };
      }
      if (retryableStep && problem.code === "shein_openapi_network_error") {
        return { state: "resource_timeout", verified: false, reason };
      }
      if (input.step === "automatic_submission" && problem.code === "shein_openapi_rejected") {
        return { state: "submission_rejected", verified: false, reason };
      }
      return { state: "mismatch", verified: false, mismatches: [reason] };
    },
    fillAndVerify: async (input) => {
      const response = await request(`/v1/stores/${encodeURIComponent(input.storeId)}/publication-form`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          attemptId: input.attemptId ?? `legacy-${input.storeId}`,
          categoryId: input.categoryId,
          content: input.content,
          submissionMode: input.submissionMode ?? "manual",
          ...(input.revisionId ? { revisionId: input.revisionId } : {}),
          ...(input.productCode ? { productCode: input.productCode } : {}),
        }),
      }, "hybrid");
      if (response.ok) return await response.json() as Awaited<ReturnType<PublishingPlatformAdapter["fillAndVerify"]>>;
      const busy = await providerBusy(response);
      if (busy) return { ...busy, verified: false };
      const body = await response.json().catch(() => ({})) as { mismatches?: unknown; detail?: unknown; code?: unknown };
      const code = typeof body.code === "string" && body.code.trim() ? body.code.trim() : undefined;
      const detail = typeof body.detail === "string" && body.detail.trim() ? body.detail.trim() : undefined;
      const mismatches = Array.isArray(body.mismatches)
        ? body.mismatches.filter((item): item is string => typeof item === "string")
        : [];
      // 店铺浏览器的失败原因（例如 ziniao_cli_failed）必须带回发布尝试，
      // 否则界面上只看到“发布失败”而没有可定位的差异项。
      return {
        verified: false,
        mismatches: mismatches.length
          ? mismatches
          : detail ? [`${code ? `${code}: ` : ""}${detail}`] : [],
      };
    },
    submit: async (input) => {
      const response = await request(`/v1/stores/${encodeURIComponent(input.storeId)}/publication-submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ attemptId: input.attemptId ?? `legacy-${input.storeId}` }),
      }, "hybrid");
      if (!response.ok) {
        const busy = await providerBusy(response);
        if (busy) return busy;
        const problem = await response.json().catch(() => ({})) as { code?: unknown; detail?: unknown };
        const reason = typeof problem.detail === "string" && problem.detail.trim()
          ? problem.detail.trim()
          : "The store service submission result is unknown.";
        if (problem.code === "shein_openapi_rejected") {
          return { state: "rejected", reason };
        }
        return { state: "result_unknown", reason };
      }
      return await response.json() as Awaited<ReturnType<PublishingPlatformAdapter["submit"]>>;
    },
    syncStatus: async (input) => {
      const response = await request(`/v1/stores/${encodeURIComponent(input.storeId)}/publication-status`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(input.platformProductId ? { platformProductId: input.platformProductId } : {}),
          storeSkus: input.storeSkus,
          title: input.title,
          ...(input.submittedAt ? { submittedAt: input.submittedAt } : {}),
        }),
      }, "hybrid");
      if (!response.ok) return { state: "not_found" };
      return await response.json() as Awaited<ReturnType<PublishingPlatformAdapter["syncStatus"]>>;
    },
    confirmAuthorization: async (input) => {
      const response = await request(
        `/v1/stores/${encodeURIComponent(input.storeId)}/browser-authorizations/${encodeURIComponent(input.challengeId)}/confirm`,
        { method: "POST" },
      );
      if (!response.ok) return { verified: false, state: "mismatch", mismatches: ["Browser authorization expired."] };
      return await response.json() as Awaited<ReturnType<NonNullable<PublishingPlatformAdapter["confirmAuthorization"]>>>;
    },
  };
}

export function createSheinPublishingAdapter(
  browserSessions: PublishingBrowserSessionBoundary,
  options: SheinAdapterOptions = {},
): PublishingPlatformAdapter {
  const activeSessions = new Map<string, ActiveStoreSession>();
  const loginWaitMs = options.loginWaitMs ?? Number(process.env.PUBLISHING_LOGIN_WAIT_MS ?? 120_000);
  const pollIntervalMs = options.pollIntervalMs ?? 1_000;

  return {
    platform: "shein-us-marketplace",
    connect: async (input) => {
      const context = await activeContext(
        activeSessions,
        browserSessions,
        input.storeId,
        input.platformStoreId,
        input.profileDirectory,
        input.visible,
      );
      const page = context.pages()[0] ?? await context.newPage();
      await page.goto(sheinSellerLoginUrl, { waitUntil: "domcontentloaded" });
      await page.bringToFront();
      return waitForExpectedStore(
        page,
        input.platformStoreId,
        loginWaitMs,
        pollIntervalMs,
      );
    },
    readRules: async () => {
      throw new Error("SHEIN live rule extraction is not implemented yet.");
    },
    fillAndVerify: async (input) => {
      const context = await activeContext(
        activeSessions,
        browserSessions,
        input.storeId,
        input.platformStoreId,
        input.profileDirectory,
        true,
      );
      const page = context.pages()[0] ?? await context.newPage();
      await page.goto(sheinSellerHomeUrl, { waitUntil: "domcontentloaded" });
      const status = await expectedStoreStatus(page, input.platformStoreId);
      if (status !== "connected") {
        return {
          verified: false,
          mismatches: [status === "store_mismatch"
            ? "The open SHEIN session belongs to a different store."
            : "The SHEIN store session needs login."],
        };
      }
      await page.getByText("商品", { exact: true }).first().click();
      await page.getByText("商品发布", { exact: true }).first().click();
      const title = publicationTitle(input.content);
      await page.evaluate(showPublishingNotice, {
        platformStoreId: input.platformStoreId,
        title,
      });
      await page.bringToFront();
      return { verified: true };
    },
    submit: async () => ({
      state: "result_unknown",
      reason: "Automatic SHEIN submission is not enabled.",
    }),
    syncStatus: async () => ({ state: "not_found" }),
  };
}

async function activeContext(
  activeSessions: Map<string, ActiveStoreSession>,
  browserSessions: PublishingBrowserSessionBoundary,
  storeId: string,
  platformStoreId: string,
  profileDirectory: string,
  visible: boolean,
): Promise<BrowserContext> {
  const existing = activeSessions.get(storeId);
  if (existing) {
    if (existing.profileDirectory !== profileDirectory) {
      throw new Error("A SHEIN store cannot switch browser profiles while publishing.");
    }
    return existing.context;
  }
  const context = await browserSessions.openPersistentContext({
    profileDirectory,
    fingerprintSeed: fingerprintSeed(platformStoreId),
    visible,
  });
  activeSessions.set(storeId, { context, profileDirectory });
  return context;
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1" || normalized === "[::1]";
}

function shouldInlineLocalMedia(openApiBaseUrl: string, localBaseUrl: string): boolean {
  if (openApiBaseUrl !== localBaseUrl) return true;
  try {
    return !isLoopbackHostname(new URL(openApiBaseUrl).hostname);
  } catch {
    return false;
  }
}

const MAX_REMOTE_INLINE_MEDIA_BYTES = 3 * 1024 * 1024;

function cleanString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asObjectRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function mediaDedupeKey(assetRef: string): string {
  const segment = basename(assetRef.replace(/\\/g, "/"));
  return /^[0-9a-f]{64}\.[a-z0-9]+$/i.test(segment) ? `hash:${segment.toLowerCase()}` : assetRef;
}

function collectRemoteMediaTasks(content: unknown): Array<{ assetRef: string; receiptKey: string }> {
  const record = asObjectRecord(content);
  const rawMedia = Array.isArray(record.media) ? record.media.map(asObjectRecord) : [];
  if (Array.isArray(record.firstListingPadResourceIds)) {
    const pads = record.firstListingPadResourceIds.map(cleanString);
    const rank = (item: Record<string, unknown>) => {
      const index = pads.indexOf(cleanString(item.sourceResourceId));
      return index < 0 ? pads.length : index;
    };
    rawMedia.sort((a, b) => rank(a) - rank(b));
  }
  const generatedColors = Array.isArray(asObjectRecord(record.generatedSkcMedia).colors)
    ? (asObjectRecord(record.generatedSkcMedia).colors as unknown[]).map(asObjectRecord)
    : [];
  const rawAxes = Array.isArray(record.variantAxes) ? record.variantAxes.map(asObjectRecord) : [];
  const axes = rawAxes.map((axis) => {
    const rawValues = Array.isArray(axis.values) ? axis.values.map(asObjectRecord) : [];
    return {
      axisCode: cleanString(axis.axisCode),
      platformAttributeLabel: cleanString(axis.platformAttributeLabel),
      sourceName: cleanString(axis.sourceName),
      values: rawValues.map((val) => cleanString(val.valueId)).filter(Boolean),
    };
  }).filter((axis) => Boolean(axis.axisCode));
  const colorAxis = axes.find((axis) => axis.axisCode === "color" || /颜色|color/i.test(axis.platformAttributeLabel || axis.sourceName))
    ?? axes[0];

  const colorOrder = new Set<string>();
  if (colorAxis && Array.isArray(record.skus)) {
    const selectedColors = new Set(
      record.skus
        .map(asObjectRecord)
        .filter((sku) => sku.enabled === true)
        .flatMap((sku) => (Array.isArray(sku.selections) ? sku.selections : []).map(asObjectRecord))
        .filter((sel) => cleanString(sel.axisCode) === colorAxis.axisCode)
        .map((sel) => cleanString(sel.valueId))
        .filter(Boolean),
    );
    for (const valueId of colorAxis.values) {
      if (selectedColors.has(valueId)) colorOrder.add(valueId);
    }
  } else {
    for (const valueId of colorAxis?.values ?? []) colorOrder.add(valueId);
    for (const item of rawMedia) colorOrder.add(cleanString(item.colorValueId));
    for (const gen of generatedColors) colorOrder.add(cleanString(gen.colorValueId));
    colorOrder.delete("");
  }

  const tasks: Array<{ assetRef: string; receiptKey: string }> = [];
  const pushTask = (imageType: number, assetRef: string, sourceResourceId?: string) => {
    if (!assetRef || /^https?:\/\//i.test(assetRef)) return;
    const baseKey = `${imageType}:${assetRef}`;
    const key = sourceResourceId?.startsWith("library:") ? `${baseKey}:${sourceResourceId}` : baseKey;
    tasks.push({
      assetRef,
      receiptKey: createHash("sha256").update(key).digest("hex"),
    });
  };
  for (const colorValueId of colorOrder) {
    const colorMedia = rawMedia.filter((item) => cleanString(item.colorValueId) === colorValueId);
    const detailItems = colorMedia.filter((item) => {
      const role = cleanString(item.sourceRole).toLowerCase();
      return role !== "swatch" && role !== "square" && Boolean(cleanString(item.assetRef));
    });
    const seenRefs = new Set<string>();
    let sort = 1;
    for (const item of detailItems) {
      const assetRef = cleanString(item.assetRef);
      const dedupeKey = mediaDedupeKey(assetRef);
      const sourceResourceId = cleanString(item.sourceResourceId) || undefined;
      if (!assetRef || (seenRefs.has(dedupeKey) && !sourceResourceId?.startsWith("library:"))) continue;
      seenRefs.add(dedupeKey);
      pushTask(sort === 1 ? 1 : 2, assetRef, sourceResourceId);
      sort += 1;
    }
    const gen = generatedColors.find((entry) => cleanString(entry.colorValueId) === colorValueId);
    const squareRef = cleanString(asObjectRecord(gen?.square).assetRef);
    if (squareRef) pushTask(5, squareRef);
    const swatchRef = cleanString(asObjectRecord(gen?.swatch).assetRef);
    if (swatchRef) pushTask(6, swatchRef);
  }
  return tasks;
}

async function prepareRemoteMediaPayload(
  content: unknown,
  mediaReceipts?: Record<string, string>,
  requestedBatchSize?: number,
): Promise<{ inlineMedia: Record<string, string>; inlineImageHashes: Record<string, string> }> {
  const tasks = collectRemoteMediaTasks(content);
  const inlineMedia: Record<string, string> = {};
  const inlineImageHashes: Record<string, string> = {};
  const uniqueRefs = [...new Set(tasks.map((task) => task.assetRef))];
  const buffers = new Map<string, Buffer>();
  await Promise.all(uniqueRefs.map(async (assetRef) => {
    try {
      const buffer = await readFile(assetRef);
      buffers.set(assetRef, buffer);
      inlineImageHashes[assetRef] = createHash("sha256").update(buffer).digest("hex");
    } catch {
      // Unreadable files stay omitted so the remote service reports the exact failing task.
    }
  }));
  const envBatch = Number(process.env.SHEIN_OPENAPI_MEDIA_BATCH_SIZE);
  const rawBatch = requestedBatchSize ?? (Number.isFinite(envBatch) && envBatch >= 1 ? envBatch : 4);
  const batchSize = typeof rawBatch === "number" && Number.isFinite(rawBatch) && rawBatch >= 1
    ? Math.min(2, Math.trunc(rawBatch))
    : 2;
  let totalBytes = 0;
  let selectedCount = 0;
  for (const task of tasks) {
    if (mediaReceipts?.[task.receiptKey]) continue;
    if (inlineMedia[task.assetRef]) continue;
    const buffer = buffers.get(task.assetRef);
    if (!buffer) continue;
    if (selectedCount >= batchSize) break;
    if (selectedCount > 0 && totalBytes + buffer.length > MAX_REMOTE_INLINE_MEDIA_BYTES) break;
    inlineMedia[task.assetRef] = buffer.toString("base64");
    totalBytes += buffer.length;
    selectedCount += 1;
  }
  return { inlineMedia, inlineImageHashes };
}

export function fingerprintSeed(platformStoreId: string): number {
  const digest = createHash("sha256").update(`shein:${platformStoreId}`).digest();
  return 100_000 + (digest.readUInt32BE(0) % 900_000);
}

async function waitForExpectedStore(
  page: Page,
  platformStoreId: string,
  waitMs: number,
  pollIntervalMs: number,
): Promise<"connected" | "needs_login" | "store_mismatch"> {
  const deadline = Date.now() + Math.max(0, waitMs);
  let status = await expectedStoreStatus(page, platformStoreId);
  while (status !== "connected" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, pollIntervalMs)));
    status = await expectedStoreStatus(page, platformStoreId);
  }
  return status;
}

async function expectedStoreStatus(
  page: Page,
  platformStoreId: string,
): Promise<"connected" | "needs_login" | "store_mismatch"> {
  const hostname = new URL(page.url()).hostname;
  if (hostname === "sso.geiwohuo.com") return "needs_login";
  const bodyText = await page.locator("body").innerText().catch(() => "");
  if (bodyText.includes(platformStoreId)) return "connected";
  return hostname === "www.geiwohuo.com" || hostname.endsWith(".sheincorp.cn")
    ? "store_mismatch"
    : "needs_login";
}

function publicationTitle(content: unknown): string {
  const value = (content as { title?: { value?: unknown } })?.title?.value;
  return typeof value === "string" && value.trim() ? value.trim() : "未命名商品";
}

function showPublishingNotice(input: { platformStoreId: string; title: string }): void {
  interface BrowserElement {
    remove(): void;
    textContent: string | null;
    style: Record<string, string>;
  }
  const browserDocument = (globalThis as unknown as { document: {
    getElementById(id: string): BrowserElement | null;
    createElement(tag: string): BrowserElement & { id: string };
    body: { append(element: BrowserElement): void };
  } }).document;
  const id = "commerce-assistant-publishing-notice";
  browserDocument.getElementById(id)?.remove();
  const notice = browserDocument.createElement("div");
  notice.id = id;
  notice.textContent = `店铺 ${input.platformStoreId}：请发布商品「${input.title}」`;
  Object.assign(notice.style, {
    position: "fixed",
    zIndex: "2147483647",
    top: "16px",
    left: "50%",
    transform: "translateX(-50%)",
    padding: "12px 20px",
    borderRadius: "999px",
    background: "#351b35",
    color: "white",
    fontSize: "14px",
    boxShadow: "0 8px 24px rgba(0,0,0,.2)",
  });
  browserDocument.body.append(notice);
}
