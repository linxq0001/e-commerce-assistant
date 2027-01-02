import type { SchemaDatabase } from "../../db/schema-db.js";
import { MaintenanceRequestError } from "../maintenance/errors.js";
import type {
  MaintenanceStorePort,
  OnlineProductSummary,
} from "../maintenance/types.js";
import {
  StoreCommerceError,
  type SettlementStoreCommercePort,
} from "../settlement/ports.js";
import { StoreRequestError } from "./errors.js";
import type {
  SheinOpenApiClient,
  SheinOpenApiStoreCredentials,
} from "./openapi/types.js";
import { listDisplayableStoreConnectionRecoveries } from "./recovery.js";
import {
  getStore,
  getStoreOpenApiCredentials,
  listStores,
} from "./stores.js";

export interface StoreInProcessPortDeps {
  database: SchemaDatabase;
  sheinOpenApi?: SheinOpenApiClient;
}

function resolveOpenApiCredentialsSyncError(
  sheinOpenApi: SheinOpenApiClient | undefined,
  credentials: Awaited<ReturnType<typeof getStoreOpenApiCredentials>>,
): { client: SheinOpenApiClient; credentials: SheinOpenApiStoreCredentials } | StoreRequestError {
  if (!credentials) {
    return new StoreRequestError(
      "shein_openapi_authorization_required",
      "请先在店铺管理中完成 SHEIN API 授权。",
      409,
    );
  }
  if (!sheinOpenApi) {
    return new StoreRequestError(
      "shein_openapi_not_configured",
      "SHEIN OpenAPI is not configured. Set SHEIN_OPENAPI_APP_ID and SHEIN_OPENAPI_APP_SECRET.",
      409,
    );
  }
  if (sheinOpenApi.env !== credentials.environment) {
    return new StoreRequestError("store_identity_mismatch", "SHEIN API 授权环境不一致。", 409);
  }
  return { client: sheinOpenApi, credentials };
}

export function createInProcessMaintenanceStorePort(
  deps: StoreInProcessPortDeps,
): MaintenanceStorePort {
  const requireApi = async (storeId: string) => {
    try {
      await getStore(deps.database, storeId);
      const creds = await getStoreOpenApiCredentials(deps.database, storeId);
      const resolved = resolveOpenApiCredentialsSyncError(deps.sheinOpenApi, creds);
      if (resolved instanceof StoreRequestError) {
        throw resolved;
      }
      return resolved;
    } catch (error) {
      if (error instanceof StoreRequestError) {
        throw new MaintenanceRequestError(
          error.code,
          error.message,
          error.status,
          error.retryable,
        );
      }
      throw error;
    }
  };

  const runApi = async <T>(storeId: string, fn: (api: {
    client: SheinOpenApiClient;
    credentials: SheinOpenApiStoreCredentials;
  }) => Promise<T>): Promise<T> => {
    const api = await requireApi(storeId);
    try {
      return await fn(api);
    } catch (error) {
      if (error instanceof StoreRequestError) {
        throw new MaintenanceRequestError(
          error.code,
          error.message,
          error.status,
          error.retryable,
        );
      }
      throw error;
    }
  };

  return {
    async listStores() {
      const items = await listStores(deps.database);
      return items.map((store) => {
        const ziniao = store.browserBindings.ziniao;
        const externalStoreName = ziniao?.externalStoreName?.trim() ?? "";
        const openApiReady = deps.sheinOpenApi
          ? Boolean(store.openApi && store.openApi.environment === deps.sheinOpenApi.env)
          : Boolean(store.openApi);
        return {
          storeId: store.storeId,
          name: store.name,
          platform: store.platform,
          ...(ziniao ? { browserProvider: "ziniao" as const } : {}),
          ...(openApiReady ? { openApiReady: true } : {}),
          ...(externalStoreName ? { browserStoreName: externalStoreName } : {}),
          ...(store.connectionStatus ? { connectionStatus: store.connectionStatus } : {}),
        };
      });
    },
    listOnlineProducts(storeId) {
      return runApi(storeId, ({ client, credentials }) => client.listOnlineProducts(credentials));
    },
    readOnlineProduct(storeId, product: OnlineProductSummary) {
      return runApi(storeId, ({ client, credentials }) =>
        client.readOnlineProduct(credentials, { spu: product.spu, itemCode: product.itemCode }),
      );
    },
    submitCn46Backfill(storeId, plan) {
      return runApi(storeId, ({ client, credentials }) => client.submitCn46Backfill(credentials, plan));
    },
    listWarehouses(storeId) {
      return runApi(storeId, ({ client, credentials }) => client.listWarehouses(credentials));
    },
    modifySkcShelf(storeId, items) {
      return runApi(storeId, ({ client, credentials }) => client.modifySkcShelf(credentials, items));
    },
    changeInventoryV2(storeId, input) {
      return runApi(storeId, ({ client, credentials }) => client.changeInventoryV2(credentials, input));
    },
    updateCost(storeId, input) {
      return runApi(storeId, ({ client, credentials }) => client.updateCost(credentials, input));
    },
    updateSpuTitle(storeId, input) {
      return runApi(storeId, ({ client, credentials }) => client.updateSpuTitle(credentials, input));
    },
  };
}

