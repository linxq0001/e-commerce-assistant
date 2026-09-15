import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { promisify } from "node:util";
import type {
  BrowserActionResult,
  PlatformPublicationObservation,
  StoreAdapter,
  StoreBrowserInput,
} from "./store-browser.js";
import { StoreRequestError } from "./stores.js";
import { createUploadCoordinator, type UploadCoordinator } from "./upload-coordinator.js";
import {
  isSupportedPublicationCategory,
  normalizeCategoryCatalog,
  normalizeSheinRuleSet,
} from "./shein-rules.js";
import {
  SHEIN_CATEGORY_CATALOG_PARSER_VERSION,
  sheinCategoryCatalogScript,
  sheinPublishingHash,
  sheinSellerOrigins,
} from "./shein-category-catalog.js";
import type { BrowserExecutionIdentity } from "@commerce/publishing-contracts";
import {
  bindingKeyOf,
  browserTargetIdentityScript,
  createBoundPageRunner,
  findStringProperty,
  readJsonResult,
  stringValue,
  targetIdentityError,
} from "./ziniao-bound-page-runner.js";

/** 读取完整 SHEIN 类目树所用的页面脚本；紫鸟和 CloakBrowser 共用同一份。 */
export const readCategoryCatalogScript = sheinCategoryCatalogScript;

const execFileAsync = promisify(execFile);
const sheinSellerLoginUrl = "https://sso.geiwohuo.com/#/login";
const sheinSellerHomeUrl = "https://www.geiwohuo.com/#/oversea-home";
const sheinPublishingUrl = `https://sellerhub.shein.com/${sheinPublishingHash}`;
/** 发布范围规则读取的解析器版本；规格轴改由属性模板接口提供后递增。 */
const SHEIN_PUBLICATION_PARSER_VERSION = "shein-women-shoes-ziniao-6";

export interface ZiniaoCommandRunner {
  run(args: string[]): Promise<unknown>;
}

export function createZiniaoCommandRunner(options: {
  command?: string;
  timeoutMs?: number;
} = {}): ZiniaoCommandRunner {
  const command = options.command ?? process.env.ZINIAO_CLI_PATH ?? "ziniao-cli";
  const timeout = options.timeoutMs ?? 90_000;
  return {
    async run(args) {
      let stdout: string;
      try {
        ({ stdout } = await execFileAsync(command, args, {
          timeout,
          maxBuffer: 10 * 1024 * 1024,
          windowsHide: true,
        }));
      } catch (error) {
        throw new StoreRequestError(
          "ziniao_cli_failed",
          describeCliFailure(error),
          409,
        );
      }
      // 有的子命令（例如 store close）成功时只在 stderr 打印一行提示，stdout 为空，
      // 这属于正常成功，不能按“输出无法解析”处理。
      const printedOutput = stdout.trim();
      if (!printedOutput) return undefined;
      try { return JSON.parse(printedOutput) as unknown; }
      catch {
        const printed = firstLine(stdout) ?? "(no output)";
        const invoked = ["ziniao-cli", ...args.slice(0, 2)].join(" ");
        throw new StoreRequestError(
          "ziniao_invalid_response",
          `Ziniao CLI returned an invalid structured response for \`${invoked}\`: ${printed}`,
          409,
        );
      }
    },
  };
}

interface CliFailure {
  type?: string;
  message?: string;
}

// CLI 失败时会把原因写成 JSON 到 stderr（{"ok":false,"error":{"type","message"}}）。
// 把这段原因带出来，应用里才不会只剩一个退出码。
function describeCliFailure(error: unknown): string {
  const failure = (error ?? {}) as {
    code?: unknown;
    stderr?: unknown;
    stdout?: unknown;
    message?: unknown;
  };
  const exitCode = String(failure.code ?? "unknown");
  if (exitCode === "ENOENT") {
    return "紫鸟 CLI 调用失败：找不到 ziniao-cli 命令。建议：安装 ziniao-cli，"
      + "或在 .env 用 ZINIAO_CLI_PATH 指定它的绝对路径。";
  }
  const cliFailure = parseCliFailure(failure.stderr) ?? parseCliFailure(failure.stdout);
  const detail = cliFailure?.message
    ?? firstLine(failure.stderr)
    ?? String(failure.message ?? "没有输出");
  const type = cliFailure?.type ? `type=${cliFailure.type}，` : "";
  return `紫鸟 CLI 调用失败（${type}退出码=${exitCode}）：${detail}。`
    + `建议：${cliRecoveryHint(cliFailure?.type, detail)}`;
}

function parseCliFailure(value: unknown): CliFailure | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  try {
    const parsed = JSON.parse(value.trim()) as { error?: CliFailure };
    return typeof parsed?.error?.message === "string" ? parsed.error : undefined;
  } catch {
    return undefined;
  }
}

function firstLine(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const line = value.split(/\r?\n/).map((entry) => entry.trim()).find(Boolean);
  return line ? line.slice(0, 300) : undefined;
}

function cliRecoveryHint(type: string | undefined, message: string): string {
  if (/白名单|禁止当前ip/i.test(message)) {
    return "到 open.ziniao.com 的应用 IP 白名单加入该 IP（或关闭 IP 限制）后重试";
  }
  if (type === "auth") {
    return "运行 ziniao-cli zclaw login 重新登录本地 ZClaw；仍失败时先运行 ziniao-cli doctor 查看明细";
  }
  if (type === "network") {
    return "确认紫鸟客户端已启动并登录，且本地 Bridge 127.0.0.1:9481 可连接";
  }
  return "运行 ziniao-cli doctor 查看明细";
}

