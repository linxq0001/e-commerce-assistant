import type { BrowserExecutionIdentity, PublicationStep } from "@commerce/publishing-contracts";
import type {
  BrowserActionResult,
  ManagedStoreBrowser,
  PlatformPublicationObservation,
  StoreBrowserInput,
} from "./store-browser.js";
import type { StoreLaneQueue } from "./store-lanes.js";
import { StoreRequestError } from "./stores.js";

export function requireBrowserAction<K extends keyof ManagedStoreBrowser>(
  adapter: ManagedStoreBrowser,
  action: K,
): asserts adapter is ManagedStoreBrowser & Required<Pick<ManagedStoreBrowser, K>> {
  if (!adapter[action]) {
    throw new StoreRequestError(
      "browser_action_unavailable",
      "The active browser provider does not support this publishing action.",
      409,
    );
  }
}

interface PublicationStepInput {
  attemptId: string;
  categoryId: string;
  content: unknown;
  submissionMode: "manual" | "automatic";
  revisionId: string;
  productCode: string;
  platformProductId?: unknown;
  submittedAt?: unknown;
}

export async function runStorePublicationStep(
  lanes: StoreLaneQueue,
  adapter: ManagedStoreBrowser,
  input: StoreBrowserInput,
  step: PublicationStep,
  body: PublicationStepInput,
  identity: BrowserExecutionIdentity,
): Promise<BrowserActionResult> {
  let result: BrowserActionResult;
  if (step === "automatic_submission") {
    requireBrowserAction(adapter, "submit");
    const observation = await lanes.run(input.storeId, () => adapter.submit({
      ...input, attemptId: body.attemptId,
      revisionId: body.revisionId, productCode: body.productCode,
    }));
    result = publicationObservation(observation, true);
  } else if (step === "status_sync") {
    requireBrowserAction(adapter, "syncStatus");
    const content = body.content as {
      title?: { value?: unknown };
      skus?: Array<{ enabled?: unknown; storeSku?: unknown }>;
    };
    const title = typeof content?.title?.value === "string" ? content.title.value : "";
    const storeSkus = Array.isArray(content?.skus)
      ? content.skus.flatMap((sku) => sku.enabled === true && typeof sku.storeSku === "string"
        ? [sku.storeSku]
        : [])
      : [];
    const observation = await lanes.run(input.storeId, () => adapter.syncStatus({
      ...input, attemptId: body.attemptId,
      revisionId: body.revisionId, productCode: body.productCode,
      ...(typeof body.platformProductId === "string" ? { platformProductId: body.platformProductId } : {}),
      storeSkus, title,
      ...(typeof body.submittedAt === "string" ? { submittedAt: body.submittedAt } : {}),
    }));
    result = publicationObservation(observation, false);
  } else {
    requireBrowserAction(adapter, "runPublicationStep");
    result = await lanes.run(input.storeId, () => adapter.runPublicationStep({
      ...input, attemptId: body.attemptId, step, categoryId: body.categoryId,
      content: body.content, submissionMode: body.submissionMode,
      revisionId: body.revisionId, productCode: body.productCode,
    }));
  }
  return withExecutionIdentity(result, identity);
}

function publicationObservation(
  observation: PlatformPublicationObservation,
  submitting: boolean,
): BrowserActionResult {
  if (observation.state === "result_unknown" || (submitting && observation.state === "not_found")) {
    return {
      state: "result_unknown", verified: false,
      reason: observation.reason ?? (submitting ? "The submission result is unknown." : "The status result is unknown."),
    };
  }
  return {
    state: observation.state,
    verified: true,
    ...(observation.platformProductId ? { platformProductId: observation.platformProductId } : {}),
    ...(observation.reason ? { reason: observation.reason } : {}),
    ...(observation.identity ? { identity: observation.identity } : {}),
  };
}

function withExecutionIdentity(
  result: BrowserActionResult,
  expected: BrowserExecutionIdentity,
): BrowserActionResult {
  const observed = result.identity;
  const targetId = ("binding" in result ? result.binding?.targetId : undefined)
    ?? observed?.targetId
    ?? ("expectedIdentity" in result ? result.expectedIdentity?.targetId : undefined)
    ?? ("observedIdentity" in result ? result.observedIdentity?.targetId : undefined);
  if (observed) {
    const differs = observed.storeId !== expected.storeId ||
      observed.attemptId !== expected.attemptId ||
      observed.step !== expected.step ||
      observed.externalStoreId !== expected.externalStoreId ||
      observed.platformStoreId !== expected.platformStoreId ||
      observed.revisionId !== expected.revisionId ||
      observed.productCode !== expected.productCode;
    if (differs) {
      return {
        state: "identity_mismatch",
        verified: false,
        reason: "The browser adapter returned a different publication execution identity.",
        identity: { ...expected, ...(targetId ? { targetId } : {}) },
        expectedIdentity: { ...expected, ...(targetId ? { targetId } : {}) },
        observedIdentity: observed,
      };
    }
  }
  return { ...result, identity: { ...expected, ...(targetId ? { targetId } : {}) } };
}
