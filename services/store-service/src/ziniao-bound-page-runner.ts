import { StoreRequestError } from "./stores.js";

export interface ZiniaoPageCommandRunner {
  run(args: string[]): Promise<unknown>;
}

export interface BoundPageRunner extends ZiniaoPageCommandRunner {
  targetOf(externalStoreId: string): string | undefined;
  forgetTarget(externalStoreId: string): void;
  setRecoveryIdentity(externalStoreId: string, identity: {
    platformStoreId: string;
    revisionId: string;
    productCode: string;
    requireEditorIdentity: boolean;
  }): void;
}

export function bindingKeyOf(runner: BoundPageRunner, externalStoreId: string): string | undefined {
  const targetId = runner.targetOf(externalStoreId);
  return targetId ? `${externalStoreId}:${targetId}` : undefined;
}

export function createBoundPageRunner(commands: ZiniaoPageCommandRunner): BoundPageRunner {
  const targets = new Map<string, string>();
  const recoveryIdentities = new Map<string, {
    platformStoreId: string;
    revisionId: string;
    productCode: string;
    requireEditorIdentity: boolean;
  }>();
  const storeIdOf = (args: string[]): string | undefined => {
    for (const flag of ["--store-id", "--id"]) {
      const index = args.indexOf(flag);
      const value = index >= 0 ? args[index + 1] : undefined;
      if (value && !value.startsWith("--")) return value;
    }
    return undefined;
  };
  return {
    targetOf: (externalStoreId) => targets.get(externalStoreId),
    forgetTarget(externalStoreId) {
      targets.delete(externalStoreId);
    },
    setRecoveryIdentity: (externalStoreId, identity) => recoveryIdentities.set(externalStoreId, identity),
    async run(args) {
      const externalStoreId = storeIdOf(args);
      const isPageCommand = args[0] === "page";
      if (externalStoreId && args[0] === "store") {
        if (args[1] === "open" || args[1] === "close") targets.delete(externalStoreId);
      }
      let targetId = isPageCommand && externalStoreId ? targets.get(externalStoreId) : undefined;
      const isDiscovery = isPageCommand && args[1] === "exec" &&
        args[args.indexOf("--script") + 1] === browserTargetIdentityScript();
      if (isPageCommand && externalStoreId && !targetId && !isDiscovery) {
        throw targetIdentityError(
          `A browser target must be discovered before running ${args[1] ?? "page"} for external store ${externalStoreId}.`,
          { externalStoreId },
          {},
        );
      }
      let response: unknown;
      try {
        response = await commands.run(targetId ? [...args, "--target-id", targetId] : args);
      } catch (error) {
        if (!isPageCommand || !externalStoreId || !targetId || !isTargetNotFound(error)) throw error;
        targets.delete(externalStoreId);
        const discovery = await rediscoverTarget(commands, externalStoreId);
        const replacement = findStringProperty(discovery, "targetId")?.trim();
        if (!replacement) {
          throw targetIdentityError(
            `Ziniao did not rediscover a browser target for external store ${externalStoreId}.`,
            { externalStoreId, targetId },
            { externalStoreId },
          );
        }
        validateRecoveredTarget(externalStoreId, replacement, discovery, recoveryIdentities.get(externalStoreId));
        targets.set(externalStoreId, replacement);
        targetId = replacement;
        response = await commands.run([...args, "--target-id", replacement]);
      }
      if (isPageCommand && externalStoreId) {
        const discovered = findStringProperty(response, "targetId")?.trim();
        if (!targetId && !discovered) {
          throw targetIdentityError(
            `Ziniao did not return a browser target for external store ${externalStoreId}.`,
            { externalStoreId },
            {},
          );
        }
        if (targetId && discovered && discovered !== targetId) {
          throw targetIdentityError(
            `Ziniao returned browser target ${discovered} while ${targetId} was fixed for external store ${externalStoreId}.`,
            { externalStoreId, targetId },
            { externalStoreId, targetId: discovered },
          );
        }
        if (!targetId && discovered) targets.set(externalStoreId, discovered);
      }
      return response;
    },
  };
}

async function rediscoverTarget(
  commands: ZiniaoPageCommandRunner,
  externalStoreId: string,
): Promise<unknown> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await commands.run([
        "page", "exec", "--store-id", externalStoreId,
        "--script", browserTargetIdentityScript(),
      ]);
    } catch (error) {
      if (!isTargetNotFound(error) || attempt >= 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

export function browserTargetIdentityScript(): string {
  return `JSON.stringify({
    url: location.href,
    bodyText: document.body?.innerText || '',
    revisionId: document.documentElement.dataset.commerceAssistantRevisionId || '',
    productCode: document.querySelector('input[name="supplier_code"]')?.value ||
      document.documentElement.dataset.commerceAssistantProductCode || ''
  })`;
}

export function targetIdentityError(
  message: string,
  expectedIdentity: Record<string, unknown>,
  observedIdentity: Record<string, unknown>,
): StoreRequestError {
  return new StoreRequestError(
    "store_identity_mismatch",
    message,
    409,
    { expectedIdentity, observedIdentity },
  );
}

export function findStringProperty(value: unknown, key: string): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate[key] === "string") return candidate[key];
  for (const nested of Object.values(candidate)) {
    const found = findStringProperty(nested, key);
    if (found !== undefined) return found;
  }
  return undefined;
}

export function readJsonResult(value: unknown): Record<string, unknown> | undefined {
  const raw = findStringProperty(value, "result");
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return undefined;
  }
}

export function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function isTargetNotFound(error: unknown): boolean {
  return error instanceof StoreRequestError &&
    (/TARGET_NOT_FOUND|target[^\n]*not found|目标[^\n]*不存在/i.test(`${error.code} ${error.message}`)
      // 店铺窗口重建后，ZClaw 对旧 target 不总是返回 TARGET_NOT_FOUND；
      // 这个精确 CDP 错误同样表示目标已失效，可以安全地重新发现并只重放一次。
      || (error.code === "ziniao_cli_failed"
        && /\[CDP_ERROR\]: Browser automation failed/i.test(error.message)));
}

function validateRecoveredTarget(
  externalStoreId: string,
  targetId: string,
  response: unknown,
  expected: {
    platformStoreId: string;
    revisionId: string;
    productCode: string;
    requireEditorIdentity: boolean;
  } | undefined,
): void {
  if (!expected) return;
  const observed = readJsonResult(response) ?? {};
  const bodyText = stringValue(observed.bodyText) ?? "";
  const revisionId = stringValue(observed.revisionId) ?? "";
  const productCode = stringValue(observed.productCode) ?? "";
  const storeMatches = bodyText.includes(expected.platformStoreId);
  const editorMatches = !expected.requireEditorIdentity || (
    revisionId === expected.revisionId && productCode === expected.productCode
  );
  if (storeMatches && editorMatches) return;
  throw targetIdentityError(
    `Rediscovered target ${targetId} does not match the expected publication identity.`,
    { externalStoreId, targetId, ...expected },
    {
      externalStoreId,
      targetId,
      platformStoreId: storeMatches ? expected.platformStoreId : "",
      revisionId,
      productCode,
    },
  );
}