export function createZiniaoStoreAdapter(
  commands: ZiniaoCommandRunner = createZiniaoCommandRunner(),
  options: {
    loginWaitMs?: number;
    pollIntervalMs?: number;
    identityWaitMs?: number;
    navigationRetryAttempts?: number;
    navigationRetryIntervalMs?: number;
    now?: () => Date;
    /** 机器级上传协调器；同一进程的多个店铺共用同一把上传互斥锁。 */
    uploads?: UploadCoordinator;
  } = {},
): StoreAdapter {
  // 所有页面命令都从这个 runner 出发：固定携带 store-id，绑定过目标页面后
  // 同时携带 target-id，任何一处页面操作都不可能漏掉这两个固定参数。
  const runner = createBoundPageRunner(commands);
  // borrowed 表示店铺窗口是用户在应用外自己打开的：可以借用页面动作，
  // 但不改变它的显示模式，也不在结束时关闭。
  const ownedSessions = new Map<string, ZiniaoSessionMode>();
  const now = options.now ?? (() => new Date());
  const uploads = options.uploads ?? createUploadCoordinator({ now });
  // 固定的浏览器目标页面只服务一个发布修订：同一店铺里两个商品复用同一个页面会串填，
  // 所以在进入编辑器时就按 targetId 记住修订号，之后不一致必须停下来。
  const boundTargetRevisions = new Map<string, string>();
  const completedUploadTargets = new Set<string>();
  const pendingChallenges = new Map<string, {
    externalStoreId: string;
    attemptId: string;
    uploadTargetKey: string;
    uploadArgs: string[];
    confirmationToken: string;
    expiresAt: string;
  }>();
  const loginWaitMs = options.loginWaitMs ?? Number(process.env.STORE_LOGIN_WAIT_MS ?? 120_000);
  const pollIntervalMs = options.pollIntervalMs ?? 1_000;
  // 打开店铺窗口后等待后台渲染出店铺号的预算；只用于确认登录态，不等于等待人工登录。
  const identityWaitMs = options.identityWaitMs ?? 15_000;
  // 店铺代理偶发连不上时页面会停在 chrome-error，按官方建议重新导航并重试。
  const navigationRetryAttempts = options.navigationRetryAttempts ?? 3;
  const navigationRetryIntervalMs = options.navigationRetryIntervalMs ?? 5_000;
  const openSession = (input: StoreBrowserInput, url: string) =>
    openManagedSession(runner, ownedSessions, input, url, identityWaitMs, pollIntervalMs);

  type PreparedInput = StoreBrowserInput & {
    attemptId: string;
    categoryId: string;
    revisionId?: string;
    productCode?: string;
    step?: string;
  };
  const prepareEditor = async (input: PreparedInput): Promise<
    | { ok: true; externalStoreId: string }
    | { ok: false; result: BrowserActionResult }
  > => {
    const externalStoreId = requireExternalStoreId(input);
    runner.setRecoveryIdentity(externalStoreId, {
      platformStoreId: input.platformStoreId,
      revisionId: input.revisionId ?? "",
      productCode: input.productCode ?? "",
      requireEditorIdentity: input.step !== undefined && input.step !== "editor_binding",
    });
    const session = await openSession(input, sheinSellerHomeUrl);
    if (!session.ok) return session;
    const pageState = await readPublishingPageState(
      runner, session.externalStoreId, input.platformStoreId,
    );
    if (!pageState.onEditor && !pageState.onCategory) {
      await runner.run([
        "page", "visit", "--store-id", session.externalStoreId,
        "--url", sheinPublishingUrl, "--wait-until", "domcontentloaded", "--timeout", "30000",
      ]);
      await rediscoverStoreTarget(runner, session.externalStoreId, input.platformStoreId);
    }
    const entered = pageState.onEditor
      ? { ok: true, hasAttributeForm: true }
      : readJsonResult(await runner.run([
        "page", "exec", "--store-id", session.externalStoreId,
        "--script", enterCategoryEditorScript(input.categoryId),
      ])) as { ok?: boolean; reason?: string; hasAttributeForm?: boolean } | undefined;
    if (!entered?.ok || !entered.hasAttributeForm) {
      return { ok: false, result: {
        state: "mismatch",
        verified: false,
        mismatches: [`category-editor:${entered?.reason ?? "attribute-form-missing"}`],
      } };
    }
    const targetId = runner.targetOf(session.externalStoreId);
    if (!targetId) {
      return { ok: false, result: {
        state: "identity_mismatch",
        verified: false,
        reason: `Ziniao did not return a browser target for external store ${session.externalStoreId}.`,
      } };
    }
    const targetKey = bindingKeyOf(runner, session.externalStoreId);
    const boundRevision = targetKey ? boundTargetRevisions.get(targetKey) : undefined;
    if (boundRevision && input.revisionId && boundRevision !== input.revisionId) {
      return { ok: false, result: {
        state: "identity_mismatch",
        verified: false,
        reason: `The fixed browser target ${targetId} is bound to revision ${boundRevision}.`,
        expectedIdentity: {
          storeId: input.storeId,
          externalStoreId: session.externalStoreId,
          platformStoreId: input.platformStoreId,
          targetId,
          revisionId: input.revisionId,
          productCode: input.productCode ?? "",
        },
        observedIdentity: {
          externalStoreId: session.externalStoreId,
          platformStoreId: input.platformStoreId,
          targetId,
          revisionId: boundRevision,
        },
      } };
    }
    if (input.step && input.step !== "editor_binding") {
      const observed = readJsonResult(await runner.run([
        "page", "exec", "--store-id", session.externalStoreId,
        "--script", readEditorIdentityScript(),
      ]));
      const observedRevision = stringValue(observed?.revisionId);
      const observedProductCode = stringValue(observed?.productCode);
      if (!observedRevision || observedRevision !== input.revisionId ||
        (input.productCode && observedProductCode !== input.productCode)) {
        return { ok: false, result: {
          state: "identity_mismatch",
          verified: false,
          reason: "The publication editor no longer carries the expected revision and product identity.",
          expectedIdentity: {
            storeId: input.storeId,
            externalStoreId: session.externalStoreId,
            platformStoreId: input.platformStoreId,
            targetId,
            revisionId: input.revisionId ?? "",
            productCode: input.productCode ?? "",
          },
          observedIdentity: {
            externalStoreId: session.externalStoreId,
            platformStoreId: input.platformStoreId,
            targetId,
            ...(observedRevision ? { revisionId: observedRevision } : {}),
            ...(observedProductCode ? { productCode: observedProductCode } : {}),
          },
        } };
      }
    }
    return { ok: true, externalStoreId: session.externalStoreId };
  };

  const bindingFor = (input: PreparedInput, externalStoreId: string) => ({
    externalStoreId,
    platformStoreId: input.platformStoreId,
    targetId: runner.targetOf(externalStoreId) ?? "",
    revisionId: input.revisionId ?? "",
    productCode: input.productCode ?? "",
  });

  const uploadMedia = async (
    input: PreparedInput & { content: unknown },
    externalStoreId: string,
  ): Promise<BrowserActionResult | undefined> => {
    const mediaPaths = publicationMediaPaths(input.content);
    if (!mediaPaths.length) {
      return { state: "mismatch", verified: false, mismatches: ["At least one local product image is required."] };
    }
    const mediaState = readJsonResult(await runner.run([
      "page", "exec", "--store-id", externalStoreId,
      "--script", readAttachedMediaScript(),
    ]));
    const observedMedia = new Set(Array.isArray(mediaState?.attachedMedia)
      ? mediaState.attachedMedia.filter((item): item is string => typeof item === "string")
      : []);
    const skcGroups = publicationSkcMediaGroups(input.content);
    const groupedPaths = new Set(skcGroups.flatMap((group) => group.paths));
    const ungroupedPaths = mediaPaths.filter((path) => !groupedPaths.has(path));
    const targets = [
      ...skcGroups.map((group) => ({
        key: `${input.attemptId}:skc:${group.colorValueId}`,
        hint: `${group.label} 主规格图 细节图`,
        paths: group.paths,
      })),
      ...(ungroupedPaths.length ? [{
        key: `${input.attemptId}:product-media`, hint: "商品图片", paths: ungroupedPaths,
      }] : []),
    ];
    for (const target of targets) {
      if (completedUploadTargets.has(target.key)) continue;
      const missing = target.paths.filter((path) => !observedMedia.has(basename(path)));
      if (!missing.length) {
        completedUploadTargets.add(target.key);
        continue;
      }
      const uploadArgs = [
        "page", "upload", "--store-id", externalStoreId,
        "--purpose", "image", "--hint", target.hint,
        ...missing.flatMap((path) => ["--file", path]),
      ];
      const outcome = await uploads.run({
        storeId: externalStoreId,
        action: () => runner.run(uploadArgs),
      });
      if (outcome.status === "busy") {
        return { state: "upload_busy", verified: false, reason: outcome.detail };
      }
      const upload = outcome.value;
      if (readBoolean(upload, "confirmationRequired")) {
        const confirmationToken = findStringProperty(upload, "confirmationToken");
        const message = findStringProperty(upload, "confirmationMessage");
        if (!confirmationToken || !message) {
          return { state: "mismatch", verified: false, mismatches: ["Ziniao returned an invalid upload authorization challenge."] };
        }
        const challengeId = randomUUID();
        const expiresAt = new Date(now().getTime() + 10 * 60_000).toISOString();
        uploads.openAuthorizationGate({ storeId: externalStoreId, challengeId, expiresAt });
        pendingChallenges.set(challengeId, {
          externalStoreId,
          attemptId: input.attemptId,
          uploadTargetKey: target.key,
          uploadArgs,
          confirmationToken,
          expiresAt,
        });
        const screenshotFilePath = findStringProperty(upload, "screenshotFilePath");
        return {
          state: "authorization_required",
          verified: false,
          challenge: {
            challengeId,
            kind: "local_file_upload",
            message,
            ...(screenshotFilePath ? { screenshotFilePath } : {}),
            expiresAt,
          },
        };
      }
      if (!readBoolean(upload, "attached")) {
        return { state: "mismatch", verified: false, mismatches: ["Ziniao could not verify the product image upload."] };
      }
      completedUploadTargets.add(target.key);
    }
    return undefined;
  };

  return {
    listExternalStores: async () => normalizeExternalStores(await runner.run(["store", "list"])),
    connect: async (input) => {
      const externalStoreId = requireExternalStoreId(input);
      const args = ["store", "open", "--id", externalStoreId];
      if (input.externalStoreName) args.push("--expected-name", input.externalStoreName);
      args.push("--url", sheinSellerLoginUrl);
      const opened = await runner.run(args);
      // 用户自己打开的店铺窗口只借用不接管，连接成功后不关闭它。
      const borrowed = readBoolean(opened, "reused");
      if (!borrowed) ownedSessions.set(externalStoreId, "visible");
      const status = await waitForExpectedStore(
        runner, externalStoreId, input.platformStoreId, loginWaitMs, pollIntervalMs,
        { attempts: navigationRetryAttempts, intervalMs: navigationRetryIntervalMs },
        sheinSellerLoginUrl,
      );
      if (status === "connected" && !borrowed) {
        await runner.run(["store", "close", "--id", externalStoreId]);
        ownedSessions.delete(externalStoreId);
      }
      return status;
    },
    openPublishingPage: async (input) => {
      const externalStoreId = requireExternalStoreId(input);
      const mode = input.visible ? "visible" : "headless";
      const args = ["store", "open", "--id", externalStoreId];
      if (input.externalStoreName) args.push("--expected-name", input.externalStoreName);
      if (!input.visible) args.push("--headless");
      args.push("--url", sheinSellerHomeUrl);
      const opened = await runner.run(args);
      adoptSession(ownedSessions, externalStoreId, mode, readBoolean(opened, "reused"));
      const status = await readExpectedStoreStatus(
        runner, externalStoreId, input.platformStoreId,
      );
      if (status !== "connected") {
        return {
          verified: false,
          mismatches: [status === "store_mismatch"
            ? "The open SHEIN session belongs to a different store."
            : status === "load_failed"
              ? "The store page could not be loaded; check the store proxy."
              : "The SHEIN store session needs login."],
        };
      }
      await runner.run([
        "page", "exec", "--store-id", externalStoreId,
        "--script", publishingPageScript(input.platformStoreId, input.title),
      ]);
      return { verified: true };
    },
    readRules: async (input) => {
      const externalStoreId = requireExternalStoreId(input);
      if ((input.scope ?? "publication") === "catalog") {
        // 采集字段方案只用一个模板接口，不点分类面板、不改变页面状态。
        const sessionExternalStoreId = await openRulesSession(
          runner, ownedSessions, input, identityWaitMs, pollIntervalMs,
        );
        const response = await runner.run([
          "page", "exec", "--store-id", sessionExternalStoreId,
          "--script", readAttributeTemplatesScript(input.categoryId, input.categoryLabel ?? input.categoryId),
          "--timeout", "60000",
        ]);
        const parsed = readJsonResult(response);
        if (!parsed || parsed.ok !== true || !Array.isArray(parsed.fields)) {
          throw new StoreRequestError(
            "platform_rules_unrecognized",
            `SHEIN returned no attribute template for category ${input.categoryId}.`,
            409,
          );
        }
        const normalized = normalizeSheinRuleSet(parsed, "shein-attribute-template-1");
        if (!normalized.fields.length) {
          throw new StoreRequestError(
            "platform_rules_unrecognized",
            `SHEIN returned an empty attribute template for category ${input.categoryId}.`,
            409,
          );
        }
        return normalized;
      }
      const existingPublicationPage = !ownedSessions.has(externalStoreId)
        && await isMatchingPublicationPage(runner, externalStoreId, input.platformStoreId);
      let sessionExternalStoreId = externalStoreId;
      if (!existingPublicationPage) {
        const session = await openSession(input, sheinSellerHomeUrl);
        if (!session.ok) {
          throw new StoreRequestError("store_connection_required", session.result.reason, 409);
        }
        sessionExternalStoreId = session.externalStoreId;
        // store open --url does not navigate an already-open Ziniao window. Visit the
        // real sellerhub route explicitly before selecting the terminal category.
        await runner.run([
          "page", "visit", "--store-id", sessionExternalStoreId,
          "--url", sheinPublishingUrl,
          "--wait-until", "domcontentloaded", "--timeout", "30000",
        ]);
        await rediscoverStoreTarget(runner, sessionExternalStoreId, input.platformStoreId);
      }
      const runRulesScript = (navigateToPublishing: boolean) => runner.run([
        "page", "exec", "--store-id", sessionExternalStoreId,
        "--script", readRulesScript(input.categoryId, navigateToPublishing),
        "--timeout", "180000",
      ]);
      let parsed = readJsonResult(await runRulesScript(!existingPublicationPage));
      if (record(parsed).retryAfterRefresh === true) {
        // 分类面板没有渲染出子类：刷新发布页后重新走一遍分类选择。
        await runner.run([
          "page", "visit", "--store-id", sessionExternalStoreId,
          "--url", sheinPublishingUrl,
          "--wait-until", "domcontentloaded", "--timeout", "30000",
        ]);
        await rediscoverStoreTarget(runner, sessionExternalStoreId, input.platformStoreId);
        parsed = readJsonResult(await runRulesScript(true));
      }
      if (!parsed || parsed.ok !== true || !Array.isArray(parsed.fields) || !Array.isArray(parsed.categories)) {
        throw new StoreRequestError(
          "platform_rules_unrecognized",
          "The current SHEIN women-shoes or women-apparel publishing page could not be recognized.",
          409,
        );
      }
      const category = parsed.categories.find((item) =>
        record(item).id === input.categoryId) as Record<string, unknown> | undefined;
      const categoryLabel = category ? stringValue(category.label) : undefined;
      if ((input.scope ?? "publication") === "publication"
        && (!categoryLabel || !isSupportedPublicationCategory(input.categoryId, categoryLabel))) {
        throw new StoreRequestError(
          "unsupported_publication_scope",
          "Ziniao automation currently supports SHEIN US women shoes and women apparel only.",
          409,
        );
      }
      // 发布页的规格区只有选定主规格值之后才会出现“其他规格”行，DOM 扫描因此只能读到主规格。
      // 规格轴统一以平台自己的属性模板接口为准，一次调用即可拿到颜色、尺寸等全部销售属性。
      const templatePayload = readJsonResult(await runner.run([
        "page", "exec", "--store-id", sessionExternalStoreId,
        "--script", readAttributeTemplatesScript(input.categoryId, categoryLabel ?? input.categoryId),
        "--timeout", "60000",
      ]));
      const templateAxes = record(templatePayload).variantAxes;
      const normalized = normalizeSheinRuleSet(
        Array.isArray(templateAxes) && templateAxes.length
          ? { ...parsed, variantAxes: templateAxes }
          : parsed,
        SHEIN_PUBLICATION_PARSER_VERSION,
      );
      if (!normalized.fields.length) {
        throw new StoreRequestError(
          "platform_rules_unrecognized",
          "The current SHEIN women-shoes or women-apparel publishing fields could not be identified reliably.",
          409,
        );
      }
      return normalized;
    },
    readCategories: async (input) => {
      const externalStoreId = requireExternalStoreId(input);
      const existingPublicationPage = !ownedSessions.has(externalStoreId)
        && await isMatchingPublicationPage(runner, externalStoreId, input.platformStoreId);
      let sessionExternalStoreId = externalStoreId;
      if (!existingPublicationPage) {
        const session = await openSession(input, sheinSellerHomeUrl);
        if (!session.ok) {
          throw new StoreRequestError("store_connection_required", session.result.reason, 409);
        }
        sessionExternalStoreId = session.externalStoreId;
      }
      // 紫鸟 store open 不会导航已打开的窗口，必须用 page visit 显式打开真实发布页。
      await runner.run([
        "page", "visit", "--store-id", sessionExternalStoreId,
        "--url", sheinPublishingUrl,
        "--wait-until", "domcontentloaded", "--timeout", "30000",
      ]);
      await rediscoverStoreTarget(runner, sessionExternalStoreId, input.platformStoreId);
      const catalogResponse = await runner.run([
        "page", "exec", "--store-id", sessionExternalStoreId,
        "--script", readCategoryCatalogScript(),
      ]);
      const parsed = readJsonResult(catalogResponse);
      if (!parsed || parsed.ok !== true || !Array.isArray(parsed.categories)) {
        throw new StoreRequestError(
          "platform_category_catalog_unrecognized",
          "The current SHEIN publishing page category tree could not be read.",
          409,
        );
      }
      return normalizeCategoryCatalog(parsed, SHEIN_CATEGORY_CATALOG_PARSER_VERSION);
    },
    runPublicationStep: async (input) => {
      const prepared = await prepareEditor(input);
      if (!prepared.ok) return prepared.result;
      const externalStoreId = prepared.externalStoreId;
      const binding = bindingFor(input, externalStoreId);
      const identity: BrowserExecutionIdentity = {
        storeId: input.storeId,
        attemptId: input.attemptId,
        step: input.step,
        externalStoreId,
        platformStoreId: input.platformStoreId,
        targetId: binding.targetId,
        revisionId: input.revisionId,
        productCode: input.productCode,
      };
      const verified = (extra: Record<string, unknown> = {}): BrowserActionResult => ({
        state: "verified",
        verified: true,
        binding,
        identity,
        ...extra,
      });
      const fromScript = (value: unknown): BrowserActionResult => {
        const parsed = record(value);
        const mismatches = Array.isArray(parsed.mismatches)
          ? parsed.mismatches.filter((item): item is string => typeof item === "string")
          : [];
        return parsed.verified === true
          ? verified()
          : { state: "mismatch", verified: false, mismatches, identity };
      };
      const capabilityGaps = incompleteDurableStepEvidence(input.step, input.content);
      if (input.step !== "media_upload" && capabilityGaps.length) {
        return { state: "mismatch", verified: false, mismatches: capabilityGaps, identity };
      }

      if (input.step === "editor_binding") {
        const observed = readJsonResult(await runner.run([
          "page", "exec", "--store-id", externalStoreId,
          "--script", readEditorIdentityScript(),
        ]));
        const observedProductCode = stringValue(observed?.productCode);
        if (observedProductCode && input.productCode && observedProductCode !== input.productCode) {
          return {
            state: "identity_mismatch",
            verified: false,
            reason: `The publication editor contains product ${observedProductCode}.`,
            expectedIdentity: { ...binding },
            observedIdentity: { ...binding, productCode: observedProductCode },
          };
        }
        await runner.run([
          "page", "exec", "--store-id", externalStoreId,
          "--script", markEditorIdentityScript(input.revisionId, input.productCode),
        ]);
        const targetKey = bindingKeyOf(runner, externalStoreId);
        if (targetKey) boundTargetRevisions.set(targetKey, input.revisionId);
        return verified();
      }
      if (input.step === "basic_information") {
        await switchToLegacyTitle(runner, externalStoreId);
        if (!await activateStepTab(runner, externalStoreId, "基础信息")) {
          return { state: "mismatch", verified: false, mismatches: ["step-tab:basic-information"], identity };
        }
        return fromScript(readJsonResult(await runner.run([
          "page", "exec", "--store-id", externalStoreId,
          "--script", fillPublicationSectionScript(input.categoryId, input.content, input.step),
        ])));
      }
      if (input.step === "attributes") {
        if (!await activateStepTab(runner, externalStoreId, "属性信息")) {
          return { state: "mismatch", verified: false, mismatches: ["step-tab:attributes"], identity };
        }
        const mismatches = await fillAttributeFields(
          runner,
          externalStoreId,
          attributeFieldValues(input.content),
          () => recoverVisibleSession(runner, ownedSessions, input, identityWaitMs, pollIntervalMs),
        );
        return mismatches.length
          ? { state: "mismatch", verified: false, mismatches, identity }
          : verified();
      }
      if (input.step === "variants") {
        if (!await activateStepTab(runner, externalStoreId, "规格信息")) {
          return { state: "mismatch", verified: false, mismatches: ["step-tab:variants"], identity };
        }
        return fromScript(readJsonResult(await runner.run([
          "page", "exec", "--store-id", externalStoreId,
          "--script", fillPublicationSectionScript(input.categoryId, input.content, input.step),
        ])));
      }
      if (input.step === "sales_package_data") {
        if (!await activateStepTab(runner, externalStoreId, "供应及销售信息")) {
          return { state: "mismatch", verified: false, mismatches: ["step-tab:sales-package-data"], identity };
        }
        return fromScript(readJsonResult(await runner.run([
          "page", "exec", "--store-id", externalStoreId,
          "--script", fillPublicationSectionScript(input.categoryId, input.content, input.step),
        ])));
      }
      if (input.step === "media_upload") {
        if (!await activateStepTab(runner, externalStoreId, "媒体信息")) {
          return { state: "mismatch", verified: false, mismatches: ["step-tab:media-upload"], identity };
        }
        const uploadResult = await uploadMedia(input, externalStoreId);
        if (uploadResult) return { ...uploadResult, identity };
        return capabilityGaps.length
          ? { state: "mismatch", verified: false, mismatches: capabilityGaps, identity }
          : verified();
      }
      if (input.step === "sku_verification") {
        if (!await activateStepTab(runner, externalStoreId, "供应及销售信息")) {
          return { state: "mismatch", verified: false, mismatches: ["step-tab:sku-verification"], identity };
        }
        return fromScript(readJsonResult(await runner.run([
          "page", "exec", "--store-id", externalStoreId,
          "--script", verifySkuRowsScript(input.content),
        ])));
      }
      const review = readJsonResult(await runner.run([
        "page", "exec", "--store-id", externalStoreId,
        "--script", prepareSubmitScript(),
      ]));
      return review?.ready === true
        ? verified()
        : { state: "mismatch", verified: false, mismatches: ["manual-review:submit-control-missing"], identity };
    },
    fillAndVerify: async (input) => {
      const session = await openSession(input, sheinSellerHomeUrl);
      if (!session.ok) return session.result;
      // `store open --url` 不会导航已经打开的店铺窗口。窗口停在卖家中心首页时，
      // 点「商品发布」只会得到一个空白主体，用户看到的就是「点了发布页面没反应」；
      // 已经站在编辑页或分类面板上时不重新加载：前者会清掉正在填的内容，
      // 后者（卖家中心已交接、地址带 auth_login_token）再跳一次反而会超时。
      const pageState = await readPublishingPageState(
        runner, session.externalStoreId, input.platformStoreId,
      );
      if (!pageState.onEditor && !pageState.onCategory) {
        await runner.run([
          "page", "visit", "--store-id", session.externalStoreId,
          "--url", sheinPublishingUrl, "--wait-until", "domcontentloaded", "--timeout", "30000",
        ]);
        await rediscoverStoreTarget(runner, session.externalStoreId, input.platformStoreId);
      }
      const entered = readJsonResult(await runner.run([
        "page", "exec", "--store-id", session.externalStoreId,
        "--script", enterCategoryEditorScript(input.categoryId),
      ])) as { ok?: boolean; reason?: string; hasAttributeForm?: boolean } | undefined;
      // 进不到编辑页时给出具体卡点，而不是让后面的填表在分类页上比出一串字段差异。
      if (!entered?.ok || !entered.hasAttributeForm) {
        return {
          state: "mismatch",
          verified: false,
          mismatches: [`category-editor:${entered?.reason ?? "attribute-form-missing"}`],
        };
      }
      const boundTargetKey = bindingKeyOf(runner, session.externalStoreId);
      const boundRevision = boundTargetKey ? boundTargetRevisions.get(boundTargetKey) : undefined;
      if (boundTargetKey && boundRevision && input.revisionId && boundRevision !== input.revisionId) {
        return {
          state: "identity_mismatch",
          verified: false,
          reason: `The fixed browser target ${runner.targetOf(session.externalStoreId)} is bound to revision ${boundRevision}.`,
        };
      }
      await switchToLegacyTitle(runner, session.externalStoreId);
      // 基础信息（标题/描述/货号）在「基础信息」步骤，属性在各属性字段所在的「属性信息」步骤。
      await activateStepTab(runner, session.externalStoreId, "基础信息");
      const filled = readJsonResult(await runner.run([
        "page", "exec", "--store-id", session.externalStoreId,
        "--script", fillAndVerifyScript(input.categoryId, input.content),
      ]));
      await activateStepTab(runner, session.externalStoreId, "属性信息");
      const attributeMismatches = await fillAttributeFields(
        runner, session.externalStoreId, attributeFieldValues(input.content),
        () => recoverVisibleSession(
          runner, ownedSessions, input, identityWaitMs, pollIntervalMs,
        ),
      );
      if (!filled || filled.verified !== true) {
        return {
          state: "mismatch",
          verified: false,
          mismatches: [
            ...attributeMismatches,
            ...(Array.isArray(filled?.mismatches)
              ? filled.mismatches.filter((item): item is string => typeof item === "string")
              : ["The SHEIN women-shoes form could not be verified."]),
          ],
        };
      }
      const mediaPaths = publicationMediaPaths(input.content);
      if (!mediaPaths.length) {
        return { state: "mismatch", verified: false, mismatches: ["At least one local product image is required."] };
      }
      const observedMedia = new Set(Array.isArray(filled.attachedMedia)
        ? filled.attachedMedia.filter((item): item is string => typeof item === "string")
        : []);
      const skcGroups = publicationSkcMediaGroups(input.content);
      const groupedPaths = new Set(skcGroups.flatMap((group) => group.paths));
      const ungroupedPaths = mediaPaths.filter((path) => !groupedPaths.has(path));
      const uploadTargets = [
        ...skcGroups.map((group) => ({
          key: `${input.attemptId}:skc:${group.colorValueId}`,
          hint: `${group.label} 主规格图 细节图`,
          paths: group.paths,
        })),
        ...(ungroupedPaths.length ? [{
          key: `${input.attemptId}:product-media`,
          hint: "商品图片",
          paths: ungroupedPaths,
        }] : []),
      ];
      for (const target of uploadTargets) {
        if (completedUploadTargets.has(target.key)) continue;
        const missingMediaPaths = target.paths.filter((path) => !observedMedia.has(basename(path)));
        if (!missingMediaPaths.length) {
          completedUploadTargets.add(target.key);
          continue;
        }
        const uploadArgs = [
          "page", "upload", "--store-id", session.externalStoreId,
          "--purpose", "image", "--hint", target.hint,
          ...missingMediaPaths.flatMap((path) => ["--file", path]),
        ];
        // 系统文件授权弹窗是机器级资源：真正上传走机器级互斥锁；
        // 拿不到锁时立即返回可重试的等待结果，绝不占用店铺通道排长队。
        const outcome = await uploads.run({
          storeId: session.externalStoreId,
          action: () => runner.run(uploadArgs),
        });
        if (outcome.status === "busy") {
          return { state: "upload_busy", verified: false, reason: outcome.detail };
        }
        const upload = outcome.value;
        if (readBoolean(upload, "confirmationRequired")) {
          const confirmationToken = findStringProperty(upload, "confirmationToken");
          const message = findStringProperty(upload, "confirmationMessage");
          if (!confirmationToken || !message) {
            return { state: "mismatch", verified: false, mismatches: ["Ziniao returned an invalid upload authorization challenge."] };
          }
          const challengeId = randomUUID();
          const expiresAt = new Date(now().getTime() + 10 * 60_000).toISOString();
          uploads.openAuthorizationGate({
            storeId: session.externalStoreId,
            challengeId,
            expiresAt,
          });
          pendingChallenges.set(challengeId, {
            externalStoreId: session.externalStoreId,
            attemptId: input.attemptId,
            uploadTargetKey: target.key,
            uploadArgs,
            confirmationToken,
            expiresAt,
          });
          const screenshotFilePath = findStringProperty(upload, "screenshotFilePath");
          return {
            state: "authorization_required",
            verified: false,
            challenge: {
              challengeId,
              kind: "local_file_upload",
              message,
              ...(screenshotFilePath ? { screenshotFilePath } : {}),
              expiresAt,
            },
          };
        }
        if (!readBoolean(upload, "attached")) {
          return { state: "mismatch", verified: false, mismatches: ["Ziniao could not verify the product image upload."] };
        }
        completedUploadTargets.add(target.key);
      }
      // 编辑器已经打开并且表单核对通过：把这次发布固定下来的身份一起带回发布服务。
      const verifiedTargetKey = bindingKeyOf(runner, session.externalStoreId);
      if (verifiedTargetKey && input.revisionId) {
        boundTargetRevisions.set(verifiedTargetKey, input.revisionId);
      }
      return {
        state: "verified",
        verified: true,
        binding: {
          externalStoreId: session.externalStoreId,
          platformStoreId: input.platformStoreId,
          targetId: runner.targetOf(session.externalStoreId) ?? "",
          revisionId: input.revisionId ?? "",
          productCode: input.productCode ?? "",
        },
      };
    },
    confirmAuthorization: async (input) => {
      const challenge = pendingChallenges.get(input.challengeId);
      if (!challenge || challenge.externalStoreId !== requireExternalStoreId(input)) {
        pendingChallenges.delete(input.challengeId);
        uploads.closeAuthorizationGate(input.challengeId);
        return { state: "mismatch", verified: false, mismatches: ["The Ziniao upload authorization expired."] };
      }
      if (new Date(challenge.expiresAt).getTime() <= now().getTime()) {
        pendingChallenges.delete(input.challengeId);
        uploads.closeAuthorizationGate(input.challengeId);
        return { state: "mismatch", verified: false, mismatches: ["The Ziniao upload authorization expired."] };
      }
      // 授权确认是受影响店铺的一次新动作：即使授权闸门开着也可以进入上传互斥区，
      // 用原目标绑定和确认令牌重试那次受保护的上传。
      const outcome = await uploads.run({
        storeId: challenge.externalStoreId,
        confirmAuthorization: true,
        action: () => runner.run([
          ...challenge.uploadArgs,
          "--confirmation-token", challenge.confirmationToken,
        ]),
      });
      if (outcome.status === "busy") {
        return { state: "upload_busy", verified: false, reason: outcome.detail };
      }
      pendingChallenges.delete(input.challengeId);
      uploads.closeAuthorizationGate(input.challengeId);
      if (!readBoolean(outcome.value, "attached")) {
        return { state: "mismatch", verified: false, mismatches: ["Ziniao could not verify the authorized upload."] };
      }
      completedUploadTargets.add(challenge.uploadTargetKey);
      return { state: "verified", verified: true };
    },
    submit: async (input) => {
      const externalStoreId = requireExternalStoreId(input);
      runner.setRecoveryIdentity(externalStoreId, {
        platformStoreId: input.platformStoreId,
        revisionId: input.revisionId ?? "",
        productCode: input.productCode ?? "",
        requireEditorIdentity: true,
      });
      const session = await openSession(input, sheinSellerHomeUrl);
      if (!session.ok) {
        throw new StoreRequestError("store_connection_required", session.result.reason, 409);
      }
      const targetId = runner.targetOf(session.externalStoreId);
      const observed = readJsonResult(await runner.run([
        "page", "exec", "--store-id", session.externalStoreId,
        "--script", readEditorIdentityScript(),
      ]));
      const observedRevisionId = stringValue(observed?.revisionId) ?? "";
      const observedProductCode = stringValue(observed?.productCode) ?? "";
      if (!targetId || (input.revisionId && observedRevisionId !== input.revisionId) ||
        (input.productCode && observedProductCode !== input.productCode)) {
        throw targetIdentityError(
          "The automatic submission target does not match the expected publication identity.",
          {
            storeId: input.storeId,
            attemptId: input.attemptId,
            step: "automatic_submission",
            externalStoreId: session.externalStoreId,
            platformStoreId: input.platformStoreId,
            ...(targetId ? { targetId } : {}),
            revisionId: input.revisionId ?? "",
            productCode: input.productCode ?? "",
          },
          {
            externalStoreId: session.externalStoreId,
            platformStoreId: input.platformStoreId,
            ...(targetId ? { targetId } : {}),
            revisionId: observedRevisionId,
            productCode: observedProductCode,
          },
        );
      }
      const identity: BrowserExecutionIdentity = {
        storeId: input.storeId,
        attemptId: input.attemptId,
        step: "automatic_submission",
        externalStoreId: session.externalStoreId,
        platformStoreId: input.platformStoreId,
        targetId,
        revisionId: input.revisionId ?? "",
        productCode: input.productCode ?? "",
      };
      const prepared = readJsonResult(await runner.run([
        "page", "exec", "--store-id", session.externalStoreId,
        "--script", prepareSubmitScript(),
      ]));
      if (prepared?.ready !== true) {
        return { state: "result_unknown", reason: "The SHEIN submit button could not be identified.", identity };
      }
      const clickSubmit = () => runner.run([
        "page", "click", "--store-id", session.externalStoreId,
        "--selector", "[data-commerce-assistant-submit='true']", "--wait-nav",
      ]);
      try {
        await clickSubmit();
      } catch (error) {
        // 可信点击不可交互时只恢复这一家店铺：重开成可见窗口、重新获取并校验目标后再点一次。
        if (!isElementNotInteractable(error) ||
          !await recoverVisibleSession(runner, ownedSessions, input, identityWaitMs, pollIntervalMs)) {
          throw error;
        }
        await clickSubmit();
      }
      const observation = observePublication(await runner.run([
        "page", "exec", "--store-id", session.externalStoreId,
        "--script", "JSON.stringify({url:location.href,bodyText:document.body?.innerText||''})",
      ]));
      return observation.state === "not_found"
        ? { state: "result_unknown", reason: "SHEIN did not expose a verifiable submission result.", identity }
        : { ...observation, identity };
    },
    syncStatus: async (input) => {
      const externalStoreId = requireExternalStoreId(input);
      runner.setRecoveryIdentity(externalStoreId, {
        platformStoreId: input.platformStoreId,
        revisionId: input.revisionId ?? "",
        productCode: input.productCode ?? "",
        requireEditorIdentity: false,
      });
      const session = await openSession(input, sheinSellerHomeUrl);
      if (!session.ok) return { state: "not_found" };
      const observation = observePublication(await runner.run([
        "page", "exec", "--store-id", session.externalStoreId,
        "--script", syncStatusScript(input.platformProductId, input.storeSkus, input.title),
      ]));
      const targetId = runner.targetOf(session.externalStoreId);
      return {
        ...observation,
        ...(input.attemptId ? { identity: {
          storeId: input.storeId,
          attemptId: input.attemptId,
          step: "status_sync" as const,
          externalStoreId: session.externalStoreId,
          platformStoreId: input.platformStoreId,
          ...(targetId ? { targetId } : {}),
          revisionId: input.revisionId ?? "",
          productCode: input.productCode ?? "",
        } } : {}),
      };
    },
    closeAll: async () => {
      await Promise.all([...ownedSessions.entries()]
        .filter(([, sessionMode]) => sessionMode !== "borrowed")
        .map(async ([externalStoreId]) => {
          await runner.run(["store", "close", "--id", externalStoreId]);
          ownedSessions.delete(externalStoreId);
        }));
    },
  };
}

