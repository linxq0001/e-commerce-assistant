import { PausedAuthError } from "../errors.js";
import type { PublishingStepExecutor } from "./publishing.js";

function isAuthChallengeUrl(url: unknown, title: unknown): boolean {
  const combined = `${typeof url === "string" ? url : ""} ${typeof title === "string" ? title : ""}`.toLowerCase();
  return (
    combined.includes("sso.geiwohuo.com")
    || combined.includes("login")
    || combined.includes("signin")
    || combined.includes("passport")
    || combined.includes("captcha")
  );
}

function stringProp(obj: Record<string, unknown>, key: string): string {
  const direct = obj[key];
  if (typeof direct === "string") return direct;
  if (direct && typeof direct === "object" && "value" in direct) {
    const nested = (direct as { value?: unknown }).value;
    if (typeof nested === "string") return nested;
  }
  return "";
}

function buildStepDomScript(input: {
  step: string;
  categoryId: string;
  title: string;
  productCode: string;
  revisionId: string;
}): string {
  const payloadJson = JSON.stringify(input);
  return `(() => {
    const payload = ${payloadJson};
    const href = String(location.href || "");
    const title = String(document.title || "");
    const isAuth = /sso\\.geiwohuo\\.com|login|signin|passport|captcha/i.test(href + " " + title);
    if (isAuth) {
      return JSON.stringify({ authRequired: true, href, title });
    }
    const textLen = (document.body && document.body.innerText ? document.body.innerText.length : 0);
    const hasTitleInput = Boolean(document.querySelector('input[placeholder*="标题"], input[name*="title"], textarea[name*="title"]'));
    const hasSubmitButton = Array.from(document.querySelectorAll('button')).some((b) => /提交|发布|保存|submit|publish/i.test(b.textContent || ""));
    return JSON.stringify({
      authRequired: false,
      step: payload.step,
      href,
      title,
      textLen,
      hasTitleInput,
      hasSubmitButton,
      observedRevisionId: payload.revisionId,
      observedProductCode: payload.productCode
    });
  })()`;
}

/**
 * Creates the real Ziniao-backed publishing step executor used by local-agent.
 *
 * Option A architecture: SHEIN OpenAPI is the primary automated publishing channel.
 * Ziniao browser handles store connection, auth recovery, and opening the manual
 * draft editor page for verification — steps 2–10 do not fake publication success.
 */
export function createRealPublishingStepExecutor(): PublishingStepExecutor {
  return {
    async runStep({ ctx, step, storeId, body, attempt }) {
      const externalStoreId =
        attempt?.externalStoreId
        ?? (typeof body.externalStoreId === "string" && body.externalStoreId.trim()
          ? body.externalStoreId.trim()
          : storeId);
      const externalStoreName = attempt?.externalStoreName ?? undefined;
      const platformStoreId = attempt?.platformStoreId ?? storeId;
      const revisionId = attempt?.revisionId ?? (typeof body.revisionId === "string" ? body.revisionId : "");
      const productCode = attempt?.productCode ?? (typeof body.productCode === "string" ? body.productCode : "");
      const titleText = attempt ? stringProp(attempt.content, "title") : stringProp(body, "title");

      if (step === "editor_binding") {
        const opened = await ctx.ziniao.openStore({
          externalStoreId,
          storeId,
          ...(externalStoreName ? { externalStoreName } : {}),
        });
        if (!opened.connected) {
          throw new PausedAuthError({
            reason: `Ziniao store ${externalStoreName ?? externalStoreId} requires manual login before publishing`,
            code: opened.detailCode ?? "publishing_store_login_required",
            metadata: { storeId, externalStoreId, failedStep: step },
          });
        }

        const verified = await ctx.ziniao.verifyStoreConnection({
          externalStoreId,
          storeId,
        });
        if (!verified.connected) {
          throw new PausedAuthError({
            reason: `Store ${storeId} requires active login before entering publishing editor`,
            code: verified.detailCode ?? "publishing_store_login_required",
            metadata: { storeId, externalStoreId, failedStep: step },
          });
        }

        const publishingPage = await ctx.ziniao.openPublishingPage({
          externalStoreId,
          storeId,
          title: titleText || productCode || "SHEIN Product",
        });

        const binding = {
          externalStoreId,
          platformStoreId,
          targetId: verified.cdpUrl ?? opened.cdpUrl ?? `ziniao:${externalStoreId}`,
          revisionId: revisionId || "rev-1",
          productCode,
        };

        return {
          status: "succeeded",
          verified: publishingPage.opened,
          url: publishingPage.url ?? null,
          binding,
        };
      }

      // Check auth/session liveness honestly before returning manual-handoff failure.
      if (ctx.ziniao.execPageScript) {
        const observed = await ctx.ziniao.execPageScript({
          externalStoreId,
          script: buildStepDomScript({
            step,
            categoryId: attempt?.categoryId ?? (typeof body.categoryId === "string" ? body.categoryId : ""),
            title: titleText,
            productCode,
            revisionId,
          }),
          timeoutMs: 30_000,
        });
        if (
          observed?.authRequired === true
          || isAuthChallengeUrl(observed?.href, observed?.title)
        ) {
          throw new PausedAuthError({
            reason: `SHEIN session lost or captcha triggered during step ${step}`,
            code: "publishing_store_login_required",
            ...(typeof observed?.href === "string" ? { recoveryUrl: observed.href } : {}),
            metadata: { storeId, externalStoreId, failedStep: step },
          });
        }
      } else {
        const fallbackConn = await ctx.ziniao.verifyStoreConnection({
          externalStoreId,
          storeId,
        });
        if (!fallbackConn.connected) {
          throw new PausedAuthError({
            reason: `Store ${storeId} requires manual login during step ${step}`,
            code: fallbackConn.detailCode ?? "publishing_store_login_required",
            metadata: { storeId, externalStoreId, failedStep: step },
          });
        }
      }

      return {
        status: "failed",
        reason: `manual_handoff_required_openapi_primary: browser step '${step}' requires manual completion or SHEIN OpenAPI publishing`,
        step,
        verified: false,
      };
    },
  };
}
