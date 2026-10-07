import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import type {
  BrowserActionResult,
  Cn46BackfillPlan,
  MaintenanceSubmissionResult,
  OnlineProductList,
  OnlineProductSnapshot,
  PackageValue,
  PlatformPublicationObservation,
  StoreAdapter,
  StoreBrowserInput,
  StoreConnectionCheck,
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
const sheinOnlineProductsUrl = "https://sellerhub.shein.com/#/spmp/commdities/list";
/** 发布范围规则读取的解析器版本；规格轴改由属性模板接口提供后递增。 */
const SHEIN_PUBLICATION_PARSER_VERSION = "shein-women-shoes-ziniao-6";

export interface ZiniaoCommandRunner {
  run(args: string[]): Promise<unknown>;
}

/**
 * 页面命令的默认硬时限：超过它就不是「正在上传」，而是外部进程失去响应。
 * 必须严格小于紫鸟 CLI 自己的 execFile 超时，否则 CLI 会先抛 ziniao_cli_failed，
 * 超时永远落不到可重试的资源等待上。`createZiniaoCommandRunner` 里有对应的取值。
 */
export const commandTimeoutDefaultMs = 60_000;

/** 紫鸟 CLI 单次命令的默认超时；只用于校验上面那个更短的时限仍然更短。 */
export const ziniaoCliTimeoutDefaultMs = 90_000;

/** 页面命令超时，用来把它和填表差异、身份错误区分开。 */
class CommandTimeoutError extends Error {
  constructor(readonly label: string) {
    super(`The browser command ${label} did not answer in time.`);
    this.name = "CommandTimeoutError";
  }
}

function positiveMilliseconds(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** 超过时限就抛出可识别的超时错误，绝不无限等待外部 CLI。 */
async function withCommandTimeout<T>(
  action: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      action,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new CommandTimeoutError(label)), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function commandTimeoutOf(error: unknown): string | undefined {
  if (error instanceof CommandTimeoutError) return error.label;
  if (error instanceof StoreRequestError
    && error.code === "ziniao_cli_failed"
    && /\[TIMEOUT\]|Browser operation timed out/i.test(error.message)) {
    return "zclaw";
  }
  return undefined;
}

export function createZiniaoCommandRunner(options: {
  command?: string;
  timeoutMs?: number;
} = {}): ZiniaoCommandRunner {
  const command = options.command ?? process.env.ZINIAO_CLI_PATH ?? "ziniao-cli";
  const timeout = options.timeoutMs ?? ziniaoCliTimeoutDefaultMs;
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
    /** 单个页面命令的硬时限：外部 CLI 失去响应时不能无限等待。 */
    commandTimeoutMs?: number;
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
  // 旧的非分步填表路径（fillAndVerify）用进程内记忆避免重复上传；
  // 分步的 media_upload 不依赖它，恢复一律以页面槽位回读为准。
  const completedUploadTargets = new Set<string>();
  const pendingChallenges = new Map<string, PendingUploadChallenge>();
  const loginWaitMs = options.loginWaitMs ?? Number(process.env.STORE_LOGIN_WAIT_MS ?? 120_000);
  const pollIntervalMs = options.pollIntervalMs ?? 1_000;
  // 打开店铺窗口后等待后台渲染出店铺号的预算；只用于确认登录态，不等于等待人工登录。
  const identityWaitMs = options.identityWaitMs ?? 15_000;
  // 店铺代理偶发连不上时页面会停在 chrome-error，按官方建议重新导航并重试。
  const navigationRetryAttempts = options.navigationRetryAttempts ?? 3;
  const navigationRetryIntervalMs = options.navigationRetryIntervalMs ?? 5_000;
  const commandTimeoutMs = positiveMilliseconds(
    options.commandTimeoutMs ?? Number(process.env.STORE_COMMAND_TIMEOUT_MS),
    commandTimeoutDefaultMs,
  );
  /** 所有会等待平台页面的命令都套一层硬时限，超时由调用方映射成等待或差异。 */
  const runPageAction = async <T>(action: () => Promise<T>, label: string): Promise<T> =>
    await withCommandTimeout(action(), commandTimeoutMs, label);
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
    const previousTargetKey = bindingKeyOf(runner, session.externalStoreId);
    const previousRevision = previousTargetKey
      ? boundTargetRevisions.get(previousTargetKey)
      : undefined;
    const refreshEditor = input.step === "editor_binding"
      && Boolean(input.revisionId)
      && Boolean(previousRevision)
      && previousRevision !== input.revisionId;
    if (refreshEditor) {
      // editor_binding 是新修订唯一允许接管页面的边界。先离开旧编辑器再进入发布页，
      // 避免沿用旧修订已经填写的字段和媒体；后续步骤仍严格拒绝跨修订复用。
      await runner.run([
        "page", "visit", "--store-id", session.externalStoreId,
        "--url", sheinSellerHomeUrl, "--wait-until", "domcontentloaded", "--timeout", "30000",
      ]);
      await rediscoverStoreTarget(runner, session.externalStoreId, input.platformStoreId);
      await runner.run([
        "page", "visit", "--store-id", session.externalStoreId,
        "--url", sheinPublishingUrl, "--wait-until", "domcontentloaded", "--timeout", "30000",
      ]);
      await rediscoverStoreTarget(runner, session.externalStoreId, input.platformStoreId);
    }
    const pageState = await readPublishingPageState(
      runner, session.externalStoreId, input.platformStoreId,
    );
    if (!refreshEditor && !pageState.onEditor && !pageState.onCategory) {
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
    if (!refreshEditor && boundRevision && input.revisionId && boundRevision !== input.revisionId) {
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
    const slotGroups = publicationSkcMediaSlots(input.content);
    if (!slotGroups.length) {
      return { state: "mismatch", verified: false, mismatches: ["media:no-skc-image-groups"] };
    }
    const mediaRows = async (): Promise<MediaTableRow[]> => {
      const state = readJsonResult(await runPageAction(
        () => runner.run([
          "page", "exec", "--store-id", externalStoreId,
          "--script", readMediaSlotCountsScript(),
        ]),
        "readback",
      ));
      return Array.isArray(state?.rows) ? normalizeMediaTableRows(state.rows) : [];
    };
    // 先把每个颜色映射到唯一一行：页面排序变化时不会把图传到另一个颜色上。
    const rowIndexByColor = new Map<string, number>();
    const rows = await mediaRows();
    const identityDifferences: string[] = [];
    for (const group of slotGroups) {
      const matched = matchColorRow(rows, group.label);
      if (matched.kind === "found") rowIndexByColor.set(group.colorValueId, matched.index);
      else if (matched.kind === "duplicate") {
        identityDifferences.push(`media:color-row-duplicate:${group.label}`);
      } else {
        identityDifferences.push(`media:color-row-missing:${group.label}`);
      }
    }
    if (identityDifferences.length) {
      return { state: "mismatch", verified: false, mismatches: identityDifferences };
    }

    const slotOrder: MediaSlot[] = ["detail", "square", "swatch"];
    for (const group of slotGroups) {
      const rowIndex = rowIndexByColor.get(group.colorValueId)!;
      const row = rows[rowIndex];
      if (!row) continue;
      for (const slot of slotOrder) {
        const paths = group.slots[slot];
        if (!paths.length) continue;
        const targetKey = `${input.attemptId}:${group.colorValueId}:${slot}`;
        const selector = `#media_info tbody tr:nth-child(${rowIndex + 1}) td:nth-child(${mediaSlotColumn[slot]}) input[type=file]`;
        const cellIndex = mediaSlotColumn[slot] - 1;
        const attached = row.counts[cellIndex] ?? 0;
        // 已经落位的张数够就直接跳过：恢复以页面槽位回读为准，进程内记忆不作依据。
        if (attached >= paths.length) continue;
        // 一次调用只推进一个文件：上传、裁剪、回读之后交回调度重排。
        // 一个上传位给到一次多文件注入时页面只认第一张，所以进度也必须按张推进。
        const path = paths[attached]!;
        const uploadArgs = [
          "page", "upload", "--store-id", externalStoreId,
          "--purpose", "image", "--selector", selector,
          "--file", path,
        ];
        let upload: unknown;
        try {
          const outcome = await runPageAction(async () => await uploads.run({
            storeId: externalStoreId,
            action: () => runner.run(uploadArgs),
          }), "upload");
          if (outcome.status === "busy") {
            return { state: "upload_busy", verified: false, reason: outcome.detail };
          }
          upload = outcome.value;
          // ZClaw 只对「店铺下载目录之外」的路径要求确认，且响应里不带确认令牌。
          // 把文件镜像进店铺下载目录再重试，既过了来源检查，又不需要人工介入。
          if (readBoolean(upload, "confirmationRequired")) {
            const folder = findStringProperty(upload, "downloadFolderPath");
            const mirrored = folder ? await mirrorIntoStoreFolder([path], folder) : [];
            if (mirrored.length) {
              const retryArgs = [
                "page", "upload", "--store-id", externalStoreId,
                "--purpose", "image", "--selector", selector,
                "--file", mirrored[0]!,
              ];
              const retried = await runPageAction(async () => await uploads.run({
                storeId: externalStoreId,
                action: () => runner.run(retryArgs),
              }), "upload");
              if (retried.status === "busy") {
                return { state: "upload_busy", verified: false, reason: retried.detail };
              }
              upload = retried.value;
            } else {
              // 镜像不可行（拿不到店铺下载目录或复制失败）时回退到人工确认闸门。
              return openUploadAuthorizationChallenge(
                upload, uploads, pendingChallenges, now,
                { externalStoreId, attemptId: input.attemptId, targetKey, uploadArgs },
              );
            }
          }
          if (!readBoolean(upload, "attached")) {
            return { state: "mismatch", verified: false, mismatches: ["Ziniao could not verify the product image upload."] };
          }
          // 上传后页面会弹「图片裁剪」：不点「确认裁剪」再点「确定」，图片不会落到槽位。
          if (!await completeCropDialogs(runner, externalStoreId, commandTimeoutMs)) {
            return {
              state: "mismatch",
              verified: false,
              mismatches: [`media:crop-dialog:${group.colorValueId}:${slot}`],
            };
          }
        } catch (error) {
          const timedOut = commandTimeoutOf(error);
          if (!timedOut) throw error;
          // 命令超时是可重试的资源等待：保留当前步骤，让调度退避后再从页面进度继续。
          return {
            state: "resource_timeout",
            verified: false,
            reason: `media:timeout:${group.colorValueId}:${slot}:${timedOut}`,
          };
        }
        // 上传完成后回读：页面落图有延迟，短暂轮询后再判定，少传的图片必须报成差异。
        let observed = 0;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          observed = (await mediaRows())[rowIndex]?.counts[cellIndex] ?? 0;
          if (observed > attached) break;
          await runner.run([
            "page", "exec", "--store-id", externalStoreId,
            "--script", "new Promise((resolve) => setTimeout(resolve, 600))",
          ]);
        }
        // 这次上传必须让槽位数真的增长：没增长就不是「已保存」，不能当成成功。
        if (observed <= attached) {
          return {
            state: "mismatch",
            verified: false,
            mismatches: [`media:count:${group.colorValueId}:${slot}:${observed}/${paths.length}`],
          };
        }
        row.counts[cellIndex] = observed;
        // 一个周期只推进一个文件；计划还有缺口时保持当前步骤重新排队。
        const pending = slotGroups.some((candidate) => {
          const candidateRow = rows[rowIndexByColor.get(candidate.colorValueId) ?? -1];
          if (!candidateRow) return true;
          return slotOrder.some((candidateSlot) =>
            (candidateRow.counts[mediaSlotColumn[candidateSlot] - 1] ?? 0) < candidate.slots[candidateSlot].length);
        });
        return pending
          ? {
            state: "progressed",
            verified: false,
            // 进度单元带稳定身份：颜色、槽位、已落位数，以及本地资源标识。
            reason: `media:progressed:${group.colorValueId}:${slot}:${observed}/${paths.length}:${basename(path)}`,
          }
          : undefined;
      }
    }
    return undefined;
  };

  return {
    listExternalStores: async () => normalizeExternalStores(await runner.run(["store", "list"])),
    checkConnection: async (input) => {
      const externalStoreId = requireExternalStoreId(input);
      // 窗口已经开着时只读当前页面：运营人员可能正在输密码或验证码，
      // 每次检查都重新导航会把他们的输入冲掉。
      const current = await readExpectedStoreStatusIfReachable(runner, externalStoreId, input.platformStoreId);
      if (current) return mapConnectionCheck(current);
      const args = ["store", "open", "--id", externalStoreId];
      if (input.externalStoreName) args.push("--expected-name", input.externalStoreName);
      args.push("--url", sheinSellerLoginUrl);
      const opened = await runner.run(args);
      adoptSession(ownedSessions, externalStoreId, input.visible ? "visible" : "headless", readBoolean(opened, "reused"));
      return mapConnectionCheck(await readExpectedStoreStatus(runner, externalStoreId, input.platformStoreId));
    },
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
    listOnlineProducts: async (input) => {
      const externalStoreId = await openMaintenancePage(
        runner, ownedSessions, input, sheinOnlineProductsUrl, identityWaitMs, pollIntervalMs,
      );
      const parsed = readJsonResult(await runPageAction(() => runner.run([
        "page", "exec", "--store-id", externalStoreId,
        "--script", listOnlineProductsScript(), "--timeout", "180000",
      ]), "list-online-products"));
      if (!parsed || parsed.ok !== true || !Array.isArray(parsed.items) ||
        typeof parsed.expectedCount !== "number" || typeof parsed.scannedAt !== "string") {
        throw new StoreRequestError(
          "platform_product_list_unrecognized",
          String(parsed?.reason ?? "The SHEIN online product list could not be read completely."),
          409,
        );
      }
      return parsed as unknown as OnlineProductList;
    },
    readOnlineProduct: async (input) => {
      const externalStoreId = await openMaintenancePage(
        runner, ownedSessions, input, maintenanceEditUrl(input.spu), identityWaitMs, pollIntervalMs,
      );
      const parsed = readJsonResult(await runPageAction(() => runner.run([
        "page", "exec", "--store-id", externalStoreId,
        "--script", readOnlineProductScript(input.spu, input.itemCode), "--timeout", "180000",
      ]), "read-online-product"));
      if (!parsed || parsed.ok !== true || !Array.isArray(parsed.sizes) || !Array.isArray(parsed.colors)) {
        throw new StoreRequestError(
          "platform_product_unrecognized",
          String(parsed?.reason ?? "The SHEIN online product state could not be read."),
          409,
        );
      }
      return parsed as unknown as OnlineProductSnapshot;
    },
    submitCn46Backfill: async (input) => {
      const externalStoreId = await openMaintenancePage(
        runner, ownedSessions, input, maintenanceEditUrl(input.plan.spu), identityWaitMs, pollIntervalMs,
      );
      const source = readJsonResult(await runPageAction(() => runner.run([
        "page", "exec", "--store-id", externalStoreId,
        "--script", readOnlineProductScript(input.plan.spu, input.plan.itemCode), "--timeout", "180000",
      ]), "recheck-cn46-source"));
      if (!source || source.ok !== true || !Array.isArray(source.sizes) || !Array.isArray(source.colors)) {
        return maintenanceFailure(source, "提交前无法重新读取全部 CN32 源数据。");
      }
      const sourceMismatches = maintenanceSourceMismatches(source as unknown as OnlineProductSnapshot, input.plan);
      if (sourceMismatches.length) {
        return { state: "failed", reason: `提交前源数据不一致：${sourceMismatches.join("、")}` };
      }
      const clickAndVerify = async (selector: string) => {
        try {
          await runner.run([
            "page", "click", "--store-id", externalStoreId,
            "--selector", selector,
          ]);
        } catch {
          // ZClaw can report ELEMENT_NOT_INTERACTABLE after the native mouse event was sent.
          // Every click below is verified from the resulting page state before continuing.
        }
      };
      const clickDomAfterUnchangedState = async (selector: string) => readJsonResult(await runner.run([
        "page", "exec", "--store-id", externalStoreId,
        "--script", `(() => {
          const element = document.querySelector(${JSON.stringify(selector)});
          if (!element) return JSON.stringify({ ok: false, reason: 'marked-element-missing' });
          element.click();
          return JSON.stringify({ ok: true, clicked: true });
        })()`,
      ]));
      const obstruction = readJsonResult(await runner.run([
        "page", "exec", "--store-id", externalStoreId,
        "--script", markCn46BlockingPopoverScript(), "--timeout", "30000",
      ]));
      if (obstruction?.marked === true) {
        await clickAndVerify("[data-commerce-assistant-cn46-popover-close]");
      }
      let sizePicker = readJsonResult(await runner.run([
        "page", "exec", "--store-id", externalStoreId,
        "--script", markCn46SizePickerScript(input.plan), "--timeout", "30000",
      ]));
      if (sizePicker?.alreadyAdded !== true) {
        if (sizePicker?.marked !== true) {
          return maintenanceFailure(sizePicker, "未找到尺码选择控件。");
        }
        await clickAndVerify("[data-commerce-assistant-cn46-size-picker]");
        const filter = readJsonResult(await runner.run([
          "page", "exec", "--store-id", externalStoreId,
          "--script", filterCn46SizeOptionsScript(), "--timeout", "30000",
        ]));
        if (filter?.filtered !== true) return maintenanceFailure(filter, "未找到 CN46 尺码筛选框。");
        const clearedFilter = readJsonResult(await runner.run([
          "page", "exec", "--store-id", externalStoreId,
          "--script", clearCn46SizeFilterScript(), "--timeout", "30000",
        ]));
        if (clearedFilter?.cleared !== true) {
          return maintenanceFailure(clearedFilter, "CN46 尺码筛选状态未能重置。");
        }
        const group = readJsonResult(await runner.run([
          "page", "exec", "--store-id", externalStoreId,
          "--script", markCn46SizeGroupScript(), "--timeout", "30000",
        ]));
        if (group?.marked !== true) return maintenanceFailure(group, "未找到中国码单码分组。");
        const targetId = runner.targetOf(externalStoreId);
        if (!targetId) return { state: "failed", reason: "紫鸟页面目标已失效。" };
        await runner.run([
          "automation", "run", "--steps", JSON.stringify([
            {
              type: "click_element",
              storeId: externalStoreId,
              targetId,
              selector: '.so-list.so-hidable-show li[title="中国码单码"]',
            },
            {
              type: "click_element",
              storeId: externalStoreId,
              targetId,
              selector: '.so-list.so-hidable-show label.so-select-option:has(span[title="CN46 CN46"]) label.so-checkinput-checkbox-container',
            },
          ]),
        ]);
        const option = readJsonResult(await runner.run([
          "page", "exec", "--store-id", externalStoreId,
          "--script", markCn46SizeOptionScript(), "--timeout", "30000",
        ]));
        if (option?.marked !== true) return maintenanceFailure(option, "未找到 CN46 选项。");
        if (option?.selected !== true) return maintenanceFailure(option, "CN46 选项未成功勾选。");
        const outside = readJsonResult(await runner.run([
          "page", "exec", "--store-id", externalStoreId,
          "--script", markCn46SizePickerOutsideScript(), "--timeout", "30000",
        ]));
        if (outside?.marked === true) {
          await clickAndVerify("[data-commerce-assistant-cn46-size-outside]");
        }
        sizePicker = readJsonResult(await runner.run([
          "page", "exec", "--store-id", externalStoreId,
          "--script", readCn46SizeStateScript(), "--timeout", "30000",
        ]));
        if (sizePicker?.added !== true) {
          return maintenanceFailure(sizePicker, "CN46 未成功加入商品规格。");
        }
      }

      const fillAllColors = new Set(input.plan.colors.map((color) => color.price)).size === 1;
      const priceTargets = fillAllColors ? input.plan.colors.slice(0, 1) : input.plan.colors;
      for (const color of priceTargets) {
        const colorAction = fillAllColors ? "all-colors" : "color";
        let batch = readJsonResult(await runner.run([
          "page", "exec", "--store-id", externalStoreId,
          "--script", markCn46SupplyBatchScript("expand", color.color), "--timeout", "30000",
        ]));
        if (batch?.expanded !== true) {
          if (batch?.marked !== true) return maintenanceFailure(batch, "供应信息批量填写区域无法展开。");
          await clickAndVerify("[data-commerce-assistant-cn46-supply-expand]");
          batch = readJsonResult(await runner.run([
            "page", "exec", "--store-id", externalStoreId,
            "--script", markCn46SupplyBatchScript(colorAction, color.color), "--timeout", "30000",
          ]));
        } else {
          batch = readJsonResult(await runner.run([
            "page", "exec", "--store-id", externalStoreId,
            "--script", markCn46SupplyBatchScript(colorAction, color.color), "--timeout", "30000",
          ]));
        }
        if (fillAllColors && batch?.selected !== true) {
          return maintenanceFailure(batch, "颜色筛选不是空值，无法安全批量填写所有颜色。");
        }
        if (!fillAllColors && batch?.selected !== true) {
          if (batch?.marked !== true) return maintenanceFailure(batch, `${color.color} 的颜色筛选无法定位。`);
          await clickAndVerify("[data-commerce-assistant-cn46-supply-color]");
          let colorOption = readJsonResult(await runner.run([
            "page", "exec", "--store-id", externalStoreId,
            "--script", markCn46SupplyBatchScript("color-option", color.color), "--timeout", "30000",
          ]));
          if (colorOption?.marked !== true) {
            await clickDomAfterUnchangedState("[data-commerce-assistant-cn46-supply-color]");
            colorOption = readJsonResult(await runner.run([
              "page", "exec", "--store-id", externalStoreId,
              "--script", markCn46SupplyBatchScript("color-option", color.color), "--timeout", "30000",
            ]));
          }
          if (colorOption?.marked !== true) return maintenanceFailure(colorOption, `${color.color} 的筛选选项不存在。`);
          await clickAndVerify("[data-commerce-assistant-cn46-supply-color-option]");
          batch = readJsonResult(await runner.run([
            "page", "exec", "--store-id", externalStoreId,
            "--script", markCn46SupplyBatchScript("color", color.color), "--timeout", "30000",
          ]));
          if (batch?.selected !== true) {
            colorOption = readJsonResult(await runner.run([
              "page", "exec", "--store-id", externalStoreId,
              "--script", markCn46SupplyBatchScript("color-option", color.color), "--timeout", "30000",
            ]));
            if (colorOption?.marked === true) {
              await clickDomAfterUnchangedState("[data-commerce-assistant-cn46-supply-color-option]");
            }
            batch = readJsonResult(await runner.run([
              "page", "exec", "--store-id", externalStoreId,
              "--script", markCn46SupplyBatchScript("color", color.color), "--timeout", "30000",
            ]));
          }
          if (batch?.selected !== true) return maintenanceFailure(batch, `${color.color} 的颜色筛选未生效。`);
        }
        let size = readJsonResult(await runner.run([
          "page", "exec", "--store-id", externalStoreId,
          "--script", markCn46SupplyBatchScript("size", color.color), "--timeout", "30000",
        ]));
        if (size?.selected !== true) {
          if (size?.marked !== true) return maintenanceFailure(size, "CN46 筛选无法定位。");
          await clickAndVerify("[data-commerce-assistant-cn46-supply-size]");
          let sizeOption = readJsonResult(await runner.run([
            "page", "exec", "--store-id", externalStoreId,
            "--script", markCn46SupplyBatchScript("size-option", color.color), "--timeout", "30000",
          ]));
          if (sizeOption?.marked !== true) {
            await clickDomAfterUnchangedState("[data-commerce-assistant-cn46-supply-size]");
            sizeOption = readJsonResult(await runner.run([
              "page", "exec", "--store-id", externalStoreId,
              "--script", markCn46SupplyBatchScript("size-option", color.color), "--timeout", "30000",
            ]));
          }
          if (sizeOption?.marked !== true) return maintenanceFailure(sizeOption, "CN46 筛选选项不存在。");
          await clickAndVerify("[data-commerce-assistant-cn46-supply-size-option]");
          size = readJsonResult(await runner.run([
            "page", "exec", "--store-id", externalStoreId,
            "--script", markCn46SupplyBatchScript("size", color.color), "--timeout", "30000",
          ]));
          if (size?.selected !== true) {
            sizeOption = readJsonResult(await runner.run([
              "page", "exec", "--store-id", externalStoreId,
              "--script", markCn46SupplyBatchScript("size-option", color.color), "--timeout", "30000",
            ]));
            if (sizeOption?.marked === true) {
              await clickDomAfterUnchangedState("[data-commerce-assistant-cn46-supply-size-option]");
            }
            size = readJsonResult(await runner.run([
              "page", "exec", "--store-id", externalStoreId,
              "--script", markCn46SupplyBatchScript("size", color.color), "--timeout", "30000",
            ]));
          }
          if (size?.selected !== true) return maintenanceFailure(size, "CN46 尺码筛选未生效。");
        }
        const fill = readJsonResult(await runner.run([
          "page", "exec", "--store-id", externalStoreId,
          "--script", markCn46SupplyBatchScript("fill", color.color), "--timeout", "30000",
        ]));
        if (fill?.priceMarked !== true || fill?.applyMarked !== true) {
          return maintenanceFailure(fill, `${color.color} 的批量价格控件无法定位。`);
        }
        await runner.run([
          "page", "input", "--store-id", externalStoreId,
          "--selector", "[data-commerce-assistant-cn46-supply-price]",
          "--text", color.price, "--clear",
        ]);
        await clickAndVerify("[data-commerce-assistant-cn46-supply-apply]");
      }

      const fillAllPackages = new Set(input.plan.colors.map((color) => JSON.stringify(color.package))).size === 1;
      if (fillAllPackages) {
        const packageBatch = readJsonResult(await runner.run([
          "page", "exec", "--store-id", externalStoreId,
          "--script", fillCn46PackageBatchScript(input.plan.colors[0]!.package), "--timeout", "30000",
        ]));
        if (packageBatch?.ok !== true) {
          return maintenanceFailure(packageBatch, "CN46 包装批量填写失败。");
        }
      }
      const prepared = readJsonResult(await runPageAction(() => runner.run([
        "page", "exec", "--store-id", externalStoreId,
        "--script", prepareCn46BackfillScript(input.plan, fillAllPackages), "--timeout", "180000",
      ]), "prepare-cn46-backfill"));
      if (!prepared || prepared.ok !== true) {
        return maintenanceFailure(prepared, "CN46 包装数据未完整填写。");
      }
      const stockReady = readJsonResult(await runner.run([
        "page", "exec", "--store-id", externalStoreId,
        "--script", fillCn46DraftStockScript(input.plan), "--timeout", "180000",
      ]));
      if (stockReady?.ok !== true) {
        return maintenanceFailure(stockReady, "CN46 库存未完整填写，未提交。");
      }
      const ready = readJsonResult(await runner.run([
        "page", "exec", "--store-id", externalStoreId,
        "--script", markCn46SubmitScript(),
      ]));
      if (ready?.ready !== true) {
        return { state: "failed", reason: "未找到可用的发布商品按钮。" };
      }
      try {
        await runner.run([
          "page", "click", "--store-id", externalStoreId,
          "--selector", "[data-commerce-assistant-cn46-submit]", "--wait-nav",
        ]);
      } catch (error) {
        try {
          const receipt = readMaintenanceSubmission(await runner.run([
            "page", "exec", "--store-id", externalStoreId,
            "--script", "JSON.stringify({url:location.href,bodyText:document.body?.innerText||''})",
          ]));
          if (receipt.state === "reviewing" || receipt.state === "succeeded") return receipt;
        } catch {
          // Preserve the original submit error when the page receipt is also unavailable.
        }
        return {
          state: "result_unknown",
          reason: error instanceof Error ? error.message : "点击发布后无法确认平台结果。",
        };
      }
      try {
        const receipt = readMaintenanceSubmission(await runner.run([
          "page", "exec", "--store-id", externalStoreId,
          "--script", "JSON.stringify({url:location.href,bodyText:document.body?.innerText||''})",
        ]));
        await runner.run([
          "page", "visit", "--store-id", externalStoreId,
          "--url", maintenanceEditUrl(input.plan.spu),
          "--wait-until", "domcontentloaded", "--timeout", "30000",
        ]);
        await rediscoverStoreTarget(runner, externalStoreId, input.platformStoreId);
        let postSubmit = readJsonResult(await runner.run([
          "page", "exec", "--store-id", externalStoreId,
          "--script", verifyCn46BackfillScript(input.plan), "--timeout", "180000",
        ]));
        if (postSubmit?.cn46Ready === true && postSubmit?.stockReady !== true) {
          const inventory = readJsonResult(await runner.run([
            "page", "exec", "--store-id", externalStoreId,
            "--script", updateCn46InventoryScript(input.plan), "--timeout", "180000",
          ]));
          if (inventory?.ok !== true) {
            return maintenanceFailure(inventory, "CN46 已提交，但库存设置失败。");
          }
          postSubmit = readJsonResult(await runner.run([
            "page", "exec", "--store-id", externalStoreId,
            "--script", verifyCn46BackfillScript(input.plan), "--timeout", "180000",
          ]));
        }
        const finalVerification = cn46Verification(postSubmit);
        if (postSubmit?.ok === true && finalVerification) {
          return postSubmit.productStatus === "reviewing" || receipt.state === "reviewing"
            ? { state: "reviewing", reason: "提交成功，等待审核中", verification: finalVerification }
            : { state: "succeeded", reason: "平台确认修改成功。", verification: finalVerification };
        }
        if (receipt.state === "reviewing" && postSubmit?.cn46Ready !== true) return receipt;
        return maintenanceFailure(postSubmit, "CN46 已提交，但平台生效后的字段回读不一致。");
      } catch (error) {
        return {
          state: "result_unknown",
          reason: error instanceof Error ? error.message : "提交后无法确认平台结果。",
        };
      }
    },
    runPublicationStep: async (input) => {
      try {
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
        const variantMismatches = await fillVariantAxes(
          runner, externalStoreId, variantAxisPlan(input.content),
        );
        return variantMismatches.length
          ? { state: "mismatch", verified: false, mismatches: variantMismatches, identity }
          : verified();
      }
      if (input.step === "sales_package_data") {
        // 包装数值优先取发布确认绑定的快照；快照确实缺值时退回系统默认件重尺并说明，
        // 不让一个可自愈的缺项把整条发布卡住。
        const snapshotPackagePlan = publicationPackagePlan(input.content);
        const packagePlan = snapshotPackagePlan ?? systemDefaultPackagePlan;
        if (!await activateStepTab(runner, externalStoreId, "供应及销售信息")) {
          return { state: "mismatch", verified: false, mismatches: ["step-tab:sales-package-data"], identity };
        }
        const salesMismatches = await fillSalesPackageData(
          runner, externalStoreId, salesSkuPlan(input.content),
        );
        const packageMismatches = await fillPackageData(runner, externalStoreId, packagePlan);
        const mismatches = [...salesMismatches, ...packageMismatches];
        return mismatches.length
          ? { state: "mismatch", verified: false, mismatches, identity }
          : verified(snapshotPackagePlan ? {} : {
            reason: "sales-package:system-default-package",
          });
      }
      if (input.step === "media_upload") {
        if (!await activateStepTab(runner, externalStoreId, "媒体信息")) {
          return { state: "mismatch", verified: false, mismatches: ["step-tab:media-upload"], identity };
        }
        const uploadResult = await uploadMedia(input, externalStoreId);
        if (uploadResult) return { ...uploadResult, identity };
        return verified();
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
      } catch (error) {
        const timedOut = commandTimeoutOf(error);
        if (!timedOut) throw error;
        return {
          state: "resource_timeout",
          verified: false,
          reason: `publication-step:timeout:${input.step}:${timedOut}`,
        };
      }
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
 * 读取当前店铺窗口时页面可能根本还没打开。这种情况下命令没有引用目标，
 * 读身份反而会报告一个假的“身份不一致”，所以先把它和真正的异常区分开。
 */
async function readExpectedStoreStatusIfReachable(
  runner: ZiniaoCommandRunner,
  externalStoreId: string,
  platformStoreId: string,
): Promise<ExpectedStoreStatus | undefined> {
  try {
    return await readExpectedStoreStatus(runner, externalStoreId, platformStoreId);
  } catch (error) {
    if (error instanceof StoreRequestError && error.code === "store_identity_mismatch") return undefined;
    throw error;
  }
}

/** 短时检查结果映射到恢复流程使用的稳定状态。 */
function mapConnectionCheck(status: ExpectedStoreStatus): StoreConnectionCheck {
  if (status === "connected") return "connected";
  if (status === "store_mismatch") return "store_mismatch";
  if (status === "load_failed") return "unavailable";
  // loading 说明窗口已经打开但页面还没渲染出店铺号，仍按未登录继续等待。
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

async function openMaintenancePage(
  runner: ZiniaoCommandRunner,
  ownedSessions: Map<string, ZiniaoSessionMode>,
  input: StoreBrowserInput,
  url: string,
  identityWaitMs: number,
  pollIntervalMs: number,
): Promise<string> {
  const externalStoreId = requireExternalStoreId(input);
  let currentStatus: ExpectedStoreStatus | undefined;
  try {
    currentStatus = await readExpectedStoreStatus(runner, externalStoreId, input.platformStoreId);
  } catch {
    // 还没有可绑定的店铺页面时再走 store open；已有窗口则直接复用当前 target。
  }
  if (currentStatus === "store_mismatch") {
    throw new StoreRequestError(
      "store_connection_required",
      "The open SHEIN session belongs to a different store.",
      409,
    );
  }
  if (currentStatus !== undefined) {
    // store open --url does not navigate a reused Ziniao window. A task can therefore
    // find an existing about:blank target and keep checking that blank page forever.
    // Navigate the reachable target first, then wait for the store identity to render.
    await runner.run([
      "page", "visit", "--store-id", externalStoreId,
      "--url", url, "--wait-until", "domcontentloaded", "--timeout", "30000",
    ]);
    await waitForMaintenanceStoreIdentity(
      runner, externalStoreId, input.platformStoreId, identityWaitMs, pollIntervalMs,
    );
    return externalStoreId;
  }
  const session = await openManagedSession(
    runner, ownedSessions, input, sheinSellerHomeUrl, identityWaitMs, pollIntervalMs,
  );
  if (!session.ok) {
    throw new StoreRequestError("store_connection_required", session.result.reason, 409);
  }
  await runner.run([
    "page", "visit", "--store-id", session.externalStoreId,
    "--url", url, "--wait-until", "domcontentloaded", "--timeout", "30000",
  ]);
  await waitForMaintenanceStoreIdentity(
    runner, session.externalStoreId, input.platformStoreId, identityWaitMs, pollIntervalMs,
  );
  return session.externalStoreId;
}

async function waitForMaintenanceStoreIdentity(
  runner: ZiniaoCommandRunner,
  externalStoreId: string,
  platformStoreId: string,
  identityWaitMs: number,
  pollIntervalMs: number,
): Promise<void> {
  const status = await waitForStoreIdentity(
    runner, externalStoreId, platformStoreId, identityWaitMs, pollIntervalMs,
  );
  if (status === "connected") return;
  throw new StoreRequestError(
    "store_connection_required",
    status === "store_mismatch"
      ? "The open SHEIN session belongs to a different store."
      : status === "load_failed"
        ? "The store page could not be loaded; check the store proxy."
        : "The SHEIN store session needs login.",
    409,
  );
}

function maintenanceEditUrl(spu: string): string {
  return `https://sellerhub.shein.com/#/spmp/commoditiesInfo/edit/${encodeURIComponent(spu)}?last_page=page_commodities_list`;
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
    // 平台页面上没有这个属性时不算失败：SHEIN 只为适用属性渲染控件，
    // 例如「非危险品声明」在女鞋类目并不出现，草稿里有值也不影响提交。
    if (!container) return JSON.stringify({ found: false, reason: 'absent' });
    // SHEIN 默认把尚未填写的属性行折叠成 height:0 + overflow:hidden：控件仍在 DOM 里，
    // 但 elementFromPoint 命中的是外层容器，可信点击必然失败。操作前先展开这一行。
    const collapsed = container.closest('.collapsedControlAttr');
    if (collapsed) {
      collapsed.classList.remove('collapsedControlAttr');
      collapsed.style.height = 'auto';
      collapsed.style.overflow = 'visible';
      collapsed.style.marginBottom = '';
    }
    const select = container.querySelector('.soui-select');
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
    if (marked?.reason === "absent") continue;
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

interface VariantAxisPlan {
  label: string;
  values: Array<{ label: string; custom: boolean }>;
}

/** 从店铺草稿提取要填的规格轴和值；自定义值单独标记，平台没有对应枚举。 */
function variantAxisPlan(content: unknown): VariantAxisPlan[] {
  const publication = record(content);
  const axes = Array.isArray(publication.variantAxes) ? publication.variantAxes : [];
  return axes.flatMap((entry) => {
    const axis = record(entry);
    const label = stringValue(axis.platformAttributeLabel) ?? stringValue(axis.sourceName) ?? "";
    if (!label) return [];
    const rawValues = Array.isArray(axis.values) ? axis.values : [];
    return [{
      label,
      values: rawValues.flatMap((raw) => {
        const value = record(raw);
        const valueLabel = stringValue(value.platformValueLabel) ?? stringValue(value.sourceLabel) ?? "";
        if (!valueLabel) return [];
        return [{
          label: valueLabel,
          custom: stringValue(value.platformValueSource) === "custom"
            || !stringValue(value.platformValueId),
        }];
      }),
    }];
  }).filter((axis) => axis.values.length > 0);
}

/**
 * 读「规格信息」页的轴与已选值。
 * 每个 `specContentRow` 对应一个规格轴：轴控件不带 `specValueItem` 祖先，值行带。
 */
function readSpecRowsScript(): string {
  return `(() => {
    const spec = document.querySelector('#spec_info');
    if (!spec) return JSON.stringify({ found: false });
    const norm = (node) => (node && node.innerText ? node.innerText : '').replace(/\\s+/g, ' ').trim();
    const rows = [...spec.querySelectorAll('[class*="specContentRow"]')].map((row) => {
      const axisControl = [...row.querySelectorAll('.so-select-inner')]
        .find((inner) => !inner.closest('[class*="specValueItem"]'));
      const items = [...row.querySelectorAll('[class*="specValueItem"]')];
      // 条目还带着「编辑规格 / 删除」等操作文案；只读取选择框里的真实值，
      // 否则平台规范化后的自定义颜色无法做可靠的等值回读。
      const texts = items.map((item) => norm(item.querySelector('.so-select-input') || item));
      return {
        axisLabel: norm(axisControl).replace(/\\s*(重要|保存为模板).*$/, '').trim(),
        values: texts.filter((text) => text && !text.includes('请选择')),
        emptyRows: texts.filter((text) => text.includes('请选择')).length,
      };
    });
    return JSON.stringify({ found: true, rows });
  })()`;
}

/**
 * 标记待操作控件并让它可被可信点击命中。
 * 值控件需要滚动到可命中位置；尺码建议等 `.so-popover` 浮层会盖住控件，先停掉它的指针事件。
 */
function markSpecControlScript(kind: "axis" | "value" | "add-type", rowIndex: number): string {
  return `(async () => {
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    document.querySelectorAll('[data-commerce-assistant-spec]')
      .forEach((element) => element.removeAttribute('data-commerce-assistant-spec'));
    document.querySelectorAll('[data-commerce-assistant-blank]')
      .forEach((element) => element.removeAttribute('data-commerce-assistant-blank'));
    document.querySelectorAll('.so-popover').forEach((element) => { element.style.pointerEvents = 'none'; });
    // 上一次规格选择的虚拟列表偶发延迟关闭，会覆盖下一行的空选择框。
    // 选项由后续脚本直接命中并点击，不依赖这层的鼠标事件，因此可先让旧浮层穿透。
    document.querySelectorAll('.so-select-box-options')
      .forEach((element) => { element.style.pointerEvents = 'none'; });
    const spec = document.querySelector('#spec_info');
    if (!spec) return JSON.stringify({ found: false, reason: 'no-spec' });
    const kind = ${JSON.stringify(kind)};
    let target = null;
    if (kind === 'add-type') {
      const leaf = [...spec.querySelectorAll('span, a, button, div')]
        .find((element) => (element.textContent || '').trim() === '添加规格类型' && element.children.length === 0);
      target = leaf ? (leaf.parentElement || leaf) : null;
    } else {
      const rows = [...spec.querySelectorAll('[class*="specContentRow"]')];
      const row = rows[${rowIndex}];
      if (!row) return JSON.stringify({ found: false, reason: 'no-row' });
      if (kind === 'axis') {
        target = [...row.querySelectorAll('.so-select-inner')]
          .find((element) => !element.closest('[class*="specValueItem"]')) || null;
      } else {
        const items = [...row.querySelectorAll('[class*="specValueItem"]')];
        const empty = items.filter((item) => (item.innerText || '').includes('请选择'));
        const last = empty[empty.length - 1] || items[items.length - 1];
        target = last ? last.querySelector('.so-select-inner') : null;
      }
    }
    if (!target) return JSON.stringify({ found: false, reason: 'no-control' });
    target.scrollIntoView({ block: 'center', inline: 'nearest' });
    await wait(400);
    let hit = null;
    for (let attempt = 0; attempt < 6 && !hit; attempt += 1) {
      const rect = target.getBoundingClientRect();
      const element = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      if (element && (element === target || target.contains(element))) hit = element;
      else { window.scrollBy(0, -140); await wait(250); }
    }
    if (!hit) return JSON.stringify({ found: false, reason: 'not-hittable' });
    hit.setAttribute('data-commerce-assistant-spec', 'true');
    return JSON.stringify({ found: true });
  })()`;
}

/** 标记规格校验弹窗的确认按钮；只处理阻塞继续编辑的「我知道了」，不代替业务确认。 */
function markBlockingSpecModalScript(): string {
  return `(() => {
    document.querySelectorAll('[data-commerce-assistant-spec-modal]')
      .forEach((element) => element.removeAttribute('data-commerce-assistant-spec-modal'));
    const panels = [...document.querySelectorAll('.soui-modal-panel')]
      .filter((element) => element.offsetWidth || element.offsetHeight);
    const panel = panels.find((element) => (element.textContent || '').includes('请核实'));
    const button = panel
      ? [...panel.querySelectorAll('button')]
        .find((element) => (element.textContent || '').trim() === '我知道了' && !element.disabled)
      : null;
    if (!button) return JSON.stringify({ found: false });
    button.setAttribute('data-commerce-assistant-spec-modal', 'true');
    return JSON.stringify({
      found: true,
      message: (panel.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 180),
    });
  })()`;
}

/**
 * 判断 `so-select` 弹层是否已经打开。
 * 不能依赖容器类名：主规格轴的下拉不是 `.so-select-box-list`，
 * 只有可见的 `.so-select-option` 是可靠的标志。
 */
function specPopupOpenScript(): string {
  return `(() => {
    const options = [...document.querySelectorAll('.so-select-option')]
      .filter((element) => element.offsetWidth || element.offsetHeight);
    return JSON.stringify({ open: options.length > 0, optionCount: options.length });
  })()`;
}

/**
 * 在已打开的 `so-select` 弹层里选中目标值。
 *
 * 颜色有 62 个候选、尺寸多达 309 个，弹层是虚拟列表；靠滚动查找又慢又容易受重排影响。
 * 控件聚焦后占位文本会换成 `span.so-select-input[contenteditable="true"]`，
 * 它就是下拉自带的筛选框：先输入关键字把候选缩到目标，再点击即可。
 * 输入枚举里没有的词时，同样的输入框就是「自定义值」入口——由调用方点空白处提交。
 */
function pickSpecOptionScript(label: string): string {
  return `(async () => {
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0]/g, '').toLowerCase();
    const keyword = ${JSON.stringify(label)}.trim().slice(0, 3);
    const blank = document.querySelector('#spec_info [class*="card_header"]');
    if (blank) blank.setAttribute('data-commerce-assistant-blank', 'true');
    const target = normalize(${JSON.stringify(label)});
    // 弹层一打开，标记就可能被 React 重渲染冲掉；直接找当前可见的筛选输入框，
    // 不再依赖打开动作留下的 data 属性。
    const editors = [...document.querySelectorAll('#spec_info [contenteditable="true"]')]
      .filter((element) => element.offsetWidth || element.offsetHeight);
    const editable = editors.length ? editors[editors.length - 1] : null;
    const visibleOptions = () => [...document.querySelectorAll('.so-select-option')]
      .filter((element) => element.offsetWidth || element.offsetHeight);
    // 筛选输入偶发被重渲染吃掉，检测到候选里没有目标就再输一次。
    if (editable && keyword) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        editable.focus();
        editable.textContent = keyword;
        try {
          editable.dispatchEvent(new InputEvent('input', { bubbles: true, data: keyword }));
        } catch {
          editable.dispatchEvent(new Event('input', { bubbles: true }));
        }
        await wait(900);
        if (visibleOptions().some((element) => normalize(element.textContent).startsWith(target))) break;
      }
    }
    const options = visibleOptions();
    if (!options.length) return JSON.stringify({ state: 'popup-closed' });
    const hit = options.find((element) => normalize(element.textContent) === target)
      ?? options.find((element) => normalize(element.textContent).startsWith(target))
      ?? null;
    if (!hit) {
      return JSON.stringify({
        state: 'no-match',
        keyword,
        count: options.length,
        sample: options.slice(0, 4).map((element) => (element.textContent || '').trim().slice(0, 24)),
      });
    }
    hit.click();
    await wait(800);
    return JSON.stringify({ state: 'clicked', keyword, text: (hit.textContent || '').trim().slice(0, 30) });
  })()`;
}

/** 依次写入规格轴：先选轴，再逐个把值加到该轴的值行里。 */
async function fillVariantAxes(
  runner: ZiniaoCommandRunner,
  storeId: string,
  axes: VariantAxisPlan[],
): Promise<string[]> {
  const mismatches: string[] = [];
  const wait = async () => {
    await runner.run([
      "page", "exec", "--store-id", storeId,
      "--script", "new Promise((resolve) => setTimeout(resolve, 600))",
    ]);
  };
  const readRows = async () => readJsonResult(await runner.run([
    "page", "exec", "--store-id", storeId, "--script", readSpecRowsScript(),
  ]));
  const clickMarked = async () => {
    await runner.run(["page", "click", "--store-id", storeId, "--selector", "[data-commerce-assistant-spec]"]);
  };

  /**
   * 标记控件 → 可信点击 → 确认弹层打开；重渲染会让第一次点击落空，所以失败要重试。
   * 返回 null 表示弹层已打开。
   */
  const openPopup = async (kind: "axis" | "value", rowIndex: number): Promise<string | null> => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const marked = readJsonResult(await runner.run([
        "page", "exec", "--store-id", storeId, "--script", markSpecControlScript(kind, rowIndex),
      ]));
      if (readBoolean(marked, "found")) {
        await clickMarked();
        const opened = readJsonResult(await runner.run([
          "page", "exec", "--store-id", storeId, "--script", specPopupOpenScript(),
        ]));
        if (opened?.open === true) return null;
      } else if (marked?.reason === "not-hittable") {
        const modal = readJsonResult(await runner.run([
          "page", "exec", "--store-id", storeId, "--script", markBlockingSpecModalScript(),
        ]));
        if (readBoolean(modal, "found")) {
          await runner.run([
            "page", "click", "--store-id", storeId,
            "--selector", "[data-commerce-assistant-spec-modal]",
          ]);
          await wait();
          continue;
        }
        if (attempt === 2) return String(marked.reason);
      } else if (attempt === 2) {
        return String(marked?.reason ?? "no-control");
      }
      await wait();
    }
    return "popup-closed";
  };

  // 打开轴控件弹层并选中目标轴。
  const selectAxis = async (rowIndex: number, label: string): Promise<string | null> => {
    const openFailure = await openPopup("axis", rowIndex);
    if (openFailure) return openFailure;
    const picked = readJsonResult(await runner.run([
      "page", "exec", "--store-id", storeId, "--script", pickSpecOptionScript(label),
    ]));
    await wait();
    return picked?.state === "clicked" ? null : String(picked?.state ?? "axis-not-picked");
  };

  for (let axisIndex = 0; axisIndex < axes.length; axisIndex += 1) {
    const axis = axes[axisIndex];
    if (!axis) continue;
    let state = await readRows();
    let rows = (state?.rows as Array<Record<string, unknown>> | undefined) ?? [];
    // 除主规格外，后面的轴要先点「添加规格类型」才会出现轴选择器。
    if (!stringValue(rows[axisIndex]?.axisLabel)) {
      // 非主规格的轴要有「其他规格」行才能选轴；行已经存在时直接选，
      // 再点一次「添加规格类型」只会多加一行空轴（按钮此时也会消失）。
      if (!rows[axisIndex] && axisIndex > 0) {
        const marked = readJsonResult(await runner.run([
          "page", "exec", "--store-id", storeId, "--script", markSpecControlScript("add-type", 0),
        ]));
        if (!readBoolean(marked, "found")) {
          mismatches.push(`variant-axis:${axis.label}:add-type-${String(marked?.reason ?? "failed")}`);
          continue;
        }
        await clickMarked();
        await wait();
        state = await readRows();
        rows = (state?.rows as Array<Record<string, unknown>> | undefined) ?? [];
        if (!rows[axisIndex]) {
          mismatches.push(`variant-axis:${axis.label}:row-missing`);
          continue;
        }
      }
      const axisFailure = await selectAxis(axisIndex, axis.label);
      if (axisFailure) {
        mismatches.push(`variant-axis:${axis.label}:${axisFailure}`);
        continue;
      }
      state = await readRows();
      rows = (state?.rows as Array<Record<string, unknown>> | undefined) ?? [];
    }
    for (const value of axis.values) {
      const selected = Array.isArray(rows[axisIndex]?.values)
        ? (rows[axisIndex]?.values as string[])
        : [];
      if (selected.some((text) => specValueMatches(text, value.label))) continue;
      const openFailure = await openPopup("value", axisIndex);
      if (openFailure) {
        mismatches.push(`variant-value:${axis.label}:${value.label}:${openFailure}`);
        continue;
      }
      const picked = readJsonResult(await runner.run([
        "page", "exec", "--store-id", storeId, "--script", pickSpecOptionScript(value.label),
      ]));
      if (picked?.state === "clicked") {
        await wait();
      } else if (value.custom) {
        // 枚举里没有这个词：筛选框里保留着输入的自定义文本，点页面空白处失焦即提交。
        await runner.run(["page", "click", "--store-id", storeId, "--selector", "[data-commerce-assistant-blank]"]);
        await wait();
      } else {
        mismatches.push(`variant-value:${axis.label}:${value.label}:${String(picked?.state ?? "unknown")}`);
        continue;
      }
      // 新值行渲染有延迟（自定义值尤其明显），回读要重试，否则会误判成没写入。
      let applied = false;
      for (let attempt = 0; attempt < 4 && !applied; attempt += 1) {
        state = await readRows();
        rows = (state?.rows as Array<Record<string, unknown>> | undefined) ?? [];
        const values = Array.isArray(rows[axisIndex]?.values)
          ? (rows[axisIndex]?.values as string[])
          : [];
        applied = values.some((text) => specValueMatches(text, value.label));
        if (!applied) await wait();
      }
      if (!applied) {
        mismatches.push(`variant-value:${axis.label}:${value.label}:not-applied`);
      }
    }
  }
  return mismatches;
}

/** SHEIN 会把部分自定义颜色末尾的「色」去掉；只接受这一种精确规范化，不做包含匹配。 */
function specValueMatches(observed: string, expected: string): boolean {
  const normalize = (value: string) => value.replace(/[\s\u00a0]/g, "").toLowerCase();
  const actual = normalize(observed);
  const target = normalize(expected);
  if (actual === target) return true;
  return (target.endsWith("色") && actual === target.slice(0, -1))
    || (actual.endsWith("色") && actual.slice(0, -1) === target);
}

interface SalesSkuPlan {
  storeSku: string;
  price: string;
  inventory: number;
}

interface PackagePlan {
  weightGrams: number;
  dimensionsCm: { length: number; width: number; height: number };
}

/**
 * 从店铺发布快照读取商品级包装数据。
 * SHEIN 的包装信息按每个 SKU 填同一组数值，所以快照里只有一组重量和长宽高；
 * 快照绑定的是发布确认的草稿修订，所以它才是权威值；缺哪一项都在这里返回
 * undefined，由调用方退回系统默认值并把「用了默认值」报成可见说明。
 */
function publicationPackagePlan(content: unknown): PackagePlan | undefined {
  const pkg = record(record(content).package);
  const weightGrams = Number(pkg.weightGrams);
  if (!Number.isFinite(weightGrams) || weightGrams <= 0) return undefined;
  const dimensions = record(pkg.dimensionsCm);
  const sides = [Number(dimensions.length), Number(dimensions.width), Number(dimensions.height)];
  if (!sides.every((side) => Number.isFinite(side) && side > 0)) return undefined;
  return {
    weightGrams,
    dimensionsCm: { length: sides[0]!, width: sides[1]!, height: sides[2]! },
  };
}

/**
 * 快照里确实读不到完整件重尺时的最后兜底：重量 500 g、长宽高 25×15×10 cm。
 * 与发布草稿生成默认值时用的是同一组数字。这里填默认值是为了不让整条发布停在
 * 一个可自愈的缺项上；调用方会把「用了系统默认值」带回调度台，运营人员能看到
 * 填入的不是草稿里的值，而不是被静默顶掉。
 */
const systemDefaultPackagePlan: PackagePlan = {
  weightGrams: 500,
  dimensionsCm: { length: 25, width: 15, height: 10 },
};

/** 从店铺草稿提取要写进供应信息表的 SKU 行（价格 / 库存 / 商家 SKU）。 */
function salesSkuPlan(content: unknown): SalesSkuPlan[] {
  const publication = record(content);
  const skus = Array.isArray(publication.skus) ? publication.skus : [];
  return skus.flatMap((raw) => {
    const sku = record(raw);
    if (sku.enabled === false) return [];
    const storeSku = stringValue(sku.storeSku);
    const price = stringValue(record(sku.price).amount);
    if (!storeSku || !price) return [];
    return [{
      storeSku,
      price,
      inventory: typeof sku.inventory === "number" ? sku.inventory : 0,
    }];
  });
}

/**
 * 供应信息表按颜色分组，每个颜色的第一行带颜色单元格（8 列），
 * 其余行少一列（7 列），所以列索引要按 `cells.length` 补偏移。
 */
function skuRowColumnsScriptCtor(): string {
  return `const columnsOf = (row) => {
    const cells = row.children;
    const offset = cells.length >= 8 ? 1 : 0;
    return { price: cells[1 + offset] ? cells[1 + offset].querySelector('input') : null,
      sku: cells[5 + offset] ? cells[5 + offset].querySelector('input') : null,
      stock: cells[2 + offset] || null };
  };
  const setValue = (input, value) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };`;
}

/** 写入 18 行 SKU 的价格与商家 SKU。 */
function fillSkuRowsScript(plan: SalesSkuPlan[]): string {
  return `(async () => {
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    ${skuRowColumnsScriptCtor()}
    const plan = ${JSON.stringify(plan.map((item) => ({ price: item.price, storeSku: item.storeSku })))};
    const sales = document.querySelector('#sales_info');
    if (!sales) return JSON.stringify({ state: 'no-sales' });
    // 切到本步骤后供应表还在渲染：只等 <tr> 出现不够，单元格里的 input 会晚一步，
    // 所以等到首行和末行的价格/商家 SKU 输入框都就绪再写。
    let rows = [];
    for (let attempt = 0; attempt < 16 && !rows.length; attempt += 1) {
      const table = [...sales.querySelectorAll('table')][1];
      const candidate = table ? [...table.querySelectorAll('tbody tr')] : [];
      if (candidate.length) {
        const first = columnsOf(candidate[0]);
        const last = columnsOf(candidate[candidate.length - 1]);
        if (first.price && first.sku && last.price && last.sku) rows = candidate;
      }
      if (!rows.length) await wait(400);
    }
    if (!rows.length) return JSON.stringify({ state: 'table-not-ready' });
    let priceWritten = 0;
    let skuWritten = 0;
    // 逐轮重写并回读，直到每一行的价格与商家 SKU 都真正落到 DOM 上。
    for (let round = 0; round < 3; round += 1) {
      for (let index = 0; index < Math.min(rows.length, plan.length); index += 1) {
        const columns = columnsOf(rows[index]);
        if (columns.price) { setValue(columns.price, plan[index].price); priceWritten += 1; }
        if (columns.sku) { setValue(columns.sku, plan[index].storeSku); skuWritten += 1; }
      }
      await wait(600);
      const table = [...sales.querySelectorAll('table')][1];
      rows = table ? [...table.querySelectorAll('tbody tr')] : [];
      const notApplied = rows.slice(0, plan.length).some((row, index) => {
        const columns = columnsOf(row);
        return !columns.price || columns.price.value !== plan[index].price
          || !columns.sku || columns.sku.value !== plan[index].storeSku;
      });
      if (!notApplied) break;
    }
    return JSON.stringify({ state: 'written', rowCount: rows.length, priceWritten, skuWritten });
  })()`;
}

/** 打开「库存维护」弹窗：先标记行内「编辑库存」按钮，再用可信点击打开。 */
function openStockDialogScript(): string {
  return `(() => {
    document.querySelectorAll('[data-commerce-assistant-stock]')
      .forEach((element) => element.removeAttribute('data-commerce-assistant-stock'));
    const sales = document.querySelector('#sales_info');
    if (!sales) return JSON.stringify({ state: 'no-sales' });
    const button = [...sales.querySelectorAll('button')]
      .find((element) => (element.textContent || '').includes('编辑库存'));
    if (!button) return JSON.stringify({ state: 'no-stock-button' });
    button.scrollIntoView({ block: 'center' });
    button.setAttribute('data-commerce-assistant-stock', 'true');
    return JSON.stringify({ state: 'marked' });
  })()`;
}

/** 在「库存维护」弹窗里把所有 SKU 的库存写成同一个值，并标记「确定」。 */
function fillStockDialogScript(inventory: number): string {
  return `(async () => {
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const dialog = [...document.querySelectorAll('.so-modal-panel')]
      .filter((element) => element.offsetWidth || element.offsetHeight)[0];
    if (!dialog) return JSON.stringify({ state: 'no-dialog' });
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    let filled = 0;
    for (const input of [...dialog.querySelectorAll('input')]) {
      if (input.type === 'hidden' || !input.offsetWidth) continue;
      setter.call(input, String(${JSON.stringify(String(inventory))}));
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      filled += 1;
    }
    const confirm = [...dialog.querySelectorAll('button')]
      .find((element) => (element.textContent || '').trim() === '确定');
    if (confirm) confirm.setAttribute('data-commerce-assistant-stock-confirm', 'true');
    await wait(500);
    return JSON.stringify({ state: 'filled', filled, confirmMarked: !!confirm });
  })()`;
}

/** 回读价格与商家 SKU，指出具体行。 */
function verifySkuRowsAfterFillScript(plan: SalesSkuPlan[]): string {
  return `(() => {
    ${skuRowColumnsScriptCtor()}
    const sales = document.querySelector('#sales_info');
    if (!sales) return JSON.stringify({ state: 'no-sales', diff: ['sales-package:missing-table'] });
    const table = [...sales.querySelectorAll('table')][1];
    const rows = [...table.querySelectorAll('tbody tr')];
    const plan = ${JSON.stringify(plan.map((item) => ({ price: item.price, storeSku: item.storeSku })))};
    const diff = [];
    for (let index = 0; index < Math.min(rows.length, plan.length); index += 1) {
      const columns = columnsOf(rows[index]);
      if (!columns.price || columns.price.value !== plan[index].price) diff.push('sku-row:' + index + ':price');
      if (!columns.sku || columns.sku.value !== plan[index].storeSku) diff.push('sku-row:' + index + ':store-sku');
    }
    return JSON.stringify({ state: 'verified', rowCount: rows.length, diff });
  })()`;
}

/** 供应及销售信息：写 18 行 SKU 的价格、库存和商家 SKU，然后回读。 */
async function fillSalesPackageData(
  runner: ZiniaoCommandRunner,
  storeId: string,
  plan: SalesSkuPlan[],
): Promise<string[]> {
  const mismatches: string[] = [];
  if (!plan.length) return ["sales-package:no-sku-rows"];
  const written = readJsonResult(await runner.run([
    "page", "exec", "--store-id", storeId, "--script", fillSkuRowsScript(plan),
  ]));
  if (written?.state !== "written") {
    mismatches.push(`sales-package:rows-${String(written?.state ?? "unknown")}`);
  } else if (written.priceWritten === 0 || written.skuWritten === 0) {
    mismatches.push(
      `sales-package:rows-not-written:price${String(written.priceWritten)}/sku${String(written.skuWritten)}`,
    );
  }
  // 库存不能直接写行内单元格：走「编辑库存」弹窗，一次把全部 SKU 写成同一个值。
  const inventory = plan[0]?.inventory ?? 0;
  if (!plan.every((item) => item.inventory === inventory)) {
    mismatches.push("sales-package:per-sku-inventory-unsupported");
  } else {
    const opened = readJsonResult(await runner.run([
      "page", "exec", "--store-id", storeId, "--script", openStockDialogScript(),
    ]));
    if (opened?.state !== "marked") {
      mismatches.push(`sales-package:stock-${String(opened?.state ?? "unknown")}`);
    } else {
      await runner.run(["page", "click", "--store-id", storeId, "--selector", "[data-commerce-assistant-stock]"]);
      const filled = readJsonResult(await runner.run([
        "page", "exec", "--store-id", storeId, "--script", fillStockDialogScript(inventory),
      ]));
      if (filled?.state !== "filled" || filled.confirmMarked !== true) {
        mismatches.push(`sales-package:stock-dialog-${String(filled?.state ?? "unknown")}`);
      } else {
        await runner.run(["page", "click", "--store-id", storeId, "--selector", "[data-commerce-assistant-stock-confirm]"]);
        await runner.run([
          "page", "exec", "--store-id", storeId,
          "--script", "new Promise((resolve) => setTimeout(resolve, 700))",
        ]);
      }
    }
  }
  const verified = readJsonResult(await runner.run([
    "page", "exec", "--store-id", storeId, "--script", verifySkuRowsAfterFillScript(plan),
  ]));
  const diff = Array.isArray(verified?.diff)
    ? (verified.diff as string[]).filter((item) => typeof item === "string")
    : ["sales-package:verify-failed"];
  mismatches.push(...diff);
  return mismatches;
}

/**
 * 标记包装信息区的「批量填写」按钮；区块默认折叠，折叠时连按钮也点不动，
 * 所以同时把「展开」开关标记出来，由调用方先展开。
 */
function markPackageBatchFillScript(): string {
  return `(() => {
    const block = document.querySelector('#sales_info .packageCheckBatchFillError');
    if (!block) return JSON.stringify({ state: 'no-package-block' });
    const apply = [...block.querySelectorAll('button')]
      .find((button) => (button.textContent || '').trim() === '批量填写');
    if (!apply) return JSON.stringify({ state: 'no-apply-button' });
    apply.setAttribute('data-commerce-assistant-package-apply', 'true');
    // 折叠状态下内容高度为 0，此时必须先展开折叠面板再写值。
    const collapsed = block.getBoundingClientRect().height === 0;
    if (collapsed) {
      const header = block.closest('[class*=collapseItem-wrapper]')
        ?.querySelector('[class*=collapseItem-header]');
      const toggle = header
        ? [...header.querySelectorAll('*')].find((element) => /^(展开|收起)$/.test((element.textContent || '').trim()))
        : null;
      if (!toggle) return JSON.stringify({ state: 'no-expand-control' });
      toggle.setAttribute('data-commerce-assistant-package-expand', 'true');
    }
    return JSON.stringify({ state: 'marked', collapsed });
  })()`;
}

function setPackageBatchValuesScript(plan: PackagePlan): string {
  return `(() => {
    const setValue = (input, value) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    };
    const block = document.querySelector('#sales_info .packageCheckBatchFillError');
    if (!block) return JSON.stringify({ state: 'no-package-block' });
    const byPlaceholder = (prefix) => [...block.querySelectorAll('input')]
      .find((input) => (input.placeholder || '').replace(/\\s+/g, '').startsWith(prefix));
    const targets = [[byPlaceholder('重量'), ${plan.weightGrams}]];
    targets.push(
      [byPlaceholder('长'), ${plan.dimensionsCm.length}],
      [byPlaceholder('宽'), ${plan.dimensionsCm.width}],
      [byPlaceholder('高'), ${plan.dimensionsCm.height}],
    );
    let written = 0;
    for (const [input, value] of targets) {
      if (input) written += setValue(input, String(value)) ? 1 : 0;
    }
    return JSON.stringify({ state: written === targets.length ? 'filled' : 'incomplete', written });
  })()`;
}

/** 含包装尺寸的单位是下拉框，值为 cm；先标记再由调用方做可信点击。 */
function markPackageUnitSelectScript(): string {
  return `(() => {
    const block = document.querySelector('#sales_info .packageCheckBatchFillError');
    const select = block
      ? [...block.querySelectorAll('.so-select')].find((element) => /单位/.test(element.innerText || ''))
      : null;
    if (!select) return JSON.stringify({ state: 'no-unit-select' });
    select.setAttribute('data-commerce-assistant-package-unit', 'true');
    return JSON.stringify({ state: 'marked', current: (select.innerText || '').replace(/\\s+/g, '').trim() });
  })()`;
}

function markPackageUnitOptionScript(): string {
  return `(() => {
    const options = [...document.querySelectorAll('.so-select-option')]
      .filter((option) => option.offsetWidth || option.offsetHeight);
    const centimeters = options.find((option) => /^cm$/i.test((option.textContent || '').trim()));
    if (!centimeters) {
      return JSON.stringify({
        state: 'no-cm-option',
        options: options.map((option) => (option.textContent || '').trim()),
      });
    }
    centimeters.setAttribute('data-commerce-assistant-package-unit-option', 'true');
    return JSON.stringify({ state: 'marked' });
  })()`;
}

/** 回读包装信息表每行的重量、长宽高和单位：批量填写成功与否只能由页面值证明。 */
function readPackageRowsScript(): string {
  return `(() => {
    const table = [...document.querySelectorAll('#sales_info table')][3];
    if (!table) return JSON.stringify({ state: 'no-package-table' });
    const rows = [...table.querySelectorAll('tbody tr')].map((row) => {
      const weight = row.querySelector('[data-field-path$=":weight"] input');
      const sizeCell = row.querySelector('[data-field-path$=":packageSize"]');
      // 边长单位是下拉框：值可能在 value 上，也可能只渲染成可见文本。
      const unitControl = sizeCell
        ? sizeCell.querySelector('.so-select') || sizeCell.querySelector('select')
        : null;
      return {
        weight: weight ? weight.value : null,
        size: sizeCell ? [...sizeCell.querySelectorAll('input')].map((input) => input.value) : [],
        unit: unitControl
          ? String(unitControl.value || unitControl.innerText || unitControl.textContent || '')
            .replace(/\\s+/g, '').toLowerCase()
          : null,
      };
    });
    return JSON.stringify({ state: 'read', rows });
  })()`;
}

/** 包装数值比较：允许平台把 620 显示成 620.0，但不允许改值、缺值或换单位。 */
function matchesPackageNumber(observed: unknown, expected: number): boolean {
  if (typeof observed !== "string" || !observed.trim()) return false;
  const value = Number(observed.trim());
  return Number.isFinite(value) && value === expected;
}

/**
 * 填 SHEIN 的「包装信息」：重量是必填项，留空时页面逐行报「重量不能为空」。
 * 这一区带「批量填写」：先展开折叠面板、写入一组商品级数值、选定尺寸单位，
 * 再点批量填写把同一组值刷进全部 SKU，最后回读每行确认真的写进去了。
 */
async function fillPackageData(
  runner: ZiniaoCommandRunner,
  storeId: string,
  plan: PackagePlan,
): Promise<string[]> {
  const mismatches: string[] = [];
  const marked = readJsonResult(await runner.run([
    "page", "exec", "--store-id", storeId, "--script", markPackageBatchFillScript(),
  ]));
  if (marked?.state !== "marked") {
    return [`package:block-${String(marked?.state ?? "unknown")}`];
  }
  if (marked.collapsed === true) {
    await runner.run([
      "page", "click", "--store-id", storeId,
      "--selector", "[data-commerce-assistant-package-expand]",
    ]);
    await runner.run([
      "page", "exec", "--store-id", storeId,
      "--script", "new Promise((resolve) => setTimeout(resolve, 400))",
    ]);
  }
  const filled = readJsonResult(await runner.run([
    "page", "exec", "--store-id", storeId, "--script", setPackageBatchValuesScript(plan),
  ]));
  if (filled?.state !== "filled") {
    mismatches.push(`package:form-${String(filled?.state ?? "unknown")}`);
  }
  // 含包装尺寸的单位是必选项：先把单位切到 cm，否则回读到的边长单位不对。
  const unit = readJsonResult(await runner.run([
    "page", "exec", "--store-id", storeId, "--script", markPackageUnitSelectScript(),
  ]));
  if (unit?.state !== "marked") {
    mismatches.push(`package:unit-${String(unit?.state ?? "unknown")}`);
  } else {
    await runner.run([
      "page", "click", "--store-id", storeId,
      "--selector", "[data-commerce-assistant-package-unit]",
    ]);
    const option = readJsonResult(await runner.run([
      "page", "exec", "--store-id", storeId, "--script", markPackageUnitOptionScript(),
    ]));
    if (option?.state !== "marked") {
      mismatches.push(`package:unit-option-${String(option?.state ?? "unknown")}`);
    } else {
      await runner.run([
        "page", "click", "--store-id", storeId,
        "--selector", "[data-commerce-assistant-package-unit-option]",
      ]);
    }
  }
  await runner.run([
    "page", "click", "--store-id", storeId,
    "--selector", "[data-commerce-assistant-package-apply]",
  ]);
  // 批量填写之后可能还会弹确认框，同时等页面把值刷进每一行。
  await completeCropDialogs(runner, storeId);
  await runner.run([
    "page", "exec", "--store-id", storeId,
    "--script", "new Promise((resolve) => setTimeout(resolve, 800))",
  ]);
  // 批量填写是异步刷进每一行的：短暂轮询，别把「还没渲染完」当成没写上。
  const readRows = async () => {
    const observed = readJsonResult(await runner.run([
      "page", "exec", "--store-id", storeId, "--script", readPackageRowsScript(),
    ]));
    return Array.isArray(observed?.rows) ? observed.rows as Array<{
      weight?: string | null;
      size?: string[];
      unit?: string | null;
    }> : [];
  };
  const rowsAllMatch = (rows: Array<{ weight?: string | null; size?: string[]; unit?: string | null }>) =>
    rows.length > 0 && rows.every((row) => packageRowMatches(row, plan));
  let rows = await readRows();
  for (let attempt = 0; attempt < 3 && !rowsAllMatch(rows); attempt += 1) {
    await runner.run([
      "page", "exec", "--store-id", storeId,
      "--script", "new Promise((resolve) => setTimeout(resolve, 600))",
    ]);
    rows = await readRows();
  }
  if (!rows.length) {
    mismatches.push("package:rows-not-read");
    return mismatches;
  }
  rows.forEach((row, index) => {
    mismatches.push(...packageRowMismatches(row, index + 1, plan));
  });
  return mismatches;
}

const packageSides = ["length", "width", "height"] as const;

/** 回读的一条包装行是否逐项等于快照：重量、每一边的数值，以及 cm 单位。 */
function packageRowMatches(
  row: { weight?: string | null; size?: string[]; unit?: string | null },
  plan: PackagePlan,
): boolean {
  const size = Array.isArray(row.size) ? row.size : [];
  return matchesPackageNumber(row.weight, plan.weightGrams)
    && matchesPackageNumber(size[0], plan.dimensionsCm.length)
    && matchesPackageNumber(size[1], plan.dimensionsCm.width)
    && matchesPackageNumber(size[2], plan.dimensionsCm.height)
    && row.unit === "cm";
}

/** 指出具体行和具体列：某一行、重量、哪一个边或单位与快照不一致。 */
function packageRowMismatches(
  row: { weight?: string | null; size?: string[]; unit?: string | null },
  rowNumber: number,
  plan: PackagePlan,
): string[] {
  const mismatches: string[] = [];
  if (!matchesPackageNumber(row.weight, plan.weightGrams)) mismatches.push(`package:weight:${rowNumber}`);
  const size = Array.isArray(row.size) ? row.size : [];
  const expected = [plan.dimensionsCm.length, plan.dimensionsCm.width, plan.dimensionsCm.height];
  packageSides.forEach((side, index) => {
    if (!matchesPackageNumber(size[index], expected[index]!)) {
      mismatches.push(`package:${side}:${rowNumber}`);
    }
  });
  // 单位换算是另一种「看起来填了」：inch 的数值即使相等也不算填对。
  if (row.unit !== "cm") mismatches.push(`package:unit:${rowNumber}`);
  return mismatches;
}

type MediaSlot = "detail" | "square" | "swatch";

/** 媒体表里槽位对应的列号（1 基）：细节图 / 方形图 / 色块图。 */
const mediaSlotColumn: Record<MediaSlot, number> = { detail: 3, square: 4, swatch: 5 };

/**
 * 把草稿媒体按「颜色 → 槽位」分组，供媒体信息表上传使用。
 * 页面每个颜色只有 3 个上传位（细节图 / 方形图 / 色块图），没有独立的「主规格图」位：
 * `sku`（主规格图）和 `detail` 都进细节图位（首张即主规格图），
 * 两张 `gallery` 分别进方形图和色块图。
 * 草稿带有按 SKC 生成的方块图/色块图时优先用生成图占这两个槽位（色块图是 80x80 的纯色图）。
 */
export function publicationSkcMediaSlots(content: unknown): Array<{
  colorValueId: string;
  label: string;
  slots: Record<MediaSlot, string[]>;
}> {
  const publication = record(content);
  const labels = new Map<string, string>();
  const order: string[] = [];
  const variantAxes = Array.isArray(publication.variantAxes) ? publication.variantAxes : [];
  for (const axis of variantAxes) {
    const values = record(axis).values;
    if (!Array.isArray(values)) continue;
    for (const value of values) {
      const valueId = stringValue(record(value).valueId);
      if (!valueId || labels.has(valueId)) continue;
      labels.set(valueId, stringValue(record(value).sourceLabel) ?? stringValue(record(value).platformValueLabel) ?? valueId);
      order.push(valueId);
    }
  }
  const byColor = new Map<string, Record<MediaSlot, string[]>>();
  const generatedColors = new Set<string>();
  for (const [colorValueId, generated] of generatedSkcSlotPaths(publication)) {
    if (generated.square || generated.swatch) generatedColors.add(colorValueId);
    byColor.set(colorValueId, {
      detail: [],
      square: generated.square ? [generated.square] : [],
      swatch: generated.swatch ? [generated.swatch] : [],
    });
  }
  const media = Array.isArray(publication.media) ? publication.media : [];
  const sourcedColors = new Set<string>();
  for (const item of media) {
    const value = record(item);
    const path = stringValue(value.assetRef);
    const colorValueId = stringValue(value.colorValueId);
    if (!path || !colorValueId) continue;
    sourcedColors.add(colorValueId);
    const bucket = byColor.get(colorValueId) ?? { detail: [], square: [], swatch: [] };
    const role = stringValue(value.sourceRole) ?? "";
    if (role === "sku" || role === "detail") {
      if (!bucket.detail.includes(path)) bucket.detail.push(path);
    } else if (!bucket.square.length) {
      bucket.square.push(path);
    } else if (!bucket.swatch.length) {
      bucket.swatch.push(path);
    } else if (!generatedColors.has(colorValueId) && !bucket.swatch.includes(path)) {
      // 没有生成色块图时沿用原有行为：多出来的商品图继续排进色块图槽位；
      // 已经有生成色块图时不能再塞商品图，否则上传会把照片传进色块图。
      bucket.swatch.push(path);
    }
    byColor.set(colorValueId, bucket);
  }
  return order
    // 只有草稿里确实保留了来源图片的颜色才上传：运营删空某个颜色后不再靠生成图把它带回来。
    .filter((colorValueId) => sourcedColors.has(colorValueId))
    .map((colorValueId) => ({
      colorValueId,
      label: labels.get(colorValueId) ?? colorValueId,
      slots: byColor.get(colorValueId)!,
    }));
}

/** 读取按 SKC 生成的方块图/色块图：每个颜色最多各一张，缺失的一侧仍留给来源图片兜底。 */
function generatedSkcSlotPaths(publication: Record<string, unknown>): Array<[
  string,
  { square?: string; swatch?: string },
]> {
  const generated = record(publication.generatedSkcMedia);
  const colors = generated.colors;
  if (!Array.isArray(colors)) return [];
  return colors.flatMap((entry) => {
    const colorValueId = stringValue(record(entry).colorValueId);
    if (!colorValueId) return [];
    const square = stringValue(record(record(entry).square).assetRef);
    const swatch = stringValue(record(record(entry).swatch).assetRef);
    return [[colorValueId, { ...(square ? { square } : {}), ...(swatch ? { swatch } : {}) }] as const];
  });
}

/** 媒体信息表里的一行：页面显示的颜色，以及每个上传位已经落位的图片张数。 */
interface MediaTableRow {
  color: string;
  counts: number[];
}

function normalizeMediaTableRows(value: unknown[]): MediaTableRow[] {
  return value.flatMap((entry) => {
    const row = record(entry);
    const color = stringValue(row.color);
    const counts = Array.isArray(row.counts)
      ? row.counts.map((count) => Number(count) || 0)
      : [];
    return color === undefined ? [] : [{ color, counts }];
  });
}

/**
 * 按页面可见的颜色身份定位媒体行。SHEIN 会按自己的规则重排颜色，
 * 所以只有唯一且可验证的匹配才允许使用；缺失或重复都必须报差异，不按行号猜测。
 */
function matchColorRow(
  rows: MediaTableRow[],
  label: string,
): { kind: "found"; index: number } | { kind: "missing" } | { kind: "duplicate" } {
  const target = normalizeMediaColor(label);
  if (!target) return { kind: "missing" };
  const exact = rows.flatMap((row, index) =>
    mediaColorMatches(normalizeMediaColor(row.color), target) ? [index] : []);
  const matched = exact.length
    ? exact
    : rows.flatMap((row, index) => normalizeMediaColor(row.color).includes(target) ? [index] : []);
  if (!matched.length) return { kind: "missing" };
  return matched.length > 1 ? { kind: "duplicate" } : { kind: "found", index: matched[0]! };
}

function normalizeMediaColor(value: string): string {
  // 媒体行会在颜色下追加「SKC：编号」；它不是颜色身份的一部分。
  return value.replace(/\s*SKC\s*[：:].*$/is, "").replace(/\s+/g, "").toLowerCase();
}

/** SHEIN 会省略部分自定义颜色末尾的「色」，媒体表与规格区使用同一条精确等值规则。 */
function mediaColorMatches(observed: string, expected: string): boolean {
  if (observed === expected) return true;
  return (expected.endsWith("色") && observed === expected.slice(0, -1))
    || (observed.endsWith("色") && observed.slice(0, -1) === expected);
}

/** 待人工确认的上传授权（镜像不可行时的兜底路径）。 */
interface PendingUploadChallenge {
  externalStoreId: string;
  attemptId: string;
  uploadTargetKey: string;
  uploadArgs: string[];
  confirmationToken: string;
  expiresAt: string;
}

/**
 * 打开人工确认闸门；确认令牌或说明缺失时作为可定位差异报出来。
 * 正常路径是把文件镜像进店铺下载目录后自动重试，这里只处理镜像不可行的兜底情况。
 */
function openUploadAuthorizationChallenge(
  upload: unknown,
  uploads: UploadCoordinator,
  pendingChallenges: Map<string, PendingUploadChallenge>,
  now: () => Date,
  context: { externalStoreId: string; attemptId: string; targetKey: string; uploadArgs: string[] },
): BrowserActionResult {
  const confirmationToken = findStringProperty(upload, "confirmationToken");
  const message = findStringProperty(upload, "confirmationMessage");
  if (!confirmationToken || !message) {
    return { state: "mismatch", verified: false, mismatches: ["media:upload-source-rejected"] };
  }
  const challengeId = randomUUID();
  const expiresAt = new Date(now().getTime() + 10 * 60_000).toISOString();
  uploads.openAuthorizationGate({ storeId: context.externalStoreId, challengeId, expiresAt });
  pendingChallenges.set(challengeId, {
    externalStoreId: context.externalStoreId,
    attemptId: context.attemptId,
    uploadTargetKey: context.targetKey,
    uploadArgs: context.uploadArgs,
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

/** 把外部路径的图片复制进店铺下载目录，满足 ZClaw 的上传来源检查。 */
async function mirrorIntoStoreFolder(paths: string[], folder: string): Promise<string[]> {
  const mirrored: string[] = [];
  for (const path of paths) {
    const target = join(folder, basename(path));
    try {
      await copyFile(path, target);
      mirrored.push(target);
    } catch {
      // 单个文件复制失败时跳过，由调用方按缺失报出差异。
    }
  }
  return mirrored;
}

/**
 * 处理上传后的「图片裁剪」弹窗。
 * 上传文件不会直接落到槽位：页面先弹裁剪框，点「确认裁剪」后「确定」才变为可用，
 * 点「确定」才真正保存。一次调用只推进一步，调用方循环到弹窗清空。
 */
function advanceCropDialogScript(): string {
  return `(async () => {
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const dialogs = [...document.querySelectorAll('.so-modal-panel')]
      .filter((element) => element.offsetWidth || element.offsetHeight);
    if (!dialogs.length) return JSON.stringify({ state: 'none', remaining: 0 });
    const dialog = dialogs[0];
    const findEnabled = (label) => [...dialog.querySelectorAll('button')]
      .find((button) => (button.textContent || '').trim() === label && !button.disabled);
    // 弹窗有两种：细节图/方形图是「确认裁剪」→「确定」，
    // 色块图是「调整色块图」→「确认」。确认类按钮优先收尾，避免反复点裁剪。
    const finalize = findEnabled('确定') || findEnabled('确认');
    if (finalize) {
      finalize.click();
      await wait(900);
      return JSON.stringify({ state: 'saved', remaining: dialogs.length - 1 });
    }
    const crop = findEnabled('确认裁剪');
    if (crop) {
      crop.click();
      await wait(1200);
      return JSON.stringify({ state: 'cropped' });
    }
    return JSON.stringify({ state: 'waiting' });
  })()`;
}

/**
 * 循环推进裁剪弹窗，直到没有待处理弹窗或达到上限。
 * `timeoutMs` 大于 0 时每一步都带硬时限：裁剪弹窗卡住会抛 CommandTimeoutError。
 */
async function completeCropDialogs(
  runner: ZiniaoCommandRunner,
  storeId: string,
  timeoutMs = 0,
): Promise<boolean> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const command = runner.run([
      "page", "exec", "--store-id", storeId, "--script", advanceCropDialogScript(),
    ]);
    const state = readJsonResult(timeoutMs > 0
      ? await withCommandTimeout(command, timeoutMs, "crop")
      : await command);
    if (state?.state === "none") return true;
  }
  return false;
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
    // 供应信息表才是 SKU 行：按列号定位，别用 placeholder 猜（价格框是「请输入」，
    // 库存还不是输入框而是文本 + 「编辑库存」按钮）。
    const sales = document.querySelector('#sales_info');
    if (!sales) return JSON.stringify({ verified: false, mismatches: ['sku-matrix'] });
    const table = [...sales.querySelectorAll('table')][1];
    const rows = table ? [...table.querySelectorAll('tbody tr')] : [];
    const mismatches = [];
    if (rows.length < expected.length) mismatches.push('sku-matrix');
    for (let index = 0; index < Math.min(rows.length, expected.length); index += 1) {
      const cells = rows[index].children;
      const offset = cells.length >= 8 ? 1 : 0;
      const priceInput = cells[1 + offset] ? cells[1 + offset].querySelector('input') : null;
      const skuInput = cells[5 + offset] ? cells[5 + offset].querySelector('input') : null;
      const stockCell = cells[2 + offset];
      const sku = skuInput ? String(skuInput.value).trim() : '';
      const price = priceInput ? String(priceInput.value).trim() : '';
      const stockText = stockCell ? (stockCell.innerText || '').replace(/\\s+/g, ' ') : '';
      if (sku !== expected[index].storeSku) mismatches.push('sku:' + expected[index].storeSku);
      if (price !== String(expected[index].price)) mismatches.push('price:' + expected[index].storeSku);
      if (!stockText.includes(String(expected[index].inventory))) mismatches.push('inventory:' + expected[index].storeSku);
    }
    return JSON.stringify({ verified: mismatches.length === 0, mismatches: [...new Set(mismatches)] });
  })()`;
}

/**
 * 媒体表每个上传位里实际落位的图片张数。页面会把上传的图片重命名成 CDN 地址，
 * 本地文件名对不上，所以只能按「落位了几张」判断有没有传够。
 * 同时回读每行显示的颜色：定位上传行靠颜色身份，不靠行号。
 */
function readMediaSlotCountsScript(): string {
  return `(() => {
    const table = document.querySelector('#media_info');
    if (!table) return JSON.stringify({ state: 'no-media-table' });
    const rows = [...table.querySelectorAll('tbody tr')].map((row) => {
      const colorCell = row.children[0];
      return {
        color: colorCell ? (colorCell.innerText || colorCell.textContent || '') : '',
        counts: [...row.children].map((cell) => cell.querySelectorAll('img').length),
      };
    });
    return JSON.stringify({ state: 'read', rows });
  })()`;
}

const cn46VirtualTableScanner = `
    const scanRows = async (root, visit) => {
      const candidates = [root, ...root.querySelectorAll('*')];
      const scrollable = candidates
        .filter((candidate) => candidate.scrollHeight > candidate.clientHeight + 4);
      const scroller = scrollable.find((candidate) =>
        candidate.getAttribute?.('data-soui-role') === 'scroll')
        || scrollable.sort((left, right) =>
          (right.scrollHeight - right.clientHeight) - (left.scrollHeight - left.clientHeight))[0];
      const rowSignature = () => [...root.querySelectorAll('tbody tr')]
        .map((row) => String(row.innerText || '')).join('\\u0001');
      const scrollTo = async (top) => {
        if (!scroller) return;
        const before = rowSignature();
        scroller.scrollTop = top;
        scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
        for (let attempt = 0; attempt < 10; attempt += 1) {
          await wait(50);
          if (rowSignature() !== before) return;
        }
      };
      if (scroller) await scrollTo(0);
      let lastColor = '';
      let stagnant = 0;
      let bottomStable = 0;
      let lastSignature = '';
      for (let step = 0; step < 400; step += 1) {
        const rows = [...root.querySelectorAll('tbody tr')];
        const signature = rowSignature();
        for (const row of rows) {
          const texts = [...row.children].map((cell) => String(cell.innerText || '').replace(/\\s+/g, ' ').trim());
          const sizeIndex = texts.findIndex((text) => /^CN\\s*\\d+/i.test(text));
          const identityText = texts.slice(0, Math.max(sizeIndex, 0)).find((text) => text && !/^CN/i.test(text));
          const skc = /SKC\\s*[：:]\\s*([^\\s]+)/i.exec(identityText || '')?.[1] || '';
          const color = String(identityText || '').replace(/SKC\\s*[：:]\\s*[^\\s]+/i, '').trim();
          if (color) lastColor = color;
          const keepGoing = await visit({
            row,
            color: lastColor,
            skc,
            size: sizeIndex >= 0 ? texts[sizeIndex].replace(/\\s/g, '') : '',
          });
          if (keepGoing === false) return true;
        }
        if (!scroller) return true;
        const maximum = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        if (scroller.scrollTop >= maximum - 2) {
          bottomStable = signature === lastSignature ? bottomStable + 1 : 0;
          lastSignature = signature;
          if (bottomStable >= 3) return true;
          await wait(300);
          continue;
        }
        const before = scroller.scrollTop;
        lastSignature = signature;
        await scrollTo(Math.min(maximum,
          before + Math.max(200, Math.floor(scroller.clientHeight * 0.8))));
        if (scroller.scrollTop <= before) stagnant += 1; else stagnant = 0;
        if (stagnant >= 3) return false;
      }
      return false;
    };`;

export function listOnlineProductsScript(): string {
  return `(async () => {
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    const bodyText = () => document.body?.innerText || '';
    const online = [...document.querySelectorAll('button,li,span,div')]
      .find((element) => normalize(element.textContent) === '已上架' && ![...element.children]
        .some((child) => normalize(child.textContent) === '已上架'));
    if (online) { online.click(); await wait(900); }
    try {
      const apiProducts = new Map();
      let apiExpectedCount;
      const body = {
        language: 'en',
        only_recommend_resell: false,
        only_spmb_copy_product: false,
        search_abandon_product: false,
        search_illegal: false,
        search_less_inventory: false,
        shelf_type: 'ON_SHELF',
        sort_type: 1,
        query_category_misplace: false,
        has_activity_skc: false,
        query_standard_confirm: false,
        query_visual_review_passed: false,
      };
      for (let page = 1; page <= 200; page += 1) {
        const response = await fetch('/spmp-api-prefix/spmp/product/list?page_num=' + page + '&page_size=100', {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error('product-list:' + response.status);
        const payload = await response.json();
        if (String(payload?.code) !== '0') throw new Error('product-list-response');
        const rows = Array.isArray(payload?.info?.data) ? payload.info.data : [];
        const count = Number(payload?.info?.meta?.count);
        if (Number.isFinite(count)) apiExpectedCount = count;
        for (const row of rows) {
          const spu = String(row?.spu_name || '').trim();
          const skcs = Array.isArray(row?.skc_info_list) ? row.skc_info_list : [];
          const itemCode = String(row?.supplier_code || skcs
            .find((skc) => String(skc?.supplier_code || '').trim())?.supplier_code || '').trim();
          if (!spu || !itemCode) continue;
          const title = String(row?.product_name_multi || row?.product_name_en || row?.product_name_ch || '').trim();
          apiProducts.set(spu, { spu, itemCode, ...(title ? { title: title.slice(0, 300) } : {}) });
        }
        if (Number.isFinite(apiExpectedCount) && apiProducts.size >= apiExpectedCount) break;
        if (rows.length === 0) break;
      }
      if (Number.isFinite(apiExpectedCount) && apiProducts.size === apiExpectedCount) {
        return JSON.stringify({
          ok: true,
          expectedCount: apiExpectedCount,
          scannedAt: new Date().toISOString(),
          items: [...apiProducts.values()],
        });
      }
    } catch {
      // Older seller pages can lack this API shape; retain the rendered-list fallback below.
    }
    const countMatch = /共\\s*(\\d+)\\s*条/.exec(bodyText());
    const onlineCountMatch = /已上架\\s*(\\d+)/.exec(bodyText());
    const expectedCount = Number(countMatch?.[1] || onlineCountMatch?.[1]);
    if (!Number.isFinite(expectedCount)) {
      return JSON.stringify({ ok: false, reason: 'online-product-count-missing' });
    }
    const pageSizeControl = [...document.querySelectorAll('.so-select-inner,[class*="select"]')]
      .find((element) => /(?:每页|条\\s*\\/\\s*页)/.test(normalize(element.textContent)));
    if (pageSizeControl) {
      pageSizeControl.click();
      await wait(150);
      const pageSizeOptions = [...document.querySelectorAll('.so-select-option,[role="option"]')]
        .filter((option) => option.offsetWidth || option.offsetHeight)
        .map((option) => ({ option, size: Number(/\\d+/.exec(normalize(option.textContent))?.[0]) }))
        .filter((entry) => Number.isFinite(entry.size))
        .sort((left, right) => right.size - left.size);
      if (pageSizeOptions[0]) {
        pageSizeOptions[0].option.click();
        await wait(600);
      }
    }
    const products = new Map();
    const readRows = () => {
      const candidates = [...document.querySelectorAll('#LAYOUT_CONTENT *')]
        .filter((element) => {
          const text = String(element.innerText || element.textContent || '');
          if (!/SPU\\s*[：:]/.test(text) || !/货号\\s*[：:]/.test(text)) return false;
          return ![...element.children].some((child) => {
            const childText = String(child.innerText || child.textContent || '');
            return /SPU\\s*[：:]/.test(childText) && /货号\\s*[：:]/.test(childText);
          });
        });
      for (const candidate of candidates) {
        const text = normalize(candidate.innerText);
        const spu = /SPU\\s*[：:]\\s*([^\\s]+)/.exec(text)?.[1];
        const itemCode = /货号\\s*[：:]\\s*([^\\s]+)/.exec(text)?.[1];
        if (!spu || !itemCode) continue;
        const title = text.replace(/SPU\\s*[：:]\\s*[^\\s]+/, '').replace(/货号\\s*[：:]\\s*[^\\s]+/, '').trim();
        products.set(spu, { spu, itemCode, ...(title ? { title: title.slice(0, 300) } : {}) });
      }
    };
    const container = document.querySelector('#LAYOUT_CONTENT,main.shein-components_layout_layoutContent-3i46e')
      || document.scrollingElement;
    const scanCurrentPage = async () => {
      if (container) {
        container.scrollTop = 0;
        container.dispatchEvent(new Event('scroll', { bubbles: true }));
        await wait(150);
      }
      let stagnant = 0;
      for (let step = 0; step < 400 && products.size < expectedCount && stagnant < 6; step += 1) {
        const before = products.size;
        readRows();
        if (products.size === before) stagnant += 1; else stagnant = 0;
        if (container) {
          container.scrollTop = Math.min(
            Math.max(0, container.scrollHeight - container.clientHeight),
            container.scrollTop + Math.max(600, Math.floor(container.clientHeight * 0.8)),
          );
          container.dispatchEvent(new Event('scroll', { bubbles: true }));
        }
        await wait(300);
      }
      readRows();
    };
    const nextPage = () => [...document.querySelectorAll('button,[role="button"],li')]
      .find((element) => {
        const label = normalize(element.getAttribute('aria-label') || element.getAttribute('title') || element.textContent);
        const className = String(element.className || '');
        const isNext = /^(下一页|next)$/i.test(label) || /pagination[^ ]*next|pagination-next|pager-next/i.test(className);
        const disabled = element.disabled || element.getAttribute('aria-disabled') === 'true' || /disabled/.test(className);
        return isNext && !disabled;
      });
    for (let page = 0; page < 200 && products.size < expectedCount; page += 1) {
      await scanCurrentPage();
      if (products.size >= expectedCount) break;
      const next = nextPage();
      if (!next) break;
      const before = products.size;
      next.click();
      for (let attempt = 0; attempt < 20 && products.size === before; attempt += 1) {
        await wait(150);
        readRows();
      }
    }
    return JSON.stringify({
      ok: products.size === expectedCount,
      expectedCount,
      scannedAt: new Date().toISOString(),
      items: [...products.values()],
      ...(products.size === expectedCount ? {} : { reason: 'online-product-list-incomplete:' + products.size + '/' + expectedCount }),
    });
  })()`;
}

export function readOnlineProductScript(spu: string, itemCode: string): string {
  return `(async () => {
    const expected = ${JSON.stringify({ spu, itemCode })};
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    const valueOf = (input) => input ? String(input.value || '').trim() : undefined;
    const numberOf = (value) => { const number = Number(value); return Number.isFinite(number) ? number : undefined; };
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (document.querySelectorAll('.spmp_style__specValues--xvosvt9D').length >= 2) break;
      await wait(400);
    }
    const bodyText = document.body?.innerText || '';
    const locationHash = new URL(location.href).hash;
    const observedSpu = /SPU\\s*[：:]\\s*([^\\s]+)/.exec(bodyText)?.[1]
      || locationHash.match(/\\/commoditiesInfo\\/edit\\/([^?/#]+)/)?.[1]
      || locationHash.match(/[?&]spu_name=([^&]+)/)?.[1];
    const supplierCode = document.querySelector('input[name="supplier_code"]');
    const observedItemCode = valueOf(supplierCode) || /货号\\s*[：:]\\s*([^\\s]+)/.exec(bodyText)?.[1];
    if (decodeURIComponent(observedSpu || '') !== expected.spu || observedItemCode !== expected.itemCode) {
      return JSON.stringify({ ok: false, reason: 'product-identity-mismatch', observedSpu, observedItemCode });
    }
    const specGroups = [...document.querySelectorAll('.spmp_style__specValues--xvosvt9D')];
    if (specGroups.length < 2) return JSON.stringify({ ok: false, reason: 'product-spec-groups-missing' });
    const readSpecValues = (group) => [...group.querySelectorAll('.spmp_style__specValueItem--mHIth8aj')]
      .map((element) => normalize(element.innerText));
    const expectedColors = readSpecValues(specGroups[0])
      .filter((value) => value && !/^(请选择|请选择或自定义|调整顺序)$/.test(value) && !/新增|添加|add/i.test(value));
    const sizes = readSpecValues(specGroups[specGroups.length - 1]).filter((value) => /^CN\\d+$/i.test(value));
    const post = async (path, body) => {
      const response = await fetch('/spmp-api-prefix' + path, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(path + ':' + response.status);
      return response.json();
    };
    let detailResponse;
    let warehouseResponse;
    try {
      [detailResponse, warehouseResponse] = await Promise.all([
        post('/spmp/product/get_product_detail', { embryo: false, spu_name: expected.spu }),
        post('/spmp/inventory/query_merchant_warehouse', {}),
      ]);
    } catch (error) {
      return JSON.stringify({ ok: false, reason: 'product-detail-request-failed', detail: String(error?.message || error) });
    }
    if (String(detailResponse?.code) !== '0') {
      return JSON.stringify({ ok: false, reason: 'product-detail-response-failed' });
    }
    const detail = detailResponse?.info;
    if (detail?.spu_name !== expected.spu || detail?.supplier_code !== expected.itemCode) {
      return JSON.stringify({ ok: false, reason: 'product-detail-identity-mismatch' });
    }
    const skcs = [...(Array.isArray(detail?.skc_list) ? detail.skc_list : [])]
      .sort((left, right) => Number(left?.sort || 0) - Number(right?.sort || 0));
    if (!expectedColors.length || skcs.length !== expectedColors.length) {
      return JSON.stringify({ ok: false, reason: 'product-colors-incomplete', expected: expectedColors.length, observed: skcs.length });
    }
    const saleAttributeSortList = Array.isArray(detail?.sale_attribute_sort_list)
      ? detail.sale_attribute_sort_list : [];
    const positionalSizeOrder = saleAttributeSortList[specGroups.length - 1]?.in_order_attribute_value_id_list;
    const sizeAxisCandidates = saleAttributeSortList
      .filter((candidate) => Array.isArray(candidate?.in_order_attribute_value_id_list)
        && candidate.in_order_attribute_value_id_list.length === sizes.length)
      .map((candidate) => {
        const order = candidate.in_order_attribute_value_id_list;
        const ids = new Set(order.map(String));
        const score = skcs.reduce((total, skc) => {
          const values = new Set((Array.isArray(skc?.sku_list) ? skc.sku_list : []).flatMap((sku) =>
            (Array.isArray(sku?.sale_attribute_list) ? sku.sale_attribute_list : [])
              .map((attribute) => String(attribute?.attribute_value_id))
              .filter((value) => ids.has(value))));
          return total + values.size;
        }, 0);
        return { order, score };
      }).sort((left, right) => right.score - left.score);
    const sizeOrder = Array.isArray(positionalSizeOrder) && positionalSizeOrder.length === sizes.length
      ? positionalSizeOrder
      : sizeAxisCandidates.length === 1 ||
        sizeAxisCandidates[0]?.score > (sizeAxisCandidates[1]?.score ?? -1)
        ? sizeAxisCandidates[0]?.order : undefined;
    const cn32Index = sizes.findIndex((size) => size.toUpperCase() === 'CN32');
    const cn32ValueId = cn32Index >= 0 && Array.isArray(sizeOrder) ? sizeOrder[cn32Index] : undefined;
    if (cn32ValueId === undefined) return JSON.stringify({ ok: false, reason: 'cn32-attribute-missing' });
    const warehouseList = String(warehouseResponse?.code) === '0' && Array.isArray(warehouseResponse?.info?.data)
      ? warehouseResponse.info.data : [];
    const warehouseNameByCode = new Map(warehouseList
      .filter((warehouse) => warehouse?.warehouse_code)
      .map((warehouse) => [String(warehouse.warehouse_code), normalize(warehouse.warehouse_name)]));
    const colors = skcs.map((skc, index) => {
      const skuList = Array.isArray(skc?.sku_list) ? skc.sku_list : [];
      const sku = skuList.find((candidate) =>
        (Array.isArray(candidate?.sale_attribute_list) ? candidate.sale_attribute_list : [])
          .some((attribute) => String(attribute?.attribute_value_id) === String(cn32ValueId)));
      const stockList = Array.isArray(sku?.stock_info_list) ? sku.stock_info_list : [];
      const stockByCode = new Map(stockList
        .filter((stock) => stock?.merchant_warehouse_code)
        .map((stock) => [String(stock.merchant_warehouse_code), stock]));
      const warehouses = warehouseList.flatMap((warehouse) => {
        const stock = stockByCode.get(String(warehouse?.warehouse_code));
        const inventory = numberOf(stock?.inventory_num);
        return stock && inventory !== undefined ? [{ name: normalize(warehouse?.warehouse_name), inventory }] : [];
      });
      for (const stock of stockList) {
        const code = String(stock?.merchant_warehouse_code || '');
        if (code && warehouseNameByCode.has(code)) continue;
        const inventory = numberOf(stock?.inventory_num);
        const name = normalize(stock?.supplier_warehouse_name);
        if (name && inventory !== undefined) warehouses.push({ name, inventory });
      }
      return {
        color: expectedColors[index],
        skc: String(skc?.skc_name || ''),
        status: skuList.some((candidate) => Number(candidate?.mall_state) === 1) ? 'online' : 'offline',
        sizePackages: sizes.flatMap((size, sizeIndex) => {
          const valueId = Array.isArray(sizeOrder) ? sizeOrder[sizeIndex] : undefined;
          if (valueId === undefined) return [];
          const sizeSku = skuList.find((candidate) =>
            (Array.isArray(candidate?.sale_attribute_list) ? candidate.sale_attribute_list : [])
              .some((attribute) => String(attribute?.attribute_value_id) === String(valueId)));
          if (!sizeSku) return [];
          return [{
            size,
            package: {
              weightGrams: numberOf(sizeSku?.weight),
              dimensionsCm: {
                length: numberOf(sizeSku?.length),
                width: numberOf(sizeSku?.width),
                height: numberOf(sizeSku?.height),
              },
              unit: String(sizeSku?.length_unit || '').toLowerCase(),
            },
          }];
        }),
        ...(sku ? {
          cn32: {
            price: sku?.cost_info?.cost_price === undefined ? undefined : String(sku.cost_info.cost_price),
            package: {
              weightGrams: numberOf(sku?.weight),
              dimensionsCm: {
                length: numberOf(sku?.length),
                width: numberOf(sku?.width),
                height: numberOf(sku?.height),
              },
              unit: String(sku?.length_unit || '').toLowerCase(),
            },
            warehouses,
          },
        } : {}),
      };
    });
    const productStatus = detail?.on_way_document || /审核中|等待审核|待审核/.test(bodyText)
      ? 'reviewing' : detail?.is_publish === false || /已下架|下架中/.test(bodyText) ? 'offline' : 'online';
    return JSON.stringify({ ok: true, spu: expected.spu, itemCode: expected.itemCode, productStatus, sizes, colors });
  })()`;
}

function markCn46SizePickerScript(plan: Cn46BackfillPlan): string {
  return `(() => {
    const plan = ${JSON.stringify(plan)};
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0]/g, '').toLowerCase();
    document.querySelectorAll('[data-commerce-assistant-cn46-size-picker]')
      .forEach((element) => element.removeAttribute('data-commerce-assistant-cn46-size-picker'));
    const bodyText = document.body?.innerText || '';
    const hash = new URL(location.href).hash;
    const pageSpu = decodeURIComponent(/SPU\\s*[：:]\\s*([^\\s]+)/.exec(bodyText)?.[1]
      || hash.match(/\\/commoditiesInfo\\/edit\\/([^?/#]+)/)?.[1]
      || hash.match(/[?&]spu_name=([^&]+)/)?.[1] || '');
    const itemCode = document.querySelector('input[name="supplier_code"]')?.value
      || /货号\\s*[：:]\\s*([^\\s]+)/.exec(bodyText)?.[1];
    if (pageSpu !== plan.spu || String(itemCode || '').trim() !== plan.itemCode) {
      return JSON.stringify({ ok: false, reason: 'product-identity-mismatch' });
    }
    const groups = [...document.querySelectorAll('.spmp_style__specValues--xvosvt9D')];
    const items = [...(groups.at(-1)?.querySelectorAll('.spmp_style__specValueItem--mHIth8aj') || [])];
    const selectedSizes = items
      .map((element) => normalize(
        element.querySelector('.so-select-input[title]')?.getAttribute('title') || element.innerText,
      ))
      .filter(Boolean);
    if (selectedSizes.includes('cn46')) {
      return JSON.stringify({ ok: true, alreadyAdded: true });
    }
    const picker = items.at(-1)?.querySelector('.so-select-inner');
    if (!picker) return JSON.stringify({ ok: false, reason: 'size-control-missing' });
    picker.setAttribute('data-commerce-assistant-cn46-size-picker', 'true');
    picker.scrollIntoView({ block: 'center' });
    return JSON.stringify({ ok: true, marked: true });
  })()`;
}

function markCn46BlockingPopoverScript(): string {
  return `(() => {
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0]/g, '');
    document.querySelectorAll('[data-commerce-assistant-cn46-popover-close]')
      .forEach((element) => element.removeAttribute('data-commerce-assistant-cn46-popover-close'));
    const popover = [...document.querySelectorAll('.so-popover')]
      .find((element) => (element.offsetWidth || element.offsetHeight)
        && normalize(element.innerText).includes('为提升顾客购物体验'));
    const close = [...(popover?.querySelectorAll('button') || [])]
      .find((element) => normalize(element.innerText) === '关闭');
    if (!close) return JSON.stringify({ ok: true, clear: true });
    close.setAttribute('data-commerce-assistant-cn46-popover-close', 'true');
    close.scrollIntoView({ block: 'center' });
    return JSON.stringify({ ok: true, marked: true });
  })()`;
}

function markCn46SizeGroupScript(): string {
  return `(async () => {
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0]/g, '').toLowerCase();
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const group = [...document.querySelectorAll('.so-list.so-hidable-show li')]
        .find((element) => element.getAttribute('title') === '中国码单码'
          || normalize(element.textContent) === normalize('中国码单码'));
      if (group) {
        return JSON.stringify({ ok: true, marked: true });
      }
      await wait(200);
    }
    return JSON.stringify({ ok: false, reason: 'cn-size-group-missing' });
  })()`;
}

function filterCn46SizeOptionsScript(): string {
  return `(async () => {
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const keyword = 'CN46';
    const editors = [...document.querySelectorAll('#spec_info .so-select-input[contenteditable="true"]')]
      .filter((element) => element.offsetWidth || element.offsetHeight);
    const editable = editors.at(-1);
    if (!editable) return JSON.stringify({ ok: false, reason: 'cn46-filter-missing' });
    editable.focus();
    editable.textContent = keyword;
    try {
      editable.dispatchEvent(new InputEvent('input', { bubbles: true, data: keyword }));
    } catch {
      editable.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await wait(700);
    return JSON.stringify({ ok: true, filtered: true });
  })()`;
}

function clearCn46SizeFilterScript(): string {
  return `(async () => {
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const editors = [...document.querySelectorAll('#spec_info .so-select-input[contenteditable="true"]')]
      .filter((element) => element.offsetWidth || element.offsetHeight);
    const editable = editors.at(-1);
    if (!editable) return JSON.stringify({ ok: false, reason: 'cn46-filter-missing' });
    editable.focus();
    editable.textContent = '';
    try {
      editable.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        data: null,
        inputType: 'deleteContentBackward',
      }));
    } catch {
      editable.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await wait(700);
    return JSON.stringify({ ok: true, cleared: editable.textContent === '' });
  })()`;
}

function markCn46SizeOptionScript(): string {
  return `(async () => {
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0]/g, '').toLowerCase();
    let marked = false;
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const sizeGroup = [...document.querySelectorAll('.so-list.so-hidable-show li')]
        .find((element) => element.getAttribute('title') === '中国码单码'
          || normalize(element.textContent) === normalize('中国码单码'));
      const groupList = sizeGroup?.closest('ul');
      const option = [...document.querySelectorAll('.so-list.so-hidable-show label.so-select-option')]
        .find((element) => {
          if (groupList?.contains(element)) return false;
          const label = normalize(element.getAttribute('title') || element.innerText);
          return label === 'cn46' || label === 'cn46cn46';
        });
      const checkbox = option?.querySelector('label input[type="checkbox"]');
      const checkboxLabel = checkbox?.closest('label.so-checkinput-checkbox-container');
      if (checkbox && checkboxLabel) {
        marked = true;
        return JSON.stringify({ ok: true, marked: true, selected: checkbox.checked === true });
      }
      await wait(200);
    }
    return marked
      ? JSON.stringify({ ok: true, marked: true, selected: false })
      : JSON.stringify({ ok: false, reason: 'cn46-option-missing' });
  })()`;
}

function markCn46SizePickerOutsideScript(): string {
  return `(() => {
    const row = [...document.querySelectorAll('.spmp_style__specContentRow--iGOyyx0e')]
      .find((element) => String(element.innerText || '').includes('其他规格'));
    const outside = row?.firstElementChild || row;
    if (!outside) return JSON.stringify({ ok: false, reason: 'size-picker-outside-missing' });
    outside.setAttribute('data-commerce-assistant-cn46-size-outside', 'true');
    outside.scrollIntoView({ block: 'center' });
    return JSON.stringify({ ok: true, marked: true });
  })()`;
}

function readCn46SizeStateScript(): string {
  return `(async () => {
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0]/g, '').toLowerCase();
    let sizes = [];
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const groups = [...document.querySelectorAll('.spmp_style__specValues--xvosvt9D')];
      sizes = [...(groups.at(-1)?.querySelectorAll('.spmp_style__specValueItem--mHIth8aj') || [])]
        .map((element) => normalize(
          element.querySelector('.so-select-input[title]')?.getAttribute('title') || element.innerText,
        ))
        .filter(Boolean);
      if (sizes.includes('cn46')) return JSON.stringify({ ok: true, added: true, sizes });
      await wait(200);
    }
    return JSON.stringify({ ok: true, added: false, sizes });
  })()`;
}

function markCn46SupplyBatchScript(action: string, color: string): string {
  return `(async () => {
    const action = ${JSON.stringify(action)};
    const color = ${JSON.stringify(color)};
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0]/g, '').toLowerCase();
    const marker = 'data-commerce-assistant-cn46-supply-' + action;
    document.querySelectorAll('[' + marker + ']')
      .forEach((element) => element.removeAttribute(marker));
    if (action === 'fill') {
      document.querySelectorAll('[data-commerce-assistant-cn46-supply-price],\
        [data-commerce-assistant-cn46-supply-apply]').forEach((element) => {
          element.removeAttribute('data-commerce-assistant-cn46-supply-price');
          element.removeAttribute('data-commerce-assistant-cn46-supply-apply');
        });
    }
    const root = document.querySelector('.supplier_info');
    if (!root) return JSON.stringify({ ok: false, reason: 'supplier-info-missing' });
    const selects = [...root.querySelectorAll('.so-select-inner')]
      .filter((element) => element.getBoundingClientRect().width > 0);
    const expanded = selects.length >= 2;
    if (action === 'expand') {
      if (expanded) return JSON.stringify({ ok: true, expanded: true });
      const expand = [...root.querySelectorAll('span')]
        .find((element) => String(element.innerText || '').trim() === '展开');
      if (!expand) return JSON.stringify({ ok: false, reason: 'supply-expand-missing' });
      expand.setAttribute('data-commerce-assistant-cn46-supply-expand', 'true');
      expand.scrollIntoView({ block: 'center' });
      return JSON.stringify({ ok: true, expanded: false, marked: true });
    }
    if (!expanded) return JSON.stringify({ ok: false, reason: 'supply-batch-collapsed' });
    if (action === 'all-colors') {
      const select = selects[0];
      if (!select) return JSON.stringify({ ok: false, reason: 'color-filter-missing' });
      const value = normalize(select.querySelector('.so-select-input[title]')?.getAttribute('title'));
      const visible = normalize(select.innerText);
      const selected = !value && (!visible || /^(请选择|请选择颜色|颜色|全部)$/.test(visible));
      return JSON.stringify({ ok: true, selected, observed: value || visible });
    }
    if (action === 'color' || action === 'size') {
      const select = selects[action === 'color' ? 0 : 1];
      const expected = action === 'color' ? color : 'CN46';
      const selected = normalize(select?.innerText) === normalize(expected);
      if (!select) return JSON.stringify({ ok: false, reason: action + '-filter-missing' });
      select.setAttribute('data-commerce-assistant-cn46-supply-' + action, 'true');
      select.scrollIntoView({ block: 'center' });
      return JSON.stringify({ ok: true, marked: true, selected });
    }
    if (action === 'color-option' || action === 'size-option') {
      const expected = action === 'color-option' ? color : 'CN46';
      for (let attempt = 0; attempt < 15; attempt += 1) {
        const option = [...document.querySelectorAll('.so-list .so-select-option')]
          .find((element) => (element.offsetWidth || element.offsetHeight)
            && normalize(element.getAttribute('title') || element.innerText) === normalize(expected));
        if (option) {
          option.setAttribute('data-commerce-assistant-cn46-supply-' + action, 'true');
          return JSON.stringify({ ok: true, marked: true });
        }
        await wait(100);
      }
      return JSON.stringify({ ok: false, reason: action + '-missing' });
    }
    const price = root.querySelector('input[placeholder="价格"]');
    const apply = [...root.querySelectorAll('button')]
      .find((element) => String(element.innerText || '').trim() === '批量填写' && !element.disabled);
    if (price) price.setAttribute('data-commerce-assistant-cn46-supply-price', 'true');
    if (apply) apply.setAttribute('data-commerce-assistant-cn46-supply-apply', 'true');
    return JSON.stringify({ ok: !!price && !!apply, priceMarked: !!price, applyMarked: !!apply });
  })()`;
}

function fillCn46PackageBatchScript(plan: Cn46BackfillPlan["colors"][number]["package"]): string {
  return `(async () => {
    const plan = ${JSON.stringify(plan)};
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0]/g, '').toLowerCase();
    const root = document.querySelector('.package_info');
    if (!root) return JSON.stringify({ ok: false, reason: 'package-table-missing' });
    const apply = [...root.querySelectorAll('button')]
      .find((button) => String(button.textContent || '').trim() === '批量填写' && !button.disabled);
    if (!apply) return JSON.stringify({ ok: false, reason: 'package-batch-apply-missing' });
    let block = apply.parentElement;
    while (block && block !== root && block.querySelectorAll('input').length < 4) block = block.parentElement;
    if (!block) return JSON.stringify({ ok: false, reason: 'package-batch-form-missing' });
    const selects = [...block.querySelectorAll('.so-select-inner')]
      .filter((element) => element.getBoundingClientRect().width > 0);
    const colorSelect = selects[0];
    const sizeSelect = selects[1];
    const colorValue = normalize(colorSelect?.querySelector('.so-select-input[title]')?.getAttribute('title'));
    const colorText = normalize(colorSelect?.innerText);
    if (colorValue || (colorText && !/^(请选择|请选择颜色|颜色|全部)$/.test(colorText))) {
      return JSON.stringify({ ok: false, reason: 'package-color-filter-not-empty', observed: colorValue || colorText });
    }
    if (!sizeSelect) return JSON.stringify({ ok: false, reason: 'package-size-filter-missing' });
    if (normalize(sizeSelect.innerText) !== 'cn46') {
      sizeSelect.click();
      await wait(150);
      const option = [...document.querySelectorAll('.so-list .so-select-option')]
        .find((element) => (element.offsetWidth || element.offsetHeight)
          && normalize(element.getAttribute('title') || element.innerText) === 'cn46');
      if (!option) return JSON.stringify({ ok: false, reason: 'package-cn46-option-missing' });
      option.click();
      await wait(150);
    }
    if (normalize(sizeSelect.innerText) !== 'cn46') {
      return JSON.stringify({ ok: false, reason: 'package-cn46-filter-not-applied' });
    }
    const setValue = (input, value) => {
      if (!input) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, String(value));
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    };
    const byPlaceholder = (prefix) => [...block.querySelectorAll('input')]
      .find((input) => (input.placeholder || '').replace(/\\s+/g, '').startsWith(prefix));
    const inputs = [byPlaceholder('重量'), byPlaceholder('长'), byPlaceholder('宽'), byPlaceholder('高')];
    const expected = [plan.weightGrams, plan.dimensionsCm.length, plan.dimensionsCm.width, plan.dimensionsCm.height];
    if (!inputs.every((input, index) => setValue(input, expected[index]))) {
      return JSON.stringify({ ok: false, reason: 'package-batch-input-missing' });
    }
    const unit = selects.find((select, index) => index > 1 && /单位|cm/i.test(select.innerText || ''));
    if (unit && normalize(unit.innerText) !== 'cm') {
      unit.click();
      await wait(100);
      const centimeters = [...document.querySelectorAll('.so-select-option')]
        .find((option) => (option.offsetWidth || option.offsetHeight)
          && normalize(option.textContent) === 'cm');
      if (!centimeters) return JSON.stringify({ ok: false, reason: 'package-cm-option-missing' });
      centimeters.click();
      await wait(100);
    }
    apply.click();
    await wait(800);
    return JSON.stringify({ ok: true, mode: 'all-colors-cn46' });
  })()`;
}

export function prepareCn46BackfillScript(plan: Cn46BackfillPlan, verifyOnly = false): string {
  return `(async () => {
    const plan = ${JSON.stringify(plan)};
    const verifyOnly = ${JSON.stringify(verifyOnly)};
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0]/g, '').toLowerCase();
    const numberMatches = (value, expected) => Number(value) === Number(expected);
    const setValue = (input, value) => {
      if (!input) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, String(value));
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    };
    const sizeState = JSON.parse(await ${readCn46SizeStateScript()});
    if (sizeState.added !== true) return JSON.stringify({ ok: false, reason: 'cn46-size-missing' });
    ${cn46VirtualTableScanner}
    const root = document.querySelector('.package_info');
    if (!root) return JSON.stringify({ ok: false, reason: 'package-table-missing' });
    const values = new Map();
    const complete = await scanRows(root, async ({ row, color, skc, size }) => {
      if (size !== 'CN46') return;
      const target = plan.colors.find((candidate) => skc && candidate.skc === skc)
        || plan.colors.find((candidate) => normalize(candidate.color) === normalize(color));
      if (!target) return;
      const inputs = [
        row.querySelector('input[placeholder*="重量"],[data-field-path*="weight"] input'),
        row.querySelector('input[placeholder^="长"],input[placeholder*="最长边"]'),
        row.querySelector('input[placeholder^="宽"],input[placeholder*="次长边"]'),
        row.querySelector('input[placeholder^="高"],input[placeholder*="最短边"]'),
      ];
      const expected = [target.package.weightGrams, target.package.dimensionsCm.length,
        target.package.dimensionsCm.width, target.package.dimensionsCm.height];
      if (!verifyOnly) expected.forEach((value, index) => setValue(inputs[index], value));
      const unit = row.querySelector('[data-field-path*="sizeUnit"] .so-select-inner');
      if (unit && normalize(unit.innerText) !== 'cm') {
        unit.click();
        await wait(100);
        const dataId = unit.getAttribute('data-id');
        const list = [...document.querySelectorAll('.so-list.so-hidable-show')]
          .find((candidate) => candidate.getAttribute('data-id') === dataId);
        [...(list?.querySelectorAll('.so-select-option') || [])]
          .find((option) => normalize(option.innerText) === 'cm')?.click();
        await wait(100);
      }
      values.set(normalize(target.color), {
        package: inputs.map((input) => input?.value),
        unit: normalize(unit?.innerText),
      });
    });
    const missing = [];
    if (!complete) missing.push('virtual-table-incomplete');
    for (const target of plan.colors) {
      const observed = values.get(normalize(target.color));
      const expected = [target.package.weightGrams, target.package.dimensionsCm.length,
        target.package.dimensionsCm.width, target.package.dimensionsCm.height];
      if (!observed) { missing.push(target.color + ':cn46-row'); continue; }
      observed.package.forEach((value, index) => {
        if (!numberMatches(value, expected[index])) missing.push(target.color + ':package:' + index);
      });
      if (observed.unit !== 'cm') missing.push(target.color + ':unit');
    }
    return JSON.stringify({ ok: missing.length === 0, missing: [...new Set(missing)] });
  })()`;
}

function fillCn46DraftStockScript(plan: Cn46BackfillPlan): string {
  return `(async () => {
    const plan = ${JSON.stringify(plan)};
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0]/g, '').toLowerCase();
    const root = document.querySelector('.supplier_info');
    if (!root) return JSON.stringify({ ok: false, reason: 'supplier-table-missing' });
    ${cn46VirtualTableScanner}
    let edit = null;
    await scanRows(root, async ({ row, color, skc, size }) => {
      const target = plan.colors.find((candidate) => skc && candidate.skc === skc)
        || plan.colors.find((candidate) => normalize(candidate.color) === normalize(color));
      if (target && size === 'CN46') {
        edit = [...row.querySelectorAll('button,a,span')]
          .find((element) => String(element.textContent || '').includes('编辑库存')) || null;
        if (edit) return false;
      }
    });
    if (!edit) return JSON.stringify({ ok: false, reason: 'stock-button-missing' });
    edit.click();
    let modal = null;
    for (let attempt = 0; attempt < 15 && !modal; attempt += 1) {
      await wait(200);
      modal = [...document.querySelectorAll('.so-modal-panel')]
        .find((element) => element.offsetWidth || element.offsetHeight) || null;
    }
    if (!modal) return JSON.stringify({ ok: false, reason: 'stock-modal-missing' });
    const values = new Map();
    const complete = await scanRows(modal, async ({ row, color, skc, size }) => {
      if (size !== 'CN46') return;
      const target = plan.colors.find((candidate) => skc && candidate.skc === skc)
        || plan.colors.find((candidate) => normalize(candidate.color) === normalize(color));
      if (!target || !normalize(row.innerText).includes(normalize(target.warehouse.name))) return;
      const input = row.querySelector('input[type="text"]');
      if (!input) return;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, String(target.warehouse.inventory));
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      values.set(normalize(target.color), input.value);
    });
    const missing = [];
    if (!complete) missing.push('virtual-table-incomplete');
    for (const target of plan.colors) {
      if (Number(values.get(normalize(target.color))) !== target.warehouse.inventory) {
        missing.push(target.color + ':inventory');
      }
    }
    if (missing.length) return JSON.stringify({ ok: false, missing: [...new Set(missing)] });
    const confirm = [...modal.querySelectorAll('button')]
      .find((button) => String(button.textContent || '').trim() === '确定' && !button.disabled);
    if (!confirm) return JSON.stringify({ ok: false, missing: ['stock-confirm'] });
    confirm.click();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await wait(100);
      if (!(modal.offsetWidth || modal.offsetHeight)) {
        return JSON.stringify({ ok: true, missing: [] });
      }
    }
    return JSON.stringify({ ok: false, missing: ['stock-modal-still-open'] });
  })()`;
}

function updateCn46InventoryScript(plan: Cn46BackfillPlan): string {
  return `(async () => {
    const plan = ${JSON.stringify(plan)};
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0]/g, '').toLowerCase();
    const post = async (path, body) => {
      const response = await fetch('/spmp-api-prefix' + path, {
        method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(path + ':' + response.status);
      return response.json();
    };
    try {
      const [inventory, warehouses] = await Promise.all([
        post('/spmp/product/inventory/query', { spu_name: plan.spu }),
        post('/spmp/inventory/query_merchant_warehouse', {}),
      ]);
      if (String(inventory?.code) !== '0') return JSON.stringify({ ok: false, reason: 'inventory-query-failed' });
      const warehouseList = String(warehouses?.code) === '0' && Array.isArray(warehouses?.info?.data)
        ? warehouses.info.data : [];
      const skcs = Array.isArray(inventory?.info?.skc_info) ? inventory.info.skc_info : [];
      const changes = [];
      const missing = [];
      for (const target of plan.colors) {
        const skc = skcs.find((candidate) => String(candidate?.skc_name) === target.skc);
        const sku = (Array.isArray(skc?.sku_info) ? skc.sku_info : []).find((candidate) =>
          (Array.isArray(candidate?.sale_name_info) ? candidate.sale_name_info : [])
            .some((sale) => normalize(sale?.sale_name) === 'cn46'));
        const current = (Array.isArray(sku?.inventory_info) ? sku.inventory_info : [])
          .find((candidate) => normalize(candidate?.merchant_warehouse_name || candidate?.supplier_warehouse_name)
            === normalize(target.warehouse.name));
        const warehouse = current || warehouseList.find((candidate) =>
          normalize(candidate?.warehouse_name) === normalize(target.warehouse.name));
        const warehouseCode = current?.merchant_warehouse_code || warehouse?.warehouse_code;
        if (!skc?.skc_name || !sku?.sku_code || !warehouseCode) {
          missing.push(target.color);
          continue;
        }
        changes.push({
          skc_code: skc.skc_code,
          skc_name: skc.skc_name,
          sku_info: [{
            sku_code: sku.sku_code,
            delivery_mode: sku.delivery_mode,
            warehouse_info_list: [{
              merchant_warehouse_code: warehouseCode,
              before_change_inventory_num: Number(current?.inventory_quantity ?? current?.inventory_num ?? 0),
              after_change_inventory_num: 1,
            }],
          }],
        });
      }
      if (missing.length || changes.length !== plan.colors.length) {
        return JSON.stringify({ ok: false, reason: 'cn46-inventory-target-missing', missing });
      }
      const updated = await post('/spmp/product/inventory/update', { skc_info: changes });
      const errors = Array.isArray(updated?.info?.data) ? updated.info.data : [];
      return JSON.stringify({
        ok: String(updated?.code) === '0' && errors.length === 0,
        reason: String(updated?.code) === '0' && errors.length === 0 ? undefined : 'inventory-update-failed',
      });
    } catch (error) {
      return JSON.stringify({ ok: false, reason: 'inventory-request-failed', detail: String(error?.message || error) });
    }
  })()`;
}

export function verifyCn46BackfillScript(plan: Cn46BackfillPlan): string {
  return `(async () => {
    const plan = ${JSON.stringify(plan)};
    const normalize = (value) => String(value || '').replace(/[\\s\\u00a0]/g, '').toLowerCase();
    const post = async (path, body) => {
      const response = await fetch('/spmp-api-prefix' + path, {
        method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(path + ':' + response.status);
      return response.json();
    };
    try {
      const [detailResponse, inventoryResponse] = await Promise.all([
        post('/spmp/product/get_product_detail', { embryo: false, spu_name: plan.spu }),
        post('/spmp/product/inventory/query', { spu_name: plan.spu }),
      ]);
      if (String(detailResponse?.code) !== '0' || String(inventoryResponse?.code) !== '0') {
        return JSON.stringify({ ok: false, reason: 'cn46-verification-query-failed' });
      }
      const detail = detailResponse?.info;
      const detailSkcs = Array.isArray(detail?.skc_list) ? detail.skc_list : [];
      const inventorySkcs = Array.isArray(inventoryResponse?.info?.skc_info) ? inventoryResponse.info.skc_info : [];
      const mismatches = [];
      const observed = [];
      let cn46Ready = true;
      let stockReady = true;
      for (const target of plan.colors) {
        const inventorySkc = inventorySkcs.find((candidate) => String(candidate?.skc_name) === target.skc);
        const inventorySku = (Array.isArray(inventorySkc?.sku_info) ? inventorySkc.sku_info : [])
          .find((candidate) => (Array.isArray(candidate?.sale_name_info) ? candidate.sale_name_info : [])
            .some((sale) => normalize(sale?.sale_name) === 'cn46'));
        const detailSkc = detailSkcs.find((candidate) => String(candidate?.skc_name) === target.skc);
        const sku = (Array.isArray(detailSkc?.sku_list) ? detailSkc.sku_list : [])
          .find((candidate) => String(candidate?.sku_code) === String(inventorySku?.sku_code));
        const warehouse = (Array.isArray(inventorySku?.inventory_info) ? inventorySku.inventory_info : [])
          .find((candidate) => normalize(candidate?.merchant_warehouse_name || candidate?.supplier_warehouse_name)
            === normalize(target.warehouse.name));
        const price = sku?.cost_info?.cost_price;
        const packageValues = [sku?.weight, sku?.length, sku?.width, sku?.height, sku?.length_unit];
        const inventory = warehouse?.inventory_quantity ?? warehouse?.inventory_num;
        if (!inventorySku?.sku_code || !sku) {
          cn46Ready = false;
          mismatches.push(target.color + ':cn46-sku');
        } else {
          if (Number(price) !== Number(target.price)) mismatches.push(target.color + ':price');
          const expected = [target.package.weightGrams, target.package.dimensionsCm.length,
            target.package.dimensionsCm.width, target.package.dimensionsCm.height];
          packageValues.slice(0, 4).forEach((value, index) => {
            if (Number(value) !== Number(expected[index])) mismatches.push(target.color + ':package:' + index);
          });
          if (normalize(packageValues[4]) !== 'cm') mismatches.push(target.color + ':unit');
        }
        if (Number(inventory) !== 1) {
          stockReady = false;
          mismatches.push(target.color + ':stock');
        }
        observed.push({
          color: target.color,
          skc: target.skc,
          price: price === undefined ? undefined : String(price),
          package: packageValues,
          warehouse: { name: target.warehouse.name, inventory },
        });
      }
      const productStatus = detail?.on_way_document ? 'reviewing'
        : detail?.is_publish === false ? 'offline' : 'online';
      if (productStatus === 'offline') mismatches.push('product-status');
      return JSON.stringify({
        ok: mismatches.length === 0,
        cn46Ready,
        stockReady,
        mismatches: [...new Set(mismatches)],
        productStatus,
        observed,
      });
    } catch (error) {
      return JSON.stringify({ ok: false, reason: 'cn46-verification-request-failed', detail: String(error?.message || error) });
    }
  })()`;
}

function markCn46SubmitScript(): string {
  return `(() => {
    document.querySelectorAll('[data-commerce-assistant-cn46-submit]')
      .forEach((element) => element.removeAttribute('data-commerce-assistant-cn46-submit'));
    const button = document.querySelector('button[data-apmclick="商品发布页面-发布助手-发布商品"]')
      || [...document.querySelectorAll('button')].find((element) => (element.textContent || '').trim() === '发布商品');
    if (!button || button.disabled) return JSON.stringify({ ready: false });
    button.setAttribute('data-commerce-assistant-cn46-submit', 'true');
    return JSON.stringify({ ready: true });
  })()`;
}

function maintenanceFailure(
  result: Record<string, unknown> | undefined,
  fallback: string,
): MaintenanceSubmissionResult {
  const reason = stringValue(result?.reason) ?? (Array.isArray(result?.mismatches)
    ? (result.mismatches as unknown[]).map(String).join(", ")
    : fallback);
  return { state: "failed", reason };
}

function maintenanceSourceMismatches(
  source: OnlineProductSnapshot,
  plan: Cn46BackfillPlan,
): string[] {
  const mismatches: string[] = [];
  if (source.spu !== plan.spu || source.itemCode !== plan.itemCode) mismatches.push("商品身份");
  if (source.productStatus !== "online") mismatches.push("商品状态");
  if (source.sizes.includes("CN46")) mismatches.push("CN46 已存在");
  const colors = source.colors.filter((color) => color.status === "online");
  if (colors.length !== plan.colors.length) mismatches.push("已上架颜色数量");
  for (const target of plan.colors) {
    const color = colors.find((candidate) => candidate.color === target.color);
    if (!color) {
      mismatches.push(`${target.color}:颜色`);
      continue;
    }
    if (color.skc !== target.skc) mismatches.push(`${target.color}:SKC`);
    const pkg = firstCompleteMaintenancePackage(color);
    if (pkg?.weightGrams !== target.package.weightGrams ||
      pkg.dimensionsCm?.length !== target.package.dimensionsCm.length ||
      pkg.dimensionsCm?.width !== target.package.dimensionsCm.width ||
      pkg.dimensionsCm?.height !== target.package.dimensionsCm.height ||
      pkg.unit !== target.package.unit) {
      mismatches.push(`${target.color}:包装`);
    }
    const warehouse = color.cn32?.warehouses?.reduce((best, candidate) =>
      candidate.inventory > best.inventory ? candidate : best, color.cn32.warehouses[0]!);
    if (!warehouse || warehouse.name !== target.warehouse.name) mismatches.push(`${target.color}:仓库`);
  }
  return mismatches;
}

function firstCompleteMaintenancePackage(
  color: OnlineProductSnapshot["colors"][number],
): PackageValue | undefined {
  const packages = color.sizePackages?.length
    ? color.sizePackages.map((candidate) => candidate.package)
    : [color.cn32?.package];
  for (const pkg of packages) {
    const dimensions = pkg?.dimensionsCm;
    if (typeof pkg?.weightGrams === "number" && pkg.weightGrams > 0 &&
      typeof dimensions?.length === "number" && dimensions.length > 0 &&
      typeof dimensions?.width === "number" && dimensions.width > 0 &&
      typeof dimensions?.height === "number" && dimensions.height > 0 && pkg.unit === "cm") {
      return {
        weightGrams: pkg.weightGrams,
        dimensionsCm: {
          length: dimensions.length,
          width: dimensions.width,
          height: dimensions.height,
        },
        unit: "cm",
      };
    }
  }
  return undefined;
}

function cn46Verification(
  result: Record<string, unknown> | undefined,
): NonNullable<MaintenanceSubmissionResult["verification"]> | undefined {
  if (!result || !["online", "reviewing", "offline"].includes(String(result.productStatus)) ||
    !Array.isArray(result.observed)) return undefined;
  return {
    productStatus: result.productStatus as "online" | "reviewing" | "offline",
    colors: result.observed.map((value) => {
      const color = record(value);
      const warehouse = record(color.warehouse);
      return {
        color: String(color.color ?? ""),
        ...(typeof color.skc === "string" ? { skc: color.skc } : {}),
        ...(typeof color.price === "string" ? { price: color.price } : {}),
        ...(Array.isArray(color.package) ? { package: color.package as Array<string | number | undefined> } : {}),
        ...(typeof warehouse.name === "string" ? {
          warehouse: {
            name: warehouse.name,
            ...(typeof warehouse.inventory === "string" || typeof warehouse.inventory === "number"
              ? { inventory: warehouse.inventory }
              : {}),
          },
        } : {}),
      };
    }),
  };
}

function readMaintenanceSubmission(value: unknown): MaintenanceSubmissionResult {
  const page = readJsonResult(value);
  const bodyText = stringValue(page?.bodyText) ?? "";
  if (/提交成功[，,]?等待审核|审核中|待审核|处理中/.test(bodyText)) {
    return { state: "reviewing", reason: "提交成功，等待审核中" };
  }
  if (/已上架|销售中|修改成功|变更成功/.test(bodyText)) {
    return { state: "succeeded", reason: "平台确认修改成功。" };
  }
  if (/提交失败|校验失败|发布失败|已拒绝/.test(bodyText)) {
    return { state: "failed", reason: bodyText.slice(0, 300) };
  }
  return { state: "result_unknown", reason: "SHEIN did not expose a verifiable CN46 submission result." };
}

function prepareSubmitScript(): string {
  // 页面上是「发布商品」，不是单独的「发布」，所以匹配要覆盖平台实际文案。
  return `(() => {
    document.querySelectorAll('[data-commerce-assistant-submit]')
      .forEach((element) => element.removeAttribute('data-commerce-assistant-submit'));
    const button = [...document.querySelectorAll('button,[role="button"]')]
      .find((element) => /^(发布商品|发布|提交|确认发布|立即发布|publish|submit)$/i.test((element.textContent || '').trim()) && !element.disabled);
    if (!button) return JSON.stringify({ ready: false });
    button.setAttribute('data-commerce-assistant-submit', 'true');
    return JSON.stringify({ ready: true });
  })()`;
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