type ZiniaoSessionMode = "visible" | "headless" | "borrowed";

// 店铺窗口可能是用户在应用外自己打开的。这种情况直接借用现有窗口：
// 不切换显示模式，也不在会话结束时关闭，避免打断用户正在进行的操作。
function adoptSession(
  ownedSessions: Map<string, ZiniaoSessionMode>,
  externalStoreId: string,
  mode: "visible" | "headless",
  reused: boolean,
): void {
  if (reused) {
    if (!ownedSessions.has(externalStoreId)) ownedSessions.set(externalStoreId, "borrowed");
    return;
  }
  ownedSessions.set(externalStoreId, mode);
}

async function openManagedSession(
  runner: ZiniaoCommandRunner,
  ownedSessions: Map<string, ZiniaoSessionMode>,
  input: StoreBrowserInput,
  url: string,
  identityWaitMs: number,
  pollIntervalMs: number,
): Promise<
  | { ok: true; externalStoreId: string }
  | { ok: false; result: { state: "connection_required"; verified: false; reason: string } }
> {
  const externalStoreId = requireExternalStoreId(input);
  const mode = input.visible ? "visible" : "headless";
  const ownedMode = ownedSessions.get(externalStoreId);
  if ((ownedMode === "visible" || ownedMode === "headless") && ownedMode !== mode) {
    await runner.run(["store", "close", "--id", externalStoreId]);
    ownedSessions.delete(externalStoreId);
  }
  const args = ["store", "open", "--id", externalStoreId];
  if (input.externalStoreName) args.push("--expected-name", input.externalStoreName);
  if (!input.visible) args.push("--headless");
  args.push("--url", url);
  const opened = await runner.run(args);
  adoptSession(ownedSessions, externalStoreId, mode, readBoolean(opened, "reused"));
  const status = await waitForStoreIdentity(
    runner, externalStoreId, input.platformStoreId, identityWaitMs, pollIntervalMs,
  );
  if (status !== "connected") {
    return { ok: false, result: {
      state: "connection_required",
      verified: false,
      reason: status === "store_mismatch"
        ? "The open SHEIN session belongs to a different store."
        : status === "load_failed"
          ? "The store page could not be loaded; check the store proxy."
          : "The SHEIN store session needs login.",
    } };
  }
  return { ok: true, externalStoreId };
}

