import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { StoreRequestError } from "./stores.js";

const execFileAsync = promisify(execFile);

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
export class CommandTimeoutError extends Error {
  constructor(readonly label: string) {
    super(`The browser command ${label} did not answer in time.`);
    this.name = "CommandTimeoutError";
  }
}

export function resolveZiniaoCliTimeoutMs(args: string[], defaultTimeoutMs: number, explicitTimeoutMs?: number): number {
  if (explicitTimeoutMs !== undefined) return explicitTimeoutMs;
  const timeoutIndex = args.indexOf("--timeout");
  const requestedMs = timeoutIndex >= 0 ? Number(args[timeoutIndex + 1]) : NaN;
  return Number.isFinite(requestedMs) && requestedMs > 0
    ? Math.max(defaultTimeoutMs, requestedMs + 30_000)
    : defaultTimeoutMs;
}

export function resolveZiniaoCliArgs(args: string[]): string[] {
  if (args.includes("--request-timeout") || args.some((arg) => arg.startsWith("--request-timeout="))) {
    return args;
  }
  const timeoutIndex = args.indexOf("--timeout");
  const requestedMs = timeoutIndex >= 0 ? Number(args[timeoutIndex + 1]) : NaN;
  if (!Number.isFinite(requestedMs) || requestedMs <= 60_000) {
    return args;
  }
  const requestTimeoutSec = Math.min(300, Math.ceil(requestedMs / 1000) + 15);
  return ["--request-timeout", `${requestTimeoutSec}s`, ...args];
}

export function positiveMilliseconds(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** 超过时限就抛出可识别的超时错误，绝不无限等待外部 CLI。 */
export async function withCommandTimeout<T>(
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

export function commandTimeoutOf(error: unknown): string | undefined {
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
  const defaultTimeout = options.timeoutMs ?? ziniaoCliTimeoutDefaultMs;
  return {
    async run(args) {
      let stdout: string;
      const resolvedArgs = resolveZiniaoCliArgs(args);
      const timeout = resolveZiniaoCliTimeoutMs(resolvedArgs, defaultTimeout, options.timeoutMs);
      try {
        ({ stdout } = await execFileAsync(command, resolvedArgs, {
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
