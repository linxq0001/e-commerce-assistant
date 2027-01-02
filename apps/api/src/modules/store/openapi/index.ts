import { createOpenApiMediaOps } from "./media.js";
import { buildSheinAuthorizeUrl, createOpenApiTransport } from "./oauth.js";
import { createOpenApiOrdersOps } from "./orders.js";
import { createOpenApiPricingStockOps } from "./pricing-stock.js";
import { createOpenApiProductsOps } from "./products.js";
import type { SheinOpenApiClient, SheinOpenApiConfig, SheinOpenApiStoreCredentials } from "./types.js";

export * from "./types.js";
export {
  buildSheinAuthorizeUrl,
  createSheinOpenApiConfigFromEnv,
  decryptSheinSecretKey,
  formatSheinUtc8DateTime,
  signSheinOpenApiRequest,
  splitSheinOrderWindows,
} from "./oauth.js";
export { mapAfterSalesDetailToReturnCase, mapOrderDetailToLines } from "./orders.js";
export {
  collectPublicationMediaTasks,
  computeFirstListingMediaReceipts,
  mediaUploadKey,
  receiptId,
} from "./media.js";
export {
  buildSheinPublishPayload,
  extractSkcMainAndPpPricing,
  flattenSheinCategoryTree,
  isRegularFootwearSize,
  mapSheinAttributeTemplateToRuleSet,
  mapSheinDocumentStateToObservation,
  mapSheinSearchProductRows,
  mapSheinSpuInfoToCatalogSkcs,
  mapSheinSpuInfoToSnapshot,
  normalizeSheinFirstShelfTime,
  parseSheinCategorySuggestionRows,
  parseSheinDocumentStateRows,
  sanitizeSheinProductInfo,
} from "./products.js";
export {
  buildFirstListingObservationFromOpenApi,
  mapSheinDiscussToNegotiationTickets,
  parseSheinDiscussRows,
} from "./pricing-stock.js";

export function createSheinOpenApiClient(config: SheinOpenApiConfig): SheinOpenApiClient {
  const transport = createOpenApiTransport(config);
  const mediaOps = createOpenApiMediaOps(transport);

  const partialEditRef: {
    fn?: (
      credentials: SheinOpenApiStoreCredentials,
      spu: string,
      groups: Array<{ skc_name: string }>,
    ) => Promise<"submitted" | "not_applied" | "unknown">;
  } = {};

  const productsOps = createOpenApiProductsOps(transport, mediaOps, {
    ...(config.mediaBatchSize !== undefined ? { mediaBatchSize: config.mediaBatchSize } : {}),
    partialEdit: (credentials, spu, groups) => {
      if (!partialEditRef.fn) {
        throw new Error("partialEdit delegate not initialized.");
      }
      return partialEditRef.fn(credentials, spu, groups);
    },
  });
  const pricingStockOps = createOpenApiPricingStockOps(transport, productsOps.listWarehouses);
  partialEditRef.fn = pricingStockOps.partialEdit;
  const ordersOps = createOpenApiOrdersOps(transport);

  return {
    env: config.env,
    baseUrl: transport.baseUrl,
    authorizeBaseUrl: transport.authorizeBaseUrl,
    buildAuthorizeUrl: ({ redirectUrl, state }) =>
      buildSheinAuthorizeUrl({
        authorizeBaseUrl: transport.authorizeBaseUrl,
        appId: config.appId,
        redirectUrl,
        state,
      }),
    exchangeTempToken: transport.exchangeTempToken,
    getBusinessApi: transport.getBusinessApi,
    postBusinessApi: transport.postBusinessApi,
    queryStoreInfo: productsOps.queryStoreInfo,
    queryPublishQuota: productsOps.queryPublishQuota,
    listWarehouses: productsOps.listWarehouses,
    readCategories: productsOps.readCategories,
    suggestCategories: productsOps.suggestCategories,
    readRules: productsOps.readRules,
    listOnlineProducts: productsOps.listOnlineProducts,
    readOnlineProduct: productsOps.readOnlineProduct,
    readOnlineProductCatalog: productsOps.readOnlineProductCatalog,
    readOnlineSkcSnapshots: productsOps.readOnlineSkcSnapshots,
    submitCn46Backfill: productsOps.submitCn46Backfill,
    readOrders: ordersOps.readOrders,
    readReturns: ordersOps.readReturns,
    queryDocumentState: productsOps.queryDocumentState,
    syncPublicationStatus: productsOps.syncPublicationStatus,
    queryDiscussList: pricingStockOps.queryDiscussList,
    processDiscuss: pricingStockOps.processDiscuss,
    updateCost: pricingStockOps.updateCost,
    changeInventoryV2: pricingStockOps.changeInventoryV2,
    modifySkcShelf: pricingStockOps.modifySkcShelf,
    updateSpuTitle: pricingStockOps.updateSpuTitle,
    observeFirstListing: pricingStockOps.observeFirstListing,
    applyFirstListing: pricingStockOps.applyFirstListing,
    uploadPic: mediaOps.uploadPic,
    transformPic: mediaOps.transformPic,
    queryPublishFillInStandard: productsOps.queryPublishFillInStandard,
    publishOrEdit: productsOps.publishOrEdit,
    runPublicationStep: productsOps.runPublicationStep,
    stagePublicationForm: productsOps.stagePublicationForm,
    submitStagedPublication: productsOps.submitStagedPublication,
    hasStagedPublication: productsOps.hasStagedPublication,
  };
}