/**
 * 店铺窗口刚打开、或卖家后台正在切换路由时，页面里还没有店铺号。
 * 这段时间里读到的地址是卖家域但没有身份信息，不能据此断定串店，否则会把一次正常的
 * 打开误报成「打开的是别的店铺」，让发布任务卡在等待连接上。
 */
async function waitForStoreIdentity(
  runner: ZiniaoCommandRunner,
  externalStoreId: string,
  platformStoreId: string,
  waitMs: number,
  pollIntervalMs: number,
): Promise<ExpectedStoreStatus> {
  const deadline = Date.now() + Math.max(0, waitMs);
  let status = await readExpectedStoreStatus(runner, externalStoreId, platformStoreId);
  while (status === "loading" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, pollIntervalMs)));
    status = await readExpectedStoreStatus(runner, externalStoreId, platformStoreId);
  }
  // 等到预算用完还读不到身份时按未登录处理：该让用户重新登录，而不是说成串店。
  return status === "loading" ? "needs_login" : status;
}

function normalizeExternalStores(value: unknown): Array<{ externalStoreId: string; name: string }> {
  const data = record(value).data;
  const items = Array.isArray(data)
    ? data
    : Array.isArray(record(data).items)
      ? record(data).items as unknown[]
      : [];
  return items.flatMap((item) => {
    const candidate = record(item);
    const externalStoreId = stringValue(candidate.externalStoreId) ??
      stringValue(candidate.storeId) ?? stringValue(candidate.store_id) ?? stringValue(candidate.id);
    const name = stringValue(candidate.name) ?? stringValue(candidate.storeName) ??
      stringValue(candidate.store_name);
    return externalStoreId && name ? [{ externalStoreId, name }] : [];
  });
}

async function waitForExpectedStore(
  runner: ZiniaoCommandRunner,
  externalStoreId: string,
  platformStoreId: string,
  waitMs: number,
  pollIntervalMs: number,
  retry: { attempts: number; intervalMs: number },
  url: string,
): Promise<"connected" | "needs_login" | "store_mismatch"> {
  const deadline = Date.now() + Math.max(0, waitMs);
  let attempts = 1;
  let status = await readExpectedStoreStatus(runner, externalStoreId, platformStoreId);
  while (status !== "connected" && Date.now() < deadline) {
    // 读到别的店铺号说明会话确实串店了，不必等到超时。
    if (status === "store_mismatch") break;
    if (status === "load_failed") {
      if (attempts >= retry.attempts) break;
      attempts += 1;
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, retry.intervalMs)));
      await runner.run([
        "page", "visit", "--store-id", externalStoreId,
        "--url", url, "--wait-until", "domcontentloaded",
      ]);
    } else {
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, pollIntervalMs)));
    }
    status = await readExpectedStoreStatus(runner, externalStoreId, platformStoreId);
  }
  if (status === "load_failed") throw storeProxyUnavailable(attempts);
  // 等满整个登录预算仍读不到店铺号，按未登录返回，让调用方提示重新连接。
  return status === "loading" ? "needs_login" : status;
}

type ExpectedStoreStatus = "connected" | "needs_login" | "store_mismatch" | "load_failed" | "loading";

function storeProxyUnavailable(attempts: number) {
  return new StoreRequestError(
    "store_proxy_unavailable",
    `店铺代理暂时不可用：连续 ${attempts} 次无法打开卖家中心页面。请检查该店铺的代理或稍后重试。`,
    409,
  );
}

async function readExpectedStoreStatus(
  runner: ZiniaoCommandRunner,
  externalStoreId: string,
  platformStoreId: string,
): Promise<ExpectedStoreStatus> {
  const response = await runner.run([
    "page", "exec", "--store-id", externalStoreId,
    "--script", browserTargetIdentityScript(),
  ]);
  const rawResult = findStringProperty(response, "result");
  let page: { url?: string; bodyText?: string } = {};
  try { page = rawResult ? JSON.parse(rawResult) as typeof page : {}; }
  catch { return "needs_login"; }
  let hostname = "";
  try { hostname = new URL(page.url ?? "about:blank").hostname; }
  catch { return "needs_login"; }
  // 代理连不上时页面停在 chrome-error，这不是登录问题。
  if (hostname === "chromewebdata" ||
    /ERR_[A-Z_]+|This site can’t be reached|This site can't be reached|无法访问此网站/i.test(page.bodyText ?? "")) {
    return "load_failed";
  }
  if (/验证码|安全验证|人机验证|风控|异常访问|captcha|risk control|access denied/i.test(page.bodyText ?? "")) {
    return "needs_login";
  }
  if (/扫码登录|账号登录|忘记密码|请登录/.test(page.bodyText ?? "")) return "needs_login";
  // 卖家后台可能运行在 sellerhub.shein.com 或 sso.geiwohuo.com 等域名下，
  // 登录态以"页面是否显示目标店铺 ID"为准，不能只看域名。
  if ((page.bodyText ?? "").includes(platformStoreId)) return "connected";
  // 窗口刚打开或后台在路由切换时，店铺号还没渲染出来。这时候不能断定是别的店铺，
  // 只有确实读到另一个店铺号才算串店；读不到任何店铺号按 loading 处理，交给调用方等待。
  const visibleStoreId = /\bG[A-Z]\d{4,}\b/.exec(page.bodyText ?? "")?.[0];
  if (visibleStoreId) return "store_mismatch";
  const onSellerHub = sheinSellerOrigins.some((origin) => hostname === origin || hostname.endsWith(`.${origin}`))
    || hostname.endsWith(".sheincorp.cn");
  if (onSellerHub) return "loading";
  return "needs_login";
}

/**
 * 找一张已登录卖家中心的页面来发接口请求：窗口本来就在后台页面时直接复用，
 * 否则打开店铺窗口并显式导航一次，同一店铺后续请求都复用这张页面。
 */
async function openRulesSession(
  runner: ZiniaoCommandRunner,
  ownedSessions: Map<string, ZiniaoSessionMode>,
  input: StoreBrowserInput,
  identityWaitMs: number,
  pollIntervalMs: number,
): Promise<string> {
  const externalStoreId = requireExternalStoreId(input);
  let status: ExpectedStoreStatus = "needs_login";
  try {
    status = await readExpectedStoreStatus(runner, externalStoreId, input.platformStoreId);
  } catch { status = "needs_login"; }
  if (status === "connected") return externalStoreId;
  if (status === "store_mismatch") {
    throw new StoreRequestError(
      "store_connection_required",
      "The open SHEIN session belongs to a different store.",
      409,
    );
  }
  const session = await openManagedSession(
    runner, ownedSessions, input, sheinSellerHomeUrl, identityWaitMs, pollIntervalMs,
  );
  if (!session.ok) {
    throw new StoreRequestError("store_connection_required", session.result.reason, 409);
  }
  await runner.run([
    "page", "visit", "--store-id", session.externalStoreId,
    "--url", sheinPublishingUrl,
    "--wait-until", "domcontentloaded", "--timeout", "30000",
  ]);
  await rediscoverStoreTarget(runner, session.externalStoreId, input.platformStoreId);
  return session.externalStoreId;
}

async function rediscoverStoreTarget(
  runner: ZiniaoCommandRunner,
  externalStoreId: string,
  platformStoreId: string,
): Promise<void> {
  const status = await readExpectedStoreStatus(runner, externalStoreId, platformStoreId);
  if (status === "connected") return;
  if (status === "store_mismatch") {
    throw targetIdentityError(
      `The rediscovered browser target does not belong to platform store ${platformStoreId}.`,
      { externalStoreId, platformStoreId },
      { externalStoreId },
    );
  }
  throw new StoreRequestError(
    "store_connection_required",
    "The SHEIN store session could not be revalidated after navigation.",
    409,
  );
}

/**
 * 一次读取发布页状态：是否已经在编辑器页、是否停在分类面板。
 * 分开成两次 page exec 会多花一次往返，也会让卖家中心的交接地址在中途被重新导航。
 */
async function readPublishingPageState(
  runner: ZiniaoCommandRunner,
  externalStoreId: string,
  platformStoreId: string,
): Promise<{ onEditor: boolean; onCategory: boolean }> {
  try {
    const response = await runner.run([
      "page", "exec", "--store-id", externalStoreId,
      "--script", "JSON.stringify({url:location.href,bodyText:document.body?.innerText||'',picker:!!document.querySelector('[class*=\"panel_child_item_\"]')})",
    ]);
    const rawResult = findStringProperty(response, "result");
    const page = rawResult
      ? JSON.parse(rawResult) as { url?: unknown; bodyText?: unknown; picker?: unknown }
      : {};
    const url = typeof page.url === "string" ? page.url : "";
    const bodyText = typeof page.bodyText === "string" ? page.bodyText : "";
    return {
      onEditor: url.startsWith("https://sellerhub.shein.com/")
        && url.includes("/spmp/commoditiesInfo")
        && bodyText.includes(platformStoreId)
        && /已选分类/.test(bodyText),
      onCategory: page.picker === true && /已选分类|手动选择分类/.test(bodyText),
    };
  } catch {
    return { onEditor: false, onCategory: false };
  }
}

async function isMatchingPublicationPage(
  runner: ZiniaoCommandRunner,
  externalStoreId: string,
  platformStoreId: string,
): Promise<boolean> {
  try {
    const response = await runner.run([
      "page", "exec", "--store-id", externalStoreId,
      "--script", browserTargetIdentityScript(),
    ]);
    const rawResult = findStringProperty(response, "result");
    const page = rawResult ? JSON.parse(rawResult) as { url?: unknown; bodyText?: unknown } : {};
    const url = typeof page.url === "string" ? page.url : "";
    const bodyText = typeof page.bodyText === "string" ? page.bodyText : "";
    return url.startsWith("https://sellerhub.shein.com/")
      && url.includes("/spmp/commoditiesInfo")
      && bodyText.includes(platformStoreId)
      && /已选分类/.test(bodyText);
  } catch {
    return false;
  }
}

