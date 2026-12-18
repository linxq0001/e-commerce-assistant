import { listingReviewer } from "./publication-lifecycle.js";
import { sendJson } from "@commerce/service-runtime";
import { isFirstListingEnabled, scanFirstListingStore, setFirstListingEnabled } from "./first-listing-workflow.js";
import { readRequestJson, sendPublishingError, type PublishingHttpHandler } from "./publishing-http.js";
import { PublishingRequestError } from "./target-store.js";

export const handleFirstListing: PublishingHttpHandler = async ({ request, response, database, url, dependencies }) => {
  const store = /^\/v1\/stores\/([^/]+)\/first-listing(?:\/(scan))?$/.exec(url.pathname);
  const listing = /^\/v1\/publication-attempts\/([^/]+)\/first-listing\/(list|recheck)$/.exec(url.pathname);
  if (!store && !listing) return false;
  try {
    const now = dependencies.now();
    const storeId = store ? decodeURIComponent(store[1]!) : undefined;
    if (storeId && !store?.[2] && request.method === "GET") {
      sendJson(response, 200, { enabled: await isFirstListingEnabled(database, storeId) });
      return true;
    }
    if (storeId && !store?.[2] && request.method === "PUT") {
      const body = await readRequestJson(request) as { enabled?: unknown };
      if (typeof body?.enabled !== "boolean") throw new PublishingRequestError("invalid_request", "请选择是否启用首次上架流程。", 400);
      sendJson(response, 200, await setFirstListingEnabled(database, storeId, body.enabled, now));
      return true;
    }
    if (request.method !== "POST" || (!store?.[2] && !listing)) return false;
    const browser = dependencies.storeService;
    if (!browser?.observeFirstListing || !browser.applyFirstListing) {
      throw new PublishingRequestError("first_listing_browser_unavailable", "店铺浏览器不支持首次上架流程。", 409);
    }
    const boundary = {
      now: dependencies.now,
      review: listingReviewer(database, dependencies.dataDir, dependencies.adapters),
      observeFirstListing: browser.observeFirstListing, applyFirstListing: browser.applyFirstListing,
    };
    if (storeId) {
      sendJson(response, 200, await scanFirstListingStore(database, boundary, storeId, now));
      return true;
    }
    const attemptId = decodeURIComponent(listing![1]!);
    const run = await database.queryOne<{ storeId: string }>(
      'SELECT store_id AS "storeId" FROM first_listing_runs WHERE attempt_id = $1', [attemptId],
    );
    if (!run) throw new PublishingRequestError("not_found", "未找到该商品的首次上架记录。", 404);
    sendJson(response, 202, await scanFirstListingStore(database, boundary, run.storeId, now, listing![2] === "recheck" ? { recheckAttemptId: attemptId } : { listAttemptId: attemptId }));
  } catch (error) { sendPublishingError(response, error); }
  return true;
};