export function createInProcessSettlementStoreCommercePort(
  deps: StoreInProcessPortDeps,
): SettlementStoreCommercePort {
  const runApi = async <T>(storeId: string, fn: (api: {
    client: SheinOpenApiClient;
    credentials: SheinOpenApiStoreCredentials;
    storeCode: string;
  }) => Promise<T>): Promise<T> => {
    try {
      const store = await getStore(deps.database, storeId);
      const creds = await getStoreOpenApiCredentials(deps.database, storeId);
      const resolved = resolveOpenApiCredentialsSyncError(deps.sheinOpenApi, creds);
      if (resolved instanceof StoreRequestError) {
        throw resolved;
      }
      return await fn({ ...resolved, storeCode: store.platformStoreId });
    } catch (error) {
      if (error instanceof StoreRequestError) {
        throw new StoreCommerceError(error.code, error.message, error.status);
      }
      throw error;
    }
  };

  return {
    async listStores() {
      const [stores, recoveries] = await Promise.all([
        listStores(deps.database),
        listDisplayableStoreConnectionRecoveries(deps.database),
      ]);
      const recoverySet = new Set(recoveries.map((item) => item.storeId));
      return stores.map((store) => {
        const openApiReady = deps.sheinOpenApi
          ? Boolean(store.openApi && store.openApi.environment === deps.sheinOpenApi.env)
          : Boolean(store.openApi);
        const ziniao = store.browserBindings.ziniao;
        const ziniaoExternalStoreId = ziniao?.externalStoreId?.trim();
        const ziniaoExternalStoreName = ziniao?.externalStoreName?.trim();
        return {
          storeId: store.storeId,
          storeName: store.name,
          connectionStatus: openApiReady ? "connected" : store.connectionStatus || "not_connected",
          connectionRecoveryActive: !openApiReady && recoverySet.has(store.storeId),
          openApiReady,
          ...(ziniaoExternalStoreId ? { ziniaoExternalStoreId } : {}),
          ...(ziniaoExternalStoreName ? { ziniaoExternalStoreName } : {}),
        };
      });
    },
    async readOrders(storeId, query) {
      const page = await runApi(storeId, ({ client, credentials }) => client.readOrders(credentials, query));
      return {
        ...page,
        items: page.items.map((item) => ({
          lineId: item.lineId,
          sourceRow: 0,
          orderNumber: item.orderNumber,
          orderStatus: item.orderStatus,
          orderCreatedAt: item.orderCreatedAt,
          updatedAt: item.updatedAt || item.orderCreatedAt,
          requiredAt: item.requiredAt,
          productName: item.productName,
          productCode: item.productCode,
          spec: item.spec,
          size: item.spec.includes("-") ? item.spec.slice(item.spec.lastIndexOf("-") + 1).trim() : "",
          sheinSku: item.sheinSku,
          skc: item.skc,
          productId: item.productId,
          trackingNumber: item.trackingNumber,
          packageCode: item.packageCode,
          currency: item.currency,
          expectedIncomeUsd: item.expectedIncome,
          consumptionTaxCny: item.consumptionTaxCny,
          fulfillmentServiceFeeCny: item.fulfillmentServiceFeeCny,
          fulfillmentFeeUsd: item.fulfillmentFeeUsd ?? null,
          shippingSubsidyUsd: item.shippingSubsidyUsd ?? null,
          stockMark: item.stockMark,
          fulfillmentMode: item.fulfillmentMode ?? "",
          signedAt: item.signedAt ?? "",
          productImageUrl: item.productImageUrl ?? "",
          state: item.state,
          city: item.city,
        })),
      };
    },
    readReturns(storeId, query) {
      return runApi(storeId, ({ client, credentials }) => client.readReturns(credentials, query));
    },
    readOnlineProductCatalog(storeId) {
      return runApi(storeId, ({ client, credentials, storeCode }) =>
        client.readOnlineProductCatalog(credentials, storeCode));
    },
  };
}