function publishingPageScript(platformStoreId: string, title: string): string {
  return `(() => { const text = ${JSON.stringify(`店铺 ${platformStoreId}：请发布商品「${title}」`)}; const byText = (value) => [...document.querySelectorAll('a,button,span,div')].find((node) => node.textContent?.trim() === value); byText('商品')?.click(); setTimeout(() => byText('商品发布')?.click(), 300); document.getElementById('commerce-assistant-publishing-notice')?.remove(); const notice = document.createElement('div'); notice.id = 'commerce-assistant-publishing-notice'; notice.textContent = text; Object.assign(notice.style, {position:'fixed',zIndex:'2147483647',top:'16px',left:'50%',transform:'translateX(-50%)',padding:'12px 20px',borderRadius:'999px',background:'#351b35',color:'white',fontSize:'14px'}); document.body.append(notice); return true; })()`;
}

/**
 * 「发布页分类面板 → 末级类目 → 编辑器」的共用脚本片段。
 * 读规则和填表都要先站在这张编辑页上，所以两处共用同一条实测可用的路径。
 * 单次 page exec 有约 30 秒上限，所有等待都收敛到脚本预算内。
 */
function publishingPagePrelude(): string {
  return `
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const visible = (element) => !!element && !!(element.offsetWidth || element.offsetHeight || element.getClientRects().length);
    const byText = (value, root = document) => [...root.querySelectorAll('a,button,span,div')]
      .find((node) => visible(node) && node.textContent?.trim() === value);
    // ZClaw Bridge 对单次 page exec 有约 30 秒上限，超时只会得到误导性的连接错误。
    // 所有等待都收敛到脚本预算内，到点就返回 retryAfterRefresh，交给调用方刷新后重跑。
    const scriptDeadline = Date.now() + 20000;
    const waitFor = async (predicate, timeout = 30000) => {
      const deadline = Math.min(Date.now() + timeout, scriptDeadline);
      let value;
      while (!(value = predicate()) && Date.now() < deadline) await wait(250);
      return value;
    };
    const pickerNode = () => document.querySelector('[class*="panel_child_item_"]');
    const attributeForm = () => document.querySelector('[data-field-path^="attr:"]');
    const selectedLabels = () => {
      const matched = /已选分类\\s*([^\\n]+?)\\s*修改分类/.exec(document.body?.innerText || '');
      return matched ? matched[1].trim() : null;
    };
    // 面板没渲染时不在页面内跳转：由调用方用 page visit 重新导航，
    // 这样离开未保存表单时的浏览器确认框会被 CLI 自动接受。
    const pickerReady = () => !!pickerNode();

    const idOf = (item) => item?.category_id ?? item?.categoryId ?? item?.id;
    const nameOf = (item) => item?.category_name ?? item?.categoryName ?? item?.name ?? item?.label;
    const childrenOf = (item) => {
      for (const key of ['children', 'childList', 'child_list', 'childCategoryList', 'subCategories']) {
        if (Array.isArray(item?.[key]) && item[key].length) return item[key];
      }
      return [];
    };
    const findCategoryPath = (items, parentIds, parentLabels) => {
      if (!Array.isArray(items)) return null;
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const rawId = idOf(item);
        if (rawId == null) continue;
        const ids = parentIds.concat(String(rawId));
        const labels = parentLabels.concat(String(nameOf(item) ?? '').trim());
        if (String(rawId) === categoryId) return { ids: ids, labels: labels };
        const found = findCategoryPath(childrenOf(item), ids, labels);
        if (found) return found;
      }
      return null;
    };
    let target = null;
    const scanTarget = () => {
      if (target) return target;
      let scanned = 0;
      const visited = new WeakSet();
      const inspect = (value, depth) => {
        if (target || !value || typeof value !== 'object' || depth > 9 ||
          scanned > 150000 || visited.has(value)) return;
        visited.add(value);
        scanned += 1;
        if (Array.isArray(value)) {
          target = findCategoryPath(value, [], []);
          if (target) return;
          for (const child of value) inspect(child, depth + 1);
          return;
        }
        if (value.keygen === 'category_id' && Array.isArray(value.data)) {
          target = findCategoryPath(value.data, [], []);
          if (target) return;
        }
        for (const key of Object.keys(value)) {
          if (['_owner', 'return', 'child', 'sibling', 'stateNode', 'ref', 'alternate'].includes(key)) continue;
          inspect(value[key], depth + 1);
        }
      };
      const panelRoots = [...document.querySelectorAll(
        '[class*="panelWrapper"],[class*="panel_"],[class*="itemContent"],[class*="category"]',
      )].slice(0, 60);
      for (const element of panelRoots) {
        if (target) break;
        for (const key of Object.keys(element)) {
          if (!key.startsWith('__reactFiber$') && !key.startsWith('__reactProps$')) continue;
          let fiber = element[key];
          for (let depth = 0; fiber && depth < 20 && !target; depth += 1, fiber = fiber.return) {
            inspect(fiber.memoizedProps, 0);
            inspect(fiber.memoizedState, 0);
          }
        }
      }
      target ||= document.querySelector('[class~="panel_child_item_' + CSS.escape(categoryId) + '"]')
        ? { ids: [categoryId], labels: [] } : null;
      return target;
    };
    scanTarget();

    // 逐级点开分类面板；某一级没有渲染出来就返回 false，交给调用方刷新重试。
    const clickCategoryPath = async (path) => {
      for (const id of path) {
        const node = await waitFor(() => document.querySelector(
          '[class~="panel_child_item_' + CSS.escape(id) + '"]',
        ), 6000);
        if (!node) return false;
        node.click();
        await wait(400);
      }
      return path.length > 0;
    };
    const selectionMatches = () => {
      const shown = selectedLabels();
      if (!shown || !target || !target.labels.length) return false;
      const shownLabels = shown.split('>').map((label) => label.trim()).filter(Boolean);
      return shownLabels.length === target.labels.length
        && shownLabels.every((label, index) =>
          !!label && !!target.labels[index] && label.includes(target.labels[index]));
    };

    // 分步向导的第一屏是分类面板：选到末级类目并点「确认，下一步」之后才是编辑页。
    const enterEditor = async () => {
      if (!await waitFor(pickerReady, 30000)) return { ok: false, reason: 'category-picker-missing' };
      target = null;
      scanTarget();
      let clicked = target ? await clickCategoryPath(target.ids) : false;
      if (!clicked) {
        // 子类没有渲染出来时，先点别的类目再点回来，强制刷新选中的分类子项。
        // 之前选过的末级类目会让一级类目保持选中态，再点它不会展开子类，所以要避开它。
        const activeId = target?.ids?.[0];
        const other = [...document.querySelectorAll('[class*="panel_child_item_"]')]
          .find((element) => visible(element)
            && (!activeId || !element.classList.contains('panel_child_item_' + activeId)));
        if (other) {
          other.click();
          await wait(600);
          clicked = target ? await clickCategoryPath(target.ids) : false;
        }
      }
      if (!clicked) return { ok: false, reason: 'category-not-selected' };
      const next = await waitFor(() => byText('确认，下一步'), 8000);
      next?.click();
      if (next) {
        await waitFor(() => location.href.includes('/spmp/commoditiesInfo') && attributeForm());
      }
      return { ok: true };
    };
  `;
}

/** 只做导航：把店铺窗口带到目标末级类目的编辑页，并回报沿途的失败点。 */
export function enterCategoryEditorScript(categoryId: string): string {
  return `(async () => {
    const categoryId = ${JSON.stringify(categoryId)};
    ${publishingPagePrelude()}
    // 卖家中心登录态还在、但 sellerhub 的 SSO 会话过期时，直接访问发布页会停在登录页。
    // 这时候等分类面板没有意义，直接把"需要重新登录"报回给调用方。
    if (/账号登录|扫码登录|忘记密码/.test(document.body?.innerText || '')) {
      return JSON.stringify({ ok: false, reason: 'store-login-required', url: location.href });
    }
    const entered = await enterEditor();
    return JSON.stringify({
      ...entered,
      url: location.href,
      hasAttributeForm: !!attributeForm(),
      hasSpecInfo: !!document.querySelector('#spec_info'),
    });
  })()`;
}

