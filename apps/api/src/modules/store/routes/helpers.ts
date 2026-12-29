import { validPadGroups, type FirstListingAction, type FirstListingTarget } from "@commerce/contracts";
import type { WorkerCapability } from "@commerce/contracts";
import type { Context } from "hono";
import type { AppDatabase } from "../../../db/pool.js";
import type { SchemaDatabase } from "../../../db/schema-db.js";
import { StoreRequestError } from "../errors.js";
import type { SheinOpenApiClient, SheinOpenApiStoreCredentials } from "../openapi/types.js";
import {
  getActiveBrowserProvider,
  getStoreBrowserBinding,
  getStoreOpenApiCredentials,
} from "../stores.js";
import type { Cn46BackfillPlan, StoreMarketAnalysisQuery } from "../types.js";

export interface StoreRouteDeps {
  database: SchemaDatabase;
  appDb: AppDatabase;
  sheinOpenApi?: SheinOpenApiClient;
  now: () => Date;
}

export async function readJsonBody<T = Record<string, unknown>>(c: Context): Promise<T> {
  const rawText = await c.req.text();
  const trimmed = rawText.trim();
  if (!trimmed) return {} as T;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    throw new StoreRequestError("invalid_request", "Provide valid JSON.", 400);
  }
}

export function requireSheinOpenApiClient(deps: StoreRouteDeps): SheinOpenApiClient {
  if (!deps.sheinOpenApi) {
    throw new StoreRequestError(
      "shein_openapi_not_configured",
      "SHEIN OpenAPI is not configured. Set SHEIN_OPENAPI_APP_ID and SHEIN_OPENAPI_APP_SECRET.",
      409,
    );
  }
  return deps.sheinOpenApi;
}

export async function resolveOptionalStoreApi(
  deps: StoreRouteDeps,
  storeId: string,
): Promise<{ client: SheinOpenApiClient; credentials: SheinOpenApiStoreCredentials } | undefined> {
  const credentials = await getStoreOpenApiCredentials(deps.database, storeId);
  if (!credentials) return undefined;
  const client = requireSheinOpenApiClient(deps);
  if (client.env !== credentials.environment) {
    throw new StoreRequestError("store_identity_mismatch", "SHEIN API 授权环境不一致。", 409);
  }
  return { client, credentials };
}

export async function requireStoreApi(
  deps: StoreRouteDeps,
  storeId: string,
): Promise<{ client: SheinOpenApiClient; credentials: SheinOpenApiStoreCredentials }> {
  const api = await resolveOptionalStoreApi(deps, storeId);
  if (!api) {
    throw new StoreRequestError(
      "shein_openapi_authorization_required",
      "请先在店铺管理中完成 SHEIN API 授权。",
      409,
    );
  }
  return api;
}

export async function requireZiniaoBinding(database: SchemaDatabase, storeId: string) {
  const binding = await getStoreBrowserBinding(database, storeId, "ziniao");
  if (!binding) {
    throw new StoreRequestError("browser_binding_required", "Bind this store to Ziniao first.", 409);
  }
  return binding;
}

export async function resolveStoreBrowserCapability(
  database: SchemaDatabase,
  storeId: string,
): Promise<{
  provider: "cloak" | "ziniao";
  capability: WorkerCapability;
  binding?: Awaited<ReturnType<typeof requireZiniaoBinding>>;
}> {
  const provider = await getActiveBrowserProvider(database);
  const binding = provider === "ziniao" ? await requireZiniaoBinding(database, storeId) : undefined;
  return {
    provider,
    capability: provider === "ziniao" ? "ziniao" : "cloak",
    ...(binding ? { binding } : {}),
  };
}

export function nonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new StoreRequestError("invalid_request", `${label} is required.`, 400);
  }
  return value.trim();
}

export function nonEmptyRouteParam(value: string | undefined, label: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(value ?? "");
  } catch {
    throw new StoreRequestError("invalid_request", `${label} is invalid.`, 400);
  }
  return nonEmptyString(decoded, label);
}

export function isoDateTime(value: unknown, label: string): string {
  if (typeof value !== "string" || !value || !Number.isFinite(Date.parse(value))) {
    throw new StoreRequestError("invalid_request", `${label} must be an ISO date-time.`, 400);
  }
  return new Date(value).toISOString();
}

export function validHttpUrl(value: unknown, label: string): string {
  const text = nonEmptyString(value, label);
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    throw new StoreRequestError("invalid_request", `${label} must be a valid http(s) URL.`, 400);
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
    throw new StoreRequestError("invalid_request", `${label} must use http or https.`, 400);
  }
  return text;
}

export function parseStringRecord(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string" && item.length > 0) {
      result[key] = item;
    }
  }
  return result;
}

function positiveNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function parseCn46BackfillPlan(value: unknown, routeSpu: string): Cn46BackfillPlan {
  const plan = value as Partial<Cn46BackfillPlan> | null;
  if (
    !plan
    || typeof plan !== "object"
    || nonEmptyString(plan.spu, "SPU") !== routeSpu
    || plan.sourceSize !== "CN32"
    || plan.targetSize !== "CN46"
    || !Array.isArray(plan.colors)
    || plan.colors.length === 0
  ) {
    throw new StoreRequestError(
      "invalid_request",
      "Provide a matching SPU and a non-empty CN32 to CN46 maintenance plan.",
      400,
    );
  }
  const itemCode = nonEmptyString(plan.itemCode, "Item code");
  const colors = plan.colors.map((candidate) => {
    const color = candidate as Cn46BackfillPlan["colors"][number];
    if (
      !color
      || typeof color !== "object"
      || typeof color.price !== "string"
      || !color.price.trim()
      || color.package?.unit !== "cm"
      || !positiveNumber(color.package.weightGrams)
      || !positiveNumber(color.package.dimensionsCm?.length)
      || !positiveNumber(color.package.dimensionsCm?.width)
      || !positiveNumber(color.package.dimensionsCm?.height)
      || color.warehouse?.inventory !== 1
    ) {
      throw new StoreRequestError(
        "invalid_request",
        "Every CN46 color needs a price, positive package measurements, and inventory 1.",
        400,
      );
    }
    return {
      color: nonEmptyString(color.color, "Color"),
      skc: nonEmptyString(color.skc, "SKC"),
      price: color.price.trim(),
      package: {
        weightGrams: color.package.weightGrams,
        dimensionsCm: {
          length: color.package.dimensionsCm.length,
          width: color.package.dimensionsCm.width,
          height: color.package.dimensionsCm.height,
        },
        unit: "cm" as const,
      },
      warehouse: {
        name: nonEmptyString(color.warehouse.name, "Warehouse"),
        inventory: 1 as const,
      },
    };
  });
  return { spu: routeSpu, itemCode, sourceSize: "CN32", targetSize: "CN46", colors };
}

export function parseFirstListing(value: unknown) {
  const { target, action, quoteCents } = (value ?? {}) as {
    target?: FirstListingTarget;
    action?: FirstListingAction;
    quoteCents?: number;
  };
  if (
    !target
    || typeof target.productCode !== "string"
    || !target.productCode
    || !Number.isFinite(Date.parse(target.submittedAt))
    || target.warehouse !== "零界限-美东JFK"
    || !Array.isArray(target.skus)
    || !target.skus.length
    || target.skus.some(
      (sku) =>
        typeof sku?.storeSku !== "string"
        || !sku.storeSku
        || !Number.isSafeInteger(sku.priceCents)
        || sku.priceCents <= 0
        || ![0, 1, 100].includes(sku.inventory),
    )
    || new Set(target.skus.map((sku) => sku.storeSku)).size !== target.skus.length
    || !Array.isArray(target.pads)
    || target.pads.some(
      (pad) =>
        typeof pad?.platformImageId !== "string"
        || !pad.platformImageId.startsWith("/")
        || typeof pad.color !== "string"
        || !pad.color
        || typeof pad.resourceId !== "string"
        || !pad.resourceId,
    )
    || !Array.isArray(target.galleries)
    || target.galleries.some(
      (gallery) =>
        typeof gallery?.color !== "string"
        || !gallery.color
        || !Array.isArray(gallery.platformImageIds)
        || !gallery.platformImageIds.length
        || gallery.platformImageIds.some((id) => typeof id !== "string" || !id.startsWith("/")),
    )
    || (target.pads.length > 0 && !validPadGroups(target.pads, target.galleries))
    || (target.spu !== undefined && (typeof target.spu !== "string" || !/^[A-Za-z0-9_-]+$/.test(target.spu)))
    || (action !== undefined
      && (!target.spu
        || !["accept_quote", "reject_quote", "recolor", "price", "hold_listing", "stock", "list"].includes(action)))
    || ((action === "accept_quote" || action === "reject_quote")
      && (!Number.isSafeInteger(quoteCents) || quoteCents! < 0))
  ) {
    throw new StoreRequestError("invalid_request", "Provide a valid SHEIN first listing target and action.", 400);
  }
  return { target, action, quoteCents };
}

export function parseMarketAnalysisQuery(rawBody: unknown): StoreMarketAnalysisQuery {
  const body = (rawBody && typeof rawBody === "object" && !Array.isArray(rawBody) ? rawBody : {}) as {
    category?: unknown;
    site?: unknown;
    limit?: unknown;
  };
  const category = body.category === undefined ? "women_shoes" : body.category;
  if (category !== "women_shoes" && category !== "women_apparel" && category !== "women_bags" && category !== "women_brooches") {
    throw new StoreRequestError(
      "invalid_request",
      "Category must be women_shoes, women_apparel, women_bags, or women_brooches.",
      400,
    );
  }
  const site = body.site === undefined ? "US" : body.site;
  if (site !== "US") {
    throw new StoreRequestError("invalid_request", "Only US site is supported for market analysis.", 400);
  }
  const rawLimit = body.limit === undefined ? 200 : Number(body.limit);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 200) {
    throw new StoreRequestError("invalid_request", "Limit must be an integer between 1 and 200.", 400);
  }
  return { category, site, limit: rawLimit };
}