export function readRulesScript(categoryId: string, navigateToPublishing = true): string {
  return `(async () => {
    const categoryId = ${JSON.stringify(categoryId)};
    const navigateToPublishing = ${JSON.stringify(navigateToPublishing)};
    ${publishingPagePrelude()}

    if (navigateToPublishing || !(selectionMatches() && attributeForm())) {
      const entered = await enterEditor();
      // 分类面板始终没渲染或选不中：交给调用方刷新页面后再跑一次脚本。
      if (!entered.ok) {
        return JSON.stringify({ ok: false, retryAfterRefresh: true, categories: [], fields: [] });
      }
    }
    const pageText = document.body?.innerText || '';

    // The project deliberately uses SHEIN's single-input legacy English title.
    const switchToLegacy = byText('切回旧版标题');
    if (switchToLegacy) {
      switchToLegacy.click();
      await wait(150);
      const dialog = [...document.querySelectorAll('[role="dialog"],[class*="dialog"],[class*="modal"]')]
        .find(visible);
      (byText('确定', dialog || document) || byText('确认', dialog || document))?.click();
      await wait(500);
    }
    const titleArea = document.querySelector('.main_name') || document;
    const titleInput = [...titleArea.querySelectorAll('input')]
      .find((element) => /150/.test(element.getAttribute('placeholder') || '') || element.maxLength === 150);
    const title = {
      mode: byText('切换新版标题', titleArea) && titleInput ? 'legacy' : 'structured',
      language: 'en',
      ...(titleInput ? { maxLength: titleInput.maxLength > 0 ? titleInput.maxLength : 150 } : {}),
    };

    const selectedPath = /已选分类\\s*([^\\n]+(?:>[^\\n]+)+)\\s*修改分类/.exec(pageText)?.[1]?.trim();
    const categoryNodes = [...document.querySelectorAll('[data-category-id]')];
    const categories = categoryNodes.map((node) => ({
      id: node.getAttribute('data-category-id'),
      label: (node.textContent || '').trim(),
    })).filter((item) => item.id && item.label);
    if (!categories.some((item) => item.id === categoryId) && selectedPath) {
      const labels = selectedPath.split('>').map((label) => label.trim()).filter(Boolean);
      categories.push({
        id: categoryId,
        label: selectedPath,
        path: labels.map((label, index) => ({
          ...(index === labels.length - 1 ? { id: categoryId } : {}),
          label,
        })),
      });
    }

    const businessRecords = (scope, maximumFiberDepth = 12) => {
      const records = [];
      const visited = new WeakSet();
      const inspect = (value, depth) => {
        if (!value || typeof value !== 'object' || visited.has(value) || depth > 6) return;
        visited.add(value);
        if (Array.isArray(value)) {
          for (const child of value) inspect(child, depth + 1);
          return;
        }
        if ((value.attribute_id != null && value.attribute_name) ||
          (value.attribute_value_id != null && value.attribute_value)) records.push(value);
        for (const key of Object.keys(value)) {
          if (key === '_owner' || key === 'return' || key === 'child' || key === 'sibling' || key === 'stateNode') continue;
          const child = value[key];
          if (child && typeof child === 'object' &&
            (depth < 2 || /^(data|value|Vvalue|props|children|memoizedProps|memoizedState|attribute_)/.test(key))) {
            inspect(child, depth + 1);
          }
        }
      };
      for (const element of [scope, ...scope.querySelectorAll('*')]) {
        for (const key of Object.keys(element)) {
          if (!key.startsWith('__reactFiber$') && !key.startsWith('__reactProps$')) continue;
          let fiber = element[key];
          for (let depth = 0; fiber && depth < maximumFiberDepth; depth += 1, fiber = fiber.return) {
            inspect(fiber.memoizedProps || fiber, 0);
            inspect(fiber.memoizedState, 0);
          }
        }
      }
      return records;
    };
    const optionsFrom = (scopes, maximumFiberDepth = 12) => {
      const records = scopes.flatMap((scope) => businessRecords(scope, maximumFiberDepth));
      const groups = new Map(records.flatMap((item) => item.group_id != null &&
        Array.isArray(item.attribute_value_info_list)
        ? [[String(item.group_id), String(item.group_name || item.group_default_name || '')]] : []));
      const options = new Map();
      for (const item of records) {
        if (item.attribute_value_id == null || !item.attribute_value ||
          (item.group_id != null && Array.isArray(item.attribute_value_info_list))) continue;
        const id = String(item.attribute_value_id);
        if (options.has(id)) continue;
        const candidateGroupId = item.parent_group_id != null ? String(item.parent_group_id) : undefined;
        const groupId = candidateGroupId && groups.has(candidateGroupId) ? candidateGroupId : undefined;
        options.set(id, {
          id,
          label: String(item.attribute_value),
          ...(item.attribute_value_en ? { labelEn: String(item.attribute_value_en) } : {}),
          ...(groupId ? { groupId, ...(groups.get(groupId) ? { groupLabel: groups.get(groupId) } : {}) } : {}),
        });
      }
      return [...options.values()];
    };

    const attributeContent = document.querySelector('[class*="productAttributeContent"]');
    let requirement = 'optional';
    const fields = [];
    for (const child of attributeContent ? [...attributeContent.children] : []) {
      const groupText = (child.innerText || '').trim();
      if (child.matches('[class*="attrGroupTitle"]')) {
        if (/必填|required/i.test(groupText)) requirement = 'required';
        else if (/重要|important/i.test(groupText)) requirement = 'recommended';
        continue;
      }
      if (!child.matches('[data-attr-type="product"]')) continue;
      const item = child.querySelector('[class*="productAttrItem"]');
      if (!item) continue;
      if (item.classList.contains('collapsedControlAttr')) requirement = 'optional';
      const fieldPath = child.querySelector('[data-field-path^="attr:"]')?.getAttribute('data-field-path');
      const id = /^attr:(.+)$/.exec(fieldPath || '')?.[1];
      const labelNode = [...child.querySelectorAll('span')]
        .find((node) => /productAttrLabel--/.test(node.className));
      const labelEn = child.querySelector('[class*="attrValRenderItemEnText"]')?.textContent?.trim();
      const labelClone = labelNode?.cloneNode(true);
      labelClone?.querySelector?.('[class*="attrValRenderItemEnText"]')?.remove();
      const directLabel = [...(labelNode?.childNodes || [])]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent?.trim()).filter(Boolean).join(' ');
      const label = directLabel || labelClone?.textContent?.trim();
      if (!id || !label) continue;
      // Product option data is attached to the field's own select. Walking farther
      // reaches the shared form and would mix options from unrelated attributes.
      const options = optionsFrom([child], 3);
      const input = child.querySelector('input,textarea,select');
      const control = options.length || child.querySelector('.merchant-ui-select,.so-select,select') ? 'select'
          : input?.tagName === 'TEXTAREA' ? 'textarea'
            : input?.type === 'number' ? 'number' : 'text';
      const constraints = {
        ...(input?.minLength >= 0 ? { minLength: input.minLength } : {}),
        ...(input?.maxLength >= 0 ? { maxLength: input.maxLength } : {}),
      };
      fields.push({
        id,
        label,
        ...(labelEn ? { labelEn } : {}),
        control,
        required: requirement === 'required' || item.classList.contains('soui-form-item-wrapper-required'),
        requirement: item.classList.contains('soui-form-item-wrapper-required') ? 'required' : requirement,
        ...(options.length ? {
          options: options.map((option) => option.id),
          optionLabels: Object.fromEntries(options.map((option) => [option.id,
            option.labelEn ? option.label + ' / ' + option.labelEn : option.label])),
        } : {}),
        ...(Object.keys(constraints).length ? { constraints } : {}),
      });
    }

    const ensureSizeAxis = async () => {
      if ([...document.querySelectorAll('#spec_info .other_spec_name')]
        .some((node) => /尺寸|size/i.test(node.innerText || ''))) return;
      const add = byText('添加规格类型', document.querySelector('#spec_info') || document);
      if (!add) return;
      add.click();
      await wait(300);
      const other = [...document.querySelectorAll('#spec_info .other_spec_name')].at(-1);
      const select = other?.querySelector('.so-select-inner');
      if (!select) return;
      select.click();
      await wait(150);
      const option = [...document.querySelectorAll('li,[class*="select-option"],[class*="select_item"],div')]
        .filter(visible)
        .find((node) => /^(尺寸|尺寸\\s*Size|Size)$/.test((node.textContent || '').trim()));
      option?.click();
      if (option) await wait(300);
    };
    await ensureSizeAxis();

    const selectNodes = [...document.querySelectorAll('#spec_info .so-select')];
    const axisNodes = selectNodes.filter((node) => /specAttrSelect/.test(node.className));
    const variantAxes = axisNodes.flatMap((axisNode) => {
      const start = selectNodes.indexOf(axisNode);
      const end = selectNodes.findIndex((node, index) => index > start && /specAttrSelect/.test(node.className));
      const valueScopes = selectNodes.slice(start + 1, end < 0 ? selectNodes.length : end);
      const axisRecords = businessRecords(axisNode).filter((item) => item.attribute_id != null && item.attribute_name);
      const shown = (axisNode.innerText || '').trim();
      const selected = axisRecords.find((item) => shown.includes(String(item.attribute_name))) || axisRecords[0];
      if (!selected) return [];
      const role = axisNode.closest('.main_spec_name') ? 'main' : 'other';
      return [{
        id: String(selected.attribute_id),
        label: String(selected.attribute_name),
        ...(selected.attribute_name_en ? { labelEn: String(selected.attribute_name_en) } : {}),
        role,
        requirement: /重要|important/i.test(shown) ? 'recommended' : 'optional',
        supportsImages: role === 'main',
        options: optionsFrom(valueScopes),
      }];
    });
    const dimensions = /(\\d{3,5})\\s*[x×*]\\s*(\\d{3,5})\\s*(?:px|像素)?/i.exec(pageText);
    const maximumCount = /(?:最多|不超过|max(?:imum)?)\\s*(\\d{1,2})\\s*(?:张|幅|个|images?)/i.exec(pageText)?.[1];
    const media = { ...(dimensions ? { minimumWidth: Number(dimensions[1]), minimumHeight: Number(dimensions[2]) } : {}), ...(maximumCount ? { maximumCount: Number(maximumCount) } : {}) };
    const variantAxisLimit = /最多添加\\s*(\\d+)\\s*个销售属性/.exec(pageText)?.[1];
    return JSON.stringify({
      ok: fields.length > 0 && categories.length > 0,
      title,
      categories,
      fields,
      variantAxes,
      ...(variantAxisLimit ? { variantAxisLimit: Number(variantAxisLimit) } : {}),
      ...(Object.keys(media).length ? { media } : {}),
    });
  })()`;
}

/**
 * 类目属性字段方案直接来自发布页自己的模板接口：
 * POST /spmp-api-prefix/spmp/basic/query_attribute_templates { category_id }
 * 一次请求就能拿到全部属性、选项和必填状态，不需要逐级点分类面板。
 * 必填判定：attribute_status=3；有填写说明的记为重要，其余为普通。
 */
export function readAttributeTemplatesScript(categoryId: string, categoryLabel: string): string {
  return `(async () => {
    const categoryId = ${JSON.stringify(categoryId)};
    const numericId = Number(categoryId);
    const response = await fetch('/spmp-api-prefix/spmp/basic/query_attribute_templates', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        category_id: Number.isFinite(numericId) ? numericId : categoryId,
        spu_name: null,
      }),
    });
    let payload = null;
    try { payload = await response.json(); } catch (error) { void error; }
    if (!response.ok || !payload || String(payload.code) !== '0') {
      return JSON.stringify({
        ok: false,
        httpStatus: response.status,
        code: payload ? String(payload.code) : 'invalid-response',
        categories: [],
        fields: [],
      });
    }
    const group = (payload.info && payload.info.data ? payload.info.data[0] : null) || {};
    const infos = Array.isArray(group.attribute_infos) ? group.attribute_infos : [];
    const fields = [];
    const variantAxes = [];
    for (const info of infos) {
      const id = info && info.attribute_id != null ? String(info.attribute_id) : '';
      const label = info && info.attribute_name ? String(info.attribute_name).trim() : '';
      if (!id || !label) continue;
      const labelEn = info.attribute_name_en ? String(info.attribute_name_en).trim() : '';
      const values = Array.isArray(info.attribute_value_info_list) ? info.attribute_value_info_list : [];
      const options = values.flatMap((value) => {
        if (!value || value.attribute_value_id == null || !value.attribute_value) return [];
        const groups = Array.isArray(value.attribute_value_group_list) ? value.attribute_value_group_list : [];
        const group0 = groups[0];
        return [{
          id: String(value.attribute_value_id),
          label: String(value.attribute_value),
          ...(value.attribute_value_en ? { labelEn: String(value.attribute_value_en) } : {}),
          ...(group0 && group0.id != null
            ? { groupId: String(group0.id), groupLabel: String(group0.name || group0.multi_name || '') }
            : {}),
        }];
      });
      const requirement = Number(info.attribute_status) === 3
        ? 'required'
        : (info.attribute_doc ? 'recommended' : 'optional');
      // attribute_mode=2 / attribute_type=1 就是颜色、尺寸这类销售属性。
      if (Number(info.attribute_mode) === 2 || Number(info.attribute_type) === 1) {
        variantAxes.push({
          id, label,
          ...(labelEn ? { labelEn } : {}),
          requirement,
          options,
        });
        continue;
      }
      const hasOptions = options.length > 0;
      fields.push({
        id, label,
        ...(labelEn ? { labelEn } : {}),
        control: hasOptions ? 'select' : (Number(info.attribute_type) === 2 ? 'number' : 'text'),
        required: requirement === 'required',
        requirement,
        ...(hasOptions ? {
          options: options.map((option) => option.id),
          optionLabels: Object.fromEntries(options.map((option) =>
            [option.id, option.labelEn && option.labelEn !== option.label
              ? option.label + ' / ' + option.labelEn
              : option.label])),
        } : {}),
      });
    }
    return JSON.stringify({
      ok: fields.length > 0,
      title: { mode: 'structured', language: 'en' },
      categories: [{
        id: categoryId,
        label: ${JSON.stringify(categoryLabel)},
        path: [{ id: categoryId, label: ${JSON.stringify(categoryLabel)} }],
      }],
      fields,
      // 颜色是主销售属性（决定图片归属），排在最前面；尺寸等作为其他属性。
      variantAxes: variantAxes.slice().sort((left, right) => {
        const rank = (axis) => /颜色|color/i.test(axis.label) ? 0 : 1;
        return rank(left) - rank(right);
      }).map((axis, index) => ({
        ...axis,
        role: index === 0 ? 'main' : 'other',
        supportsImages: index === 0,
      })),
    });
  })()`;
}

/**
 * 发布页默认可能是新版结构化标题，而草稿保存的是旧版单一输入框，填写前先切回旧版。
 * 开关是自定义控件，DOM `.click()` 不触发，必须用可信鼠标点击；
 * 确认弹窗里的「确定」用页面脚本点击即可。
 */
async function switchToLegacyTitle(runner: ZiniaoCommandRunner, storeId: string): Promise<void> {
  const state = readJsonResult(await runner.run([
    "page", "exec", "--store-id", storeId, "--script", markLegacyTitleSwitchScript(),
  ]));
  if (!readBoolean(state, "needsSwitch")) return;
  try {
    await runner.run([
      "page", "click", "--store-id", storeId,
      "--selector", "[data-commerce-assistant-legacy-title]",
    ]);
  } catch {
    // 页面可能已经切换过或在点击前重渲染；下面的回读脚本会给出最终状态。
  }
  await runner.run([
    "page", "exec", "--store-id", storeId, "--script", confirmLegacyTitleSwitchScript(),
  ]);
}

function markLegacyTitleSwitchScript(): string {
  return `(() => {
    const visible = (element) => !!(element && (element.offsetWidth || element.offsetHeight || element.getClientRects().length));
    const switchLabel = () => [...document.querySelectorAll('span')].find((node) =>
      visible(node) && (node.textContent || '').trim() === '切回旧版标题');
    document.querySelectorAll('[data-commerce-assistant-legacy-title]')
      .forEach((element) => element.removeAttribute('data-commerce-assistant-legacy-title'));
    if (!switchLabel()) return JSON.stringify({ needsSwitch: false });
    const label = document.querySelector('.main_name label.so-checkinput-switch');
    if (!label) return JSON.stringify({ needsSwitch: false });
    label.setAttribute('data-commerce-assistant-legacy-title', 'true');
    return JSON.stringify({ needsSwitch: true });
  })()`;
}

/**
 * 发布页是分步向导（基础信息 / 属性信息 / 规格信息 / 媒体信息 / 供应及销售信息 / 其他信息），
 * 每个区域在自己的标签页里。填任一区域前必须先切到对应标签页，否则控件不在当前视图内。
 */
function markStepTabScript(label: string): string {
  return `(() => {
    document.querySelectorAll('[data-commerce-assistant-tab]')
      .forEach((element) => element.removeAttribute('data-commerce-assistant-tab'));
    const tab = [...document.querySelectorAll('.soui-tabs-tab')]
      .find((node) => (node.textContent || '').trim() === ${JSON.stringify(label)});
    if (!tab) return JSON.stringify({ found: false });
    // 激活中的标签页是蓝色加粗，用它判断是否已经在本步骤。
    const active = getComputedStyle(tab).color === 'rgb(25, 122, 250)';
    if (active) return JSON.stringify({ found: true, active: true });
    const rect = tab.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    (hit && tab.contains(hit) ? hit : tab).setAttribute('data-commerce-assistant-tab', 'true');
    return JSON.stringify({ found: true, active: false });
  })()`;
}

async function activateStepTab(
  runner: ZiniaoCommandRunner,
  storeId: string,
  label: string,
): Promise<boolean> {
  const state = readJsonResult(await runner.run([
    "page", "exec", "--store-id", storeId, "--script", markStepTabScript(label),
  ]));
  if (!readBoolean(state, "found")) return false;
  if (readBoolean(state, "active")) return true;
  try {
    await runner.run([
      "page", "click", "--store-id", storeId,
      "--selector", "[data-commerce-assistant-tab]",
    ]);
  } catch {
    return false;
  }
  return true;
}

/**
 * 打开目标类目的发布编辑页。填表和属性选择都在这张页面上进行，
 * 所以先把页面导航稳定下来，后续步骤不再依赖脚本内部点击导航。
/** 标记一个动态属性字段的下拉控件；打开下拉必须用可信鼠标点击，页面脚本点击无效。 */
function markAttributeFieldScript(fieldId: string): string {
  return `(async () => {
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    document.querySelectorAll('[data-commerce-assistant-attribute]')
      .forEach((element) => element.removeAttribute('data-commerce-assistant-attribute'));
    const container = document.querySelector('[data-field-path="attr:' + CSS.escape(${JSON.stringify(fieldId)}) + '"]');
    const select = container ? container.querySelector('.soui-select') : null;
    if (!select) return JSON.stringify({ found: false });
    // 属性区在页面下方，滚进视口后才能做可信鼠标点击。
    select.scrollIntoView({ block: 'center', inline: 'nearest' });
    await wait(400);
    // 底部有固定操作栏，控件可能正好落在它下面；滚动到真正能命中控件的位置再标记。
    let clickable = null;
    for (let attempt = 0; attempt < 6 && !clickable; attempt += 1) {
      const rect = select.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      if (hit && (hit === select || select.contains(hit))) clickable = hit;
      else { window.scrollBy(0, -140); await wait(250); }
    }
    if (!clickable) return JSON.stringify({ found: false, reason: 'not-hittable' });
    clickable.setAttribute('data-commerce-assistant-attribute', 'true');
    const box = select.getBoundingClientRect();
    return JSON.stringify({ found: true, tag: clickable.tagName, y: Math.round(box.y) });
  })()`;
}

/**
 * 在下拉弹层里选中平台值。
 * 选项文本按平台值 ID 从组件自己的 data 里取（页面 li 上没有值 ID），
 * 弹层是虚拟列表，需要滚动加载才能渲染到目标项，最后用页面点击选中。
 */
/**
 * 解析目标平台值的标签，并标记下拉内的搜索输入框（SHEIN 的下拉支持输入筛选）。
 * 不再依赖滚动虚拟列表，筛选后候选只剩目标项，点击才准确。
 */
function prepareAttributeFilterScript(fieldId: string, valueId: string): string {
  return `(async () => {
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0/（）()]/g, '').toLowerCase();
    document.querySelectorAll('[data-commerce-assistant-input]')
      .forEach((element) => element.removeAttribute('data-commerce-assistant-input'));
    const container = document.querySelector('[data-field-path="attr:' + CSS.escape(${JSON.stringify(fieldId)}) + '"]');
    if (!container) return JSON.stringify({ state: 'missing-field' });
    const select = container.querySelector('.soui-select') || container;
    let label = '';
    let labelEn = '';
    const fiberKey = Object.keys(select).find((key) => key.startsWith('__reactFiber$'));
    let fiber = fiberKey ? select[fiberKey] : null;
    for (let depth = 0; fiber && depth < 8 && !label; depth += 1, fiber = fiber.return) {
      const props = fiber.memoizedProps;
      if (!props || !Array.isArray(props.data)) continue;
      const hit = props.data.find((item) =>
        String(item.attribute_value_id ?? item.value_id ?? item.id) === ${JSON.stringify(valueId)});
      if (hit) {
        label = String(hit.attribute_value ?? hit.label ?? hit.value ?? '');
        labelEn = String(hit.attribute_value_en ?? hit.label_en ?? hit.labelEn ?? '');
      }
    }
    if (!label) return JSON.stringify({ state: 'missing-option' });
    const input = container.querySelector('input');
    if (!input) return JSON.stringify({ state: 'missing-input', label });
    input.setAttribute('data-commerce-assistant-input', 'true');
    return JSON.stringify({ state: 'ready', label, labelEn, matches: normalize(label + labelEn) });
  })()` ;
}

/** 在筛选后的下拉里标记唯一匹配的选项（选项文本是「中文+英文」拼接）。 */
function markFilteredOptionScript(matches: string): string {
  return `(async () => {
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0/（）()]/g, '').toLowerCase();
    document.querySelectorAll('[data-commerce-assistant-option]')
      .forEach((element) => element.removeAttribute('data-commerce-assistant-option'));
    const list = [...document.querySelectorAll('.soui-select-picker-wrapper')]
      .find((element) => element.offsetWidth || element.offsetHeight);
    if (!list) return JSON.stringify({ state: 'popup-closed' });
    const options = [...list.querySelectorAll('li.soui-select-option')].filter((item) => item.offsetWidth || item.offsetHeight);
    const target = ${JSON.stringify(matches)};
    const option = options.find((item) => normalize(item.textContent) === target)
      ?? options.find((item) => normalize(item.textContent).startsWith(target))
      ?? (options.length === 1 ? options[0] : undefined);
    if (!option) return JSON.stringify({ state: 'no-match', count: options.length, texts: options.slice(0, 4).map((item) => item.textContent.trim()) });
    // 标记与点击必须在同一次页面调用里完成：分成两次调用时弹层会先自动关闭。
    option.click();
    await wait(600);
    return JSON.stringify({ state: 'clicked', text: option.textContent.trim().slice(0, 40) });
  })()`;
}

/** 回读字段显示文本，确认可信点击真的选中了目标平台值。 */
function confirmAttributeValueScript(fieldId: string, label: string): string {
  return `(() => {
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0/（）()]/g, '').toLowerCase();
    const container = document.querySelector('[data-field-path="attr:' + CSS.escape(${JSON.stringify(fieldId)}) + '"]');
    if (!container) return JSON.stringify({ ok: false });
    const text = normalize(container.innerText || '');
    return JSON.stringify({ ok: text.includes(normalize(${JSON.stringify(label)})) });
  })()`;
}

/** 用标签前两个字做筛选即可（整串有时筛不出候选），候选里再按完整文本精确匹配。 */
function filterText(label: string): string {
  return label.trim().slice(0, 2) || label.trim();
}

/** 可信点击会偶发落在重渲染中间态，失败时先让页面稳定再点一次。 */
async function clickAttributeControl(
  runner: ZiniaoCommandRunner,
  storeId: string,
  selector: string,
  settleFirst: boolean,
  recover?: () => Promise<boolean>,
): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (settleFirst || attempt > 0) {
      await runner.run([
        "page", "exec", "--store-id", storeId,
        "--script", "new Promise((resolve) => setTimeout(resolve, 700))",
      ]);
    }
    try {
      await runner.run(["page", "click", "--store-id", storeId, "--selector", selector]);
      return;
    } catch (error) {
      if (attempt !== 2) continue;
      // 重试都失败、且确实不可交互时，做一次有界的可见窗口恢复再点一次。
      if (recover && isElementNotInteractable(error) && await recover()) {
        await runner.run(["page", "click", "--store-id", storeId, "--selector", selector]);
        return;
      }
      throw error;
    }
  }
}

/** 依次写入动态属性：每个字段一次可信点击打开下拉，再用页面脚本滚动并选中目标值。 */
async function fillAttributeFields(
  runner: ZiniaoCommandRunner,
  storeId: string,
  fields: Array<{ fieldId: string; value: string }>,
  recover?: () => Promise<boolean>,
): Promise<string[]> {
  const mismatches: string[] = [];
  for (const { fieldId, value } of fields) {
    const marked = readJsonResult(await runner.run([
      "page", "exec", "--store-id", storeId, "--script", markAttributeFieldScript(fieldId),
    ]));
    if (!readBoolean(marked, "found")) {
      mismatches.push(`field:${fieldId}`);
      continue;
    }
    try {
      await clickAttributeControl(
        runner, storeId, "[data-commerce-assistant-attribute]", mismatches.length > 0, recover,
      );
    } catch {
      mismatches.push(`field:${fieldId}:open-failed`);
      continue;
    }
    const option = readJsonResult(await runner.run([
      "page", "exec", "--store-id", storeId, "--script", prepareAttributeFilterScript(fieldId, value),
    ]));
    if (option?.state !== "ready") {
      mismatches.push(`field:${fieldId}:${String(option?.state ?? "unknown")}`);
      continue;
    }
    // SHEIN 的下拉支持输入筛选：先输入标签，候选只剩目标项，再点击才不会打偏。
    try {
      await runner.run([
        "page", "input", "--store-id", storeId,
        "--selector", "[data-commerce-assistant-input]", "--text", filterText(String(option.label ?? "")),
        "--clear",
      ]);
    } catch {
      mismatches.push(`field:${fieldId}:filter-failed`);
      continue;
    }
    // 输入后弹层需要一点时间重算候选；等一拍再找，避免读到未筛选的旧列表。
    await runner.run([
      "page", "exec", "--store-id", storeId,
      "--script", "new Promise((resolve) => setTimeout(resolve, 700))",
    ]);
    const filtered = readJsonResult(await runner.run([
      "page", "exec", "--store-id", storeId,
      "--script", markFilteredOptionScript(String(option.matches ?? option.label ?? "")),
    ]));
    if (filtered?.state !== "clicked") {
      mismatches.push(`field:${fieldId}:${String(filtered?.state ?? "unknown")}`);
      continue;
    }

    const confirmed = readJsonResult(await runner.run([
      "page", "exec", "--store-id", storeId,
      "--script", confirmAttributeValueScript(fieldId, String(option.label ?? "")),
    ]));
    if (confirmed?.ok !== true) mismatches.push(`field:${fieldId}:mismatch`);
  }
  return mismatches;
}

function confirmLegacyTitleSwitchScript(): string {
  return `(async () => {
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const legacyTitleInput = () => document.querySelector('.main_name input[placeholder*="150"]');
    for (let attempt = 0; attempt < 20 && !legacyTitleInput(); attempt += 1) {
      const panel = document.querySelector('.so-modal-panel');
      const confirm = panel
        ? [...panel.querySelectorAll('button')].find((button) => (button.textContent || '').trim() === '确定')
        : null;
      confirm?.click();
      await wait(500);
    }
    return JSON.stringify({ legacyTitleReady: !!legacyTitleInput() });
  })()`;
}

function readEditorIdentityScript(): string {
  return `(() => JSON.stringify({
    revisionId: document.documentElement.dataset.commerceAssistantRevisionId || '',
    productCode: document.querySelector('input[name="supplier_code"]')?.value ||
      document.documentElement.dataset.commerceAssistantProductCode || ''
  }))()`;
}

function markEditorIdentityScript(revisionId: string, productCode: string): string {
  return `(() => {
    document.documentElement.dataset.commerceAssistantRevisionId = ${JSON.stringify(revisionId)};
    document.documentElement.dataset.commerceAssistantProductCode = ${JSON.stringify(productCode)};
    return JSON.stringify({ marked: true });
  })()`;
}

export function fillAndVerifyScript(
  categoryId: string,
  content: unknown,
  section?: "basic_information" | "variants" | "sales_package_data",
): string {
  const publication = record(content);
  const payload = {
    categoryId,
    title: stringValue(record(publication.title).value) ?? "",
    description: stringValue(record(publication.description).value) ?? "",
    productCode: stringValue(record(publication.productCode).value) ?? "",
    dynamicFields: publication.dynamicFields ?? {},
    defaults: publication.defaults ?? {},
    variantAxes: publication.variantAxes ?? [],
    skus: publication.skus ?? [],
    ...(section ? { section } : {}),
  };
  return `(async () => {
    const payload = ${JSON.stringify(payload)};
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const visible = (element) => !!(element.offsetWidth || element.offsetHeight || element.getClientRects().length);
    const normalize = (value) => String(value || '').trim().toLowerCase().replace(/\\s+/g, '');
    const labelOf = (element) => {
      const explicit = element.id ? document.querySelector('label[for="' + CSS.escape(element.id) + '"]') : null;
      return (explicit?.textContent || element.closest('label')?.textContent || element.getAttribute('aria-label') || element.getAttribute('placeholder') || '').trim();
    };
    const controls = [...document.querySelectorAll('input,textarea,select,[contenteditable="true"]')].filter(visible);
    const find = (keys) => controls.find((element) => keys.some((key) => {
      const candidates = [element.id, element.getAttribute('name'), element.getAttribute('data-field-id'), labelOf(element)];
      return candidates.some((candidate) => normalize(candidate).includes(normalize(key)));
    }));
    // 发布配置键到页面上控件名的对照；SHEIN 页面用中文标签，不能只按英文键查找。
    const defaultControlKeys = (id) => ({
      shipFrom: ['发货地', 'shipfrom', 'ship from'],
      warehouse: ['仓库', 'warehouse'],
      currency: ['币种', 'currency'],
      logisticsTemplate: ['物流模板', 'logistics'],
      serviceTemplate: ['服务模板', 'service template'],
    })[id] || [id];
    // 回读校验目标：值写进去之后统一再读一次页面，避免只验证输入动作已触发。
    const verificationTargets = [];
    const setValue = (element, value, mismatch) => {
      if (!element) return false;
      let expected = String(value);
      if (element.tagName === 'SELECT') {
        const option = [...element.options].find((candidate) => normalize(candidate.value) === normalize(value) || normalize(candidate.textContent) === normalize(value));
        if (!option) return false;
        element.value = option.value;
        expected = option.value;
      } else if (element.isContentEditable) element.textContent = String(value);
      else {
        const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value');
        descriptor?.set ? descriptor.set.call(element, String(value)) : (element.value = String(value));
      }
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
      const observed = element.isContentEditable ? element.textContent : element.value;
      const matched = normalize(observed) === normalize(expected);
      if (matched) verificationTargets.push({ element, expected, mismatch });
      return matched;
    };
    const mismatches = [];
    // SHEIN 发布页的标题/描述/货号都有稳定特征，直接按结构定位，不靠英文键名猜。
    const legacyTitleInput = document.querySelector('.main_name input[placeholder*="150"], .main_name input[maxlength="150"]');
    const descriptionInput = document.querySelector('textarea[placeholder*="5000"]');
    const productCodeInput = document.querySelector('input[name="supplier_code"]');
    if (!payload.section || payload.section === 'basic_information') {
      if (!payload.title || !setValue(legacyTitleInput, payload.title, 'title')) mismatches.push('title');
      if (!payload.description || !setValue(descriptionInput, payload.description, 'description')) mismatches.push('description');
      if (payload.productCode && !setValue(productCodeInput, payload.productCode, 'productCode')) mismatches.push('productCode');
    }
    // 动态属性由 fillAttributeFields 逐个打开平台下拉选中，这里不再按字段 ID 猜控件。
    if (!payload.section || payload.section === 'sales_package_data') {
      for (const [id, value] of Object.entries(payload.defaults || {})) {
        if (value === '' || value == null) continue;
        const control = find(defaultControlKeys(id));
        // 页面上没有对应控件说明该类目不使用这项发布配置（例如半托管不出现物流模板），
        // 交给商家在人工终点补齐即可，不当作填表失败。
        if (control && !setValue(control, value, 'default:' + id)) mismatches.push('default:' + id);
      }
    }
    const enabledSkus = Array.isArray(payload.skus) ? payload.skus.filter((sku) => sku?.enabled) : [];
    for (const axis of (!payload.section || payload.section === 'variants' ? payload.variantAxes || [] : [])) {
      if (!axis.platformAttributeId || !Array.isArray(axis.values) || !axis.values.length) {
        mismatches.push('variant-axis:' + (axis.axisCode || 'unknown'));
        continue;
      }
      const selectedValues = new Set(enabledSkus.flatMap((sku) => (sku.selections || [])
        .filter((selection) => selection.axisCode === axis.axisCode)
        .map((selection) => selection.valueId)));
      for (const value of axis.values.filter((item) => selectedValues.has(item.valueId))) {
        if (!value.platformValueId) {
          mismatches.push('variant-value:' + axis.axisCode + ':' + value.valueId);
          continue;
        }
        const escaped = CSS.escape(String(value.platformValueId));
        const option = document.querySelector('[data-value-id="' + escaped + '"],[data-option-id="' + escaped + '"],input[value="' + escaped + '"]');
        if (!option) {
          mismatches.push('variant-option:' + axis.axisCode + ':' + value.valueId);
          continue;
        }
        const selected = option.checked || option.getAttribute('aria-checked') === 'true' || option.getAttribute('aria-selected') === 'true' || option.classList.contains('selected');
        if (!selected) option.click();
      }
    }
    const rows = [...document.querySelectorAll('[data-store-sku],tbody tr')].filter(visible);
    if ((!payload.section || payload.section === 'sales_package_data') &&
      enabledSkus.length > 1 && rows.length < enabledSkus.length) mismatches.push('sku-matrix');
    if (!payload.section || payload.section === 'sales_package_data') enabledSkus.forEach((sku, index) => {
      const row = rows.find((candidate) => candidate.getAttribute('data-store-sku') === sku.storeSku) || rows[index];
      if (!row) { mismatches.push('sku:' + sku.storeSku); return; }
      const rowControls = [...row.querySelectorAll('input,select')];
      const setInRow = (keys, value, mismatch) => {
        const control = rowControls.find((element) => keys.some((key) => normalize(element.name || element.id || element.placeholder || '').includes(normalize(key))));
        return setValue(control, value, mismatch);
      };
      if (!setInRow(['sku','商家编码'], sku.storeSku, 'sku:' + sku.storeSku)) mismatches.push('sku:' + sku.storeSku);
      if (!setInRow(['price','价格'], sku.price?.amount, 'price:' + sku.storeSku)) mismatches.push('price:' + sku.storeSku);
      if (!setInRow(['inventory','stock','库存'], sku.inventory, 'inventory:' + sku.storeSku)) mismatches.push('inventory:' + sku.storeSku);
    });
    await wait(300);
    for (const target of verificationTargets) {
      const observed = target.element.isContentEditable ? target.element.textContent : target.element.value;
      if (normalize(observed) !== normalize(target.expected)) mismatches.push(target.mismatch);
    }
    const attachedMedia = [...document.querySelectorAll('[data-filename],[data-file-name],img[alt],img[title]')]
      .flatMap((element) => [element.getAttribute('data-filename'), element.getAttribute('data-file-name'), element.getAttribute('alt'), element.getAttribute('title')])
      .filter(Boolean).map((value) => String(value).split(/[\\/]/).pop());
    return JSON.stringify({ verified: mismatches.length === 0, mismatches: [...new Set(mismatches)], attachedMedia });
  })()`;
}

function fillPublicationSectionScript(
  categoryId: string,
  content: unknown,
  section: "basic_information" | "variants" | "sales_package_data",
): string {
  const publication = record(content);
  const scoped = {
    ...(section === "basic_information" ? {
      title: publication.title,
      description: publication.description,
      productCode: publication.productCode,
    } : {}),
    ...(section === "variants" ? {
      variantAxes: publication.variantAxes,
      skus: publication.skus,
    } : {}),
    ...(section === "sales_package_data" ? {
      defaults: publication.defaults,
      skus: publication.skus,
    } : {}),
  };
  return fillAndVerifyScript(categoryId, scoped, section);
}

function verifySkuRowsScript(content: unknown): string {
  const publication = record(content);
  const skus = Array.isArray(publication.skus)
    ? publication.skus.filter((sku) => record(sku).enabled === true).map((sku) => ({
      storeSku: stringValue(record(sku).storeSku) ?? "",
      inventory: record(sku).inventory,
      price: record(record(sku).price).amount,
    }))
    : [];
  return `(() => {
    const expected = ${JSON.stringify(skus)};
    const normalize = (value) => String(value ?? '').trim().toLowerCase().replace(/\s+/g, '');
    const visible = (element) => !!(element.offsetWidth || element.offsetHeight || element.getClientRects().length);
    const rows = [...document.querySelectorAll('[data-store-sku],tbody tr')].filter(visible);
    const mismatches = [];
    if (rows.length < expected.length) mismatches.push('sku-matrix');
    expected.forEach((sku, index) => {
      const row = rows.find((candidate) => candidate.getAttribute('data-store-sku') === sku.storeSku) || rows[index];
      if (!row) { mismatches.push('sku:' + sku.storeSku); return; }
      const inputs = [...row.querySelectorAll('input,select')];
      const find = (pattern) => inputs.find((input) => pattern.test([input.name, input.id, input.placeholder].filter(Boolean).join(' ')));
      const value = (input) => input?.value ?? '';
      if (!inputs.some((input) => normalize(value(input)) === normalize(sku.storeSku))) mismatches.push('sku:' + sku.storeSku);
      if (normalize(value(find(/price|价格/i))) !== normalize(sku.price)) mismatches.push('price:' + sku.storeSku);
      if (normalize(value(find(/inventory|stock|库存/i))) !== normalize(sku.inventory)) mismatches.push('inventory:' + sku.storeSku);
    });
    return JSON.stringify({ verified: mismatches.length === 0, mismatches: [...new Set(mismatches)] });
  })()`;
}

function readAttachedMediaScript(): string {
  return `(() => {
    const attachedMedia = [...document.querySelectorAll('[data-filename],[data-file-name],img[alt],img[title]')]
      .flatMap((element) => [element.getAttribute('data-filename'), element.getAttribute('data-file-name'), element.getAttribute('alt'), element.getAttribute('title')])
      .filter(Boolean).map((value) => String(value).split(/[\\/]/).pop());
    return JSON.stringify({ attachedMedia });
  })()`;
}

function prepareSubmitScript(): string {
  return `(() => { document.querySelectorAll('[data-commerce-assistant-submit]').forEach((element) => element.removeAttribute('data-commerce-assistant-submit')); const button = [...document.querySelectorAll('button,[role="button"]')].find((element) => /^(发布|提交|确认发布|publish|submit)$/i.test((element.textContent || '').trim()) && !element.disabled); if (!button) return JSON.stringify({ready:false}); button.setAttribute('data-commerce-assistant-submit','true'); return JSON.stringify({ready:true}); })()`;
}

function syncStatusScript(platformProductId: string | undefined, storeSkus: string[], title: string): string {
  return `(() => { const bodyText = document.body?.innerText || ''; const needles = ${JSON.stringify([
    ...(platformProductId ? [platformProductId] : []), ...storeSkus, title,
  ])}; const found = needles.some((needle) => needle && bodyText.includes(needle)); return JSON.stringify({url:location.href,bodyText:found ? bodyText : ''}); })()`;
}

/**
 * 需要按平台值 ID 选择的动态属性字段。枚举值是数字 ID；
 * 无品牌等平台规则值和自由文本字段不在这里处理。
 */
function attributeFieldValues(content: unknown): Array<{ fieldId: string; value: string }> {
  const dynamicFields = record(content).dynamicFields;
  if (!dynamicFields || typeof dynamicFields !== "object") return [];
  return Object.entries(dynamicFields as Record<string, unknown>).flatMap(([fieldId, entry]) => {
    const value = record(entry).value;
    if (typeof value === "string" && /^\d+$/.test(value.trim())) return [{ fieldId, value: value.trim() }];
    if (typeof value === "number" && Number.isInteger(value)) return [{ fieldId, value: String(value) }];
    return [];
  });
}

function publicationMediaPaths(content: unknown): string[] {
  const media = record(content).media;
  if (!Array.isArray(media)) return [];
  return [...new Set(media.flatMap((item) => {
    const path = stringValue(record(item).assetRef);
    return path ? [path] : [];
  }))];
}

function incompleteDurableStepEvidence(step: string, content: unknown): string[] {
  const publication = record(content);
  if (step === "variants" && Array.isArray(publication.variantAxes) && publication.variantAxes.length) {
    return ["variants:trusted-selection-and-readback-required"];
  }
  if (step === "sales_package_data" && Array.isArray(publication.skus) &&
    publication.skus.some((sku) => record(sku).enabled === true)) {
    return ["sales-package:trusted-inventory-and-package-verification-required"];
  }
  if (step === "media_upload" && publicationMediaPaths(content).length) {
    return ["media:slot-order-and-crop-verification-required"];
  }
  return [];
}

function publicationSkcMediaGroups(content: unknown): Array<{
  colorValueId: string;
  label: string;
  paths: string[];
}> {
  const publication = record(content);
  const labels = new Map<string, string>();
  const variantAxes = Array.isArray(publication.variantAxes) ? publication.variantAxes : [];
  for (const axis of variantAxes) {
    const values = record(axis).values;
    if (!Array.isArray(values)) continue;
    for (const value of values) {
      const valueId = stringValue(record(value).valueId);
      const label = stringValue(record(value).sourceLabel) ?? stringValue(record(value).platformValueLabel);
      if (valueId && label) labels.set(valueId, label);
    }
  }
  const groups = new Map<string, string[]>();
  const media = Array.isArray(publication.media) ? publication.media : [];
  for (const item of media) {
    const value = record(item);
    const path = stringValue(value.assetRef);
    const colorValueId = stringValue(value.colorValueId);
    if (!path || !colorValueId) continue;
    const current = groups.get(colorValueId) ?? [];
    if (!current.includes(path)) {
      current.push(path);
      groups.set(colorValueId, current);
    }
  }
  return [...groups].map(([colorValueId, paths]) => ({
    colorValueId,
    label: labels.get(colorValueId) ?? colorValueId,
    paths,
  }));
}

function observePublication(value: unknown): PlatformPublicationObservation {
  const page = readJsonResult(value);
  const bodyText = typeof page?.bodyText === "string" ? page.bodyText : "";
  const platformProductId = /(?:SPU|商品ID|product\s*id)\s*[:：#]?\s*([A-Za-z0-9_-]{5,})/i.exec(bodyText)?.[1];
  if (/审核拒绝|已拒绝|rejected/i.test(bodyText)) {
    return { state: "rejected", ...(platformProductId ? { platformProductId } : {}) };
  }
  if (/发布成功|已上架|销售中|published/i.test(bodyText)) {
    return { state: "published", ...(platformProductId ? { platformProductId } : {}) };
  }
  if (/审核中|处理中|待审核|processing/i.test(bodyText)) {
    return { state: "platform_processing", ...(platformProductId ? { platformProductId } : {}) };
  }
  return bodyText
    ? { state: "result_unknown", ...(platformProductId ? { platformProductId } : {}) }
    : { state: "not_found" };
}

function requireExternalStoreId(input: StoreBrowserInput): string {
  if (!input.externalStoreId) {
    throw new StoreRequestError("browser_binding_required", "Bind this store to Ziniao first.", 409);
  }
  return input.externalStoreId;
}

/** 复用过的无头窗口最可能让可信点击落在不可交互元素上。 */
function isElementNotInteractable(error: unknown): boolean {
  return error instanceof StoreRequestError && /ELEMENT_NOT_INTERACTABLE/.test(error.message);
}

/**
 * 只重开这家应用自己持有的店铺窗口：重新打开成可见窗口、重新获取并校验目标页面。
 * 用户自己打开的窗口（borrowed）不关闭；恢复过一次之后不再无限重试。
 */
async function recoverVisibleSession(
  runner: ZiniaoCommandRunner,
  ownedSessions: Map<string, ZiniaoSessionMode>,
  input: StoreBrowserInput,
  identityWaitMs: number,
  pollIntervalMs: number,
): Promise<boolean> {
  const externalStoreId = requireExternalStoreId(input);
  if (ownedSessions.get(externalStoreId) !== "headless") return false;
  await runner.run(["store", "close", "--id", externalStoreId]);
  ownedSessions.delete(externalStoreId);
  const session = await openManagedSession(
    runner, ownedSessions, { ...input, visible: true }, sheinSellerHomeUrl, identityWaitMs, pollIntervalMs,
  );
  if (!session.ok) {
    throw new StoreRequestError("store_connection_required", session.result.reason, 409);
  }
  return true;
}

function readBoolean(value: unknown, key: string): boolean {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate[key] === "boolean") return candidate[key];
  return Object.values(candidate).some((nested) => readBoolean(nested, key));
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}
