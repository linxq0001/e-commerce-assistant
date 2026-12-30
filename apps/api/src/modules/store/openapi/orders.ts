import { StoreRequestError } from "../errors.js";
import type {
  StoreCommercePage,
  StoreCommerceQuery,
  StoreOrderLine,
  StoreReturnCase,
} from "../types.js";
import {
  amount,
  asRecord,
  clean,
  splitSheinOrderWindows,
  type OpenApiTransport,
} from "./oauth.js";
import type { SheinOpenApiStoreCredentials } from "./types.js";

const SHEIN_ORDER_PAGE_SIZE = 30;
const SHEIN_AFTERSALES_DETAIL_BATCH_SIZE = 10;
const SHEIN_EMPTY_SLICE_FAST_FORWARD_LIMIT = 5;
const SHEIN_CURSOR_PREFIX = "shein-openapi-v1:";

const ORDER_STATUS_LABELS: Record<string, string> = {
  "1": "待处理",
  "2": "待发货",
  "3": "待SHEIN发货",
  "4": "已发货",
  "5": "已签收",
  "6": "已退款",
  "7": "待揽收",
  "8": "已报损",
  "9": "已拒收",
};

const AFTERSALES_STATUS_LABELS: Record<string, string> = {
  "1": "待处理",
  "2": "待审核",
  "3": "待买家选择",
  "4": "待买家退货",
  "5": "待交接",
  "6": "已妥投",
  "7": "退货异常待审核",
  "8": "SHEIN仓中转",
  "9": "同意退款",
  "10": "争议处理中",
  "11": "已关闭",
  "12": "已完成",
  "13": "已取消",
  "14": "待补发",
  "15": "待卖家上传面单",
  "16": "待买家反馈",
};

const RETURN_PACKAGE_STATUS_LABELS: Record<string, string> = {
  "0": "未寄出",
  "1": "待揽收",
  "2": "运输中",
  "3": "派送中",
  "4": "已妥投",
  "5": "已签收",
  "6": "退回中",
  "8": "运输中",
};

const DELIVERY_TYPE_LABELS: Record<string, string> = {
  "1": "平台物流",
  "2": "商家自发货",
  "4": "自送自提",
  "21": "上门查货",
};

const ORDER_TYPE_FULFILLMENT_LABELS: Record<string, string> = {
  "4": "认证仓转自发货",
  "5": "认证仓发货",
};

function resolveFulfillmentMode(
  order: Record<string, unknown>,
  goods: Record<string, unknown>,
  matchedPackage?: Record<string, unknown>,
): string {
  const explicitMode = clean(
    order.fulfillmentMode
    ?? order.deliveryMode
    ?? order.shipMode
    ?? goods.fulfillmentMode
    ?? matchedPackage?.deliveryMode,
  );
  if (explicitMode) return explicitMode;

  const orderTypeCode = clean(order.orderType);
  if (orderTypeCode && ORDER_TYPE_FULFILLMENT_LABELS[orderTypeCode]) {
    return ORDER_TYPE_FULFILLMENT_LABELS[orderTypeCode]!;
  }

  const deliveryTypeCode = clean(order.deliveryType ?? matchedPackage?.deliveryType);
  if (deliveryTypeCode) {
    return DELIVERY_TYPE_LABELS[deliveryTypeCode] ?? deliveryTypeCode;
  }

  return clean(goods.storageTag);
}

function resolveSignedAt(
  order: Record<string, unknown>,
  goods: Record<string, unknown>,
  matchedPackage?: Record<string, unknown>,
): string {
  return parseSheinUtc8ToIso(
    order.orderReceiptTime
    || goods.orderReceiptTime
    || goods.signTime
    || goods.orderSignTime
    || matchedPackage?.signTime
    || matchedPackage?.deliveryTime
    || matchedPackage?.receiveTime
    || order.signTime
    || order.orderSignTime
    || order.receiveTime
    || order.deliveryTime,
  );
}

function resolveProductImageUrl(goods: Record<string, unknown>): string {
  return clean(
    goods.spuPicURL
    ?? goods.spuPicUrl
    ?? goods.goodsImg
    ?? goods.skuPicUrl
    ?? goods.skuPicURL
    ?? goods.picUrl,
  );
}

export function createOpenApiOrdersOps(transport: OpenApiTransport) {
  async function readOrders(
    credentials: SheinOpenApiStoreCredentials,
    query: StoreCommerceQuery,
  ): Promise<StoreCommercePage<StoreOrderLine>> {
    const slices = splitSheinOrderWindows(query.from, query.to);
    if (!slices.length) return { items: [] };

    let { sliceIndex, page } = parseCursor(query.cursor);
    let fastForwarded = 0;

    while (sliceIndex < slices.length) {
      const slice = slices[sliceIndex]!;
      const listInfo = await transport.postBusinessApi<{
        count?: number;
        orderList?: Array<{
          orderNo?: string;
          orderStatus?: string | number;
          orderCreateTime?: string;
          orderUpdateTime?: string;
        }>;
      }>(credentials, "/open-api/order/order-list", {
        queryType: 1,
        startTime: slice.startTime,
        endTime: slice.endTime,
        page,
        pageSize: SHEIN_ORDER_PAGE_SIZE,
      });

      const orderList = Array.isArray(listInfo?.orderList) ? listInfo.orderList : [];
      const total = Number(listInfo?.count);
      const hasMoreInSlice = Number.isFinite(total)
        ? page * SHEIN_ORDER_PAGE_SIZE < total
        : orderList.length === SHEIN_ORDER_PAGE_SIZE;

      const nextCursor = hasMoreInSlice
        ? encodeCursor(sliceIndex, page + 1)
        : sliceIndex + 1 < slices.length
          ? encodeCursor(sliceIndex + 1, 1)
          : undefined;

      const orderNos = orderList.map((item) => clean(item?.orderNo)).filter(Boolean);
      const createTimeByOrderNo = new Map<string, string>();
      for (const item of orderList) {
        const no = clean(item?.orderNo);
        const ct = clean(item?.orderCreateTime);
        if (no && ct) createTimeByOrderNo.set(no, ct);
      }

      if (!orderNos.length) {
        if (
          !hasMoreInSlice
          && sliceIndex + 1 < slices.length
          && fastForwarded < SHEIN_EMPTY_SLICE_FAST_FORWARD_LIMIT
        ) {
          sliceIndex += 1;
          page = 1;
          fastForwarded += 1;
          continue;
        }
        return {
          items: [],
          ...(nextCursor ? { nextCursor } : {}),
        };
      }

      const details = await transport.postBusinessApi<unknown>(
        credentials,
        "/open-api/order/order-detail",
        { orderNoList: orderNos },
      );
      const detailList = Array.isArray(details) ? details : [];
      const items = detailList.flatMap((detail) => {
        const no = clean(asRecord(detail).orderNo);
        return mapOrderDetailToLines(detail, query.from, query.to, createTimeByOrderNo.get(no));
      });
      return {
        items,
        ...(nextCursor ? { nextCursor } : {}),
      };
    }

    return { items: [] };
  }

  async function readReturns(
    credentials: SheinOpenApiStoreCredentials,
    query: StoreCommerceQuery,
  ): Promise<StoreCommercePage<StoreReturnCase>> {
    const slices = splitSheinOrderWindows(query.from, query.to);
    if (!slices.length) return { items: [] };

    let { sliceIndex, page } = parseCursor(query.cursor);
    let fastForwarded = 0;

    while (sliceIndex < slices.length) {
      const slice = slices[sliceIndex]!;
      const listInfo = await transport.postBusinessApi<{
        count?: number;
        list?: Array<{
          aftersalesOrderNo?: string;
          aftersalesOrderSubStatus?: string | number;
          requestTime?: string;
          updateTime?: string;
        }>;
      }>(credentials, "/open-api/after-sales-order/list", {
        queryType: 1,
        startTime: slice.startTime,
        endTime: slice.endTime,
        page,
        pageSize: SHEIN_ORDER_PAGE_SIZE,
      });

      const listEntries = Array.isArray(listInfo?.list) ? listInfo.list : [];
      const total = Number(listInfo?.count);
      const hasMoreInSlice = Number.isFinite(total)
        ? page * SHEIN_ORDER_PAGE_SIZE < total
        : listEntries.length === SHEIN_ORDER_PAGE_SIZE;

      const nextCursor = hasMoreInSlice
        ? encodeCursor(sliceIndex, page + 1)
        : sliceIndex + 1 < slices.length
          ? encodeCursor(sliceIndex + 1, 1)
          : undefined;

      const updateTimeByNo = new Map<string, string>();
      const aftersalesOrderNos: string[] = [];
      for (const entry of listEntries) {
        const no = clean(entry?.aftersalesOrderNo);
        if (!no) continue;
        aftersalesOrderNos.push(no);
        const updated = clean(entry?.updateTime);
        if (updated) updateTimeByNo.set(no, updated);
      }

      if (!aftersalesOrderNos.length) {
        if (
          !hasMoreInSlice
          && sliceIndex + 1 < slices.length
          && fastForwarded < SHEIN_EMPTY_SLICE_FAST_FORWARD_LIMIT
        ) {
          sliceIndex += 1;
          page = 1;
          fastForwarded += 1;
          continue;
        }
        return {
          items: [],
          ...(nextCursor ? { nextCursor } : {}),
        };
      }

      const detailList: unknown[] = [];
      for (let offset = 0; offset < aftersalesOrderNos.length; offset += SHEIN_AFTERSALES_DETAIL_BATCH_SIZE) {
        const chunk = aftersalesOrderNos.slice(offset, offset + SHEIN_AFTERSALES_DETAIL_BATCH_SIZE);
        const details = await transport.postBusinessApi<unknown>(
          credentials,
          "/open-api/after-sales-order/details",
          { aftersalesOrderNos: chunk },
        );
        if (Array.isArray(details)) detailList.push(...details);
      }
      const items = detailList.flatMap((detail) => {
        const no = clean(asRecord(detail).aftersalesOrderNo);
        const mapped = mapAfterSalesDetailToReturnCase(detail, {
          fromIso: query.from,
          toIso: query.to,
          ...(updateTimeByNo.has(no) ? { listUpdateTime: updateTimeByNo.get(no)! } : {}),
        });
        return mapped ? [mapped] : [];
      });
      return {
        items,
        ...(nextCursor ? { nextCursor } : {}),
      };
    }

    return { items: [] };
  }

  return {
    readOrders,
    readReturns,
  };
}

export function mapOrderDetailToLines(
  rawDetail: unknown,
  fromIso?: string,
  toIso?: string,
  listOrderCreateTime?: string,
): StoreOrderLine[] {
  const order = asRecord(rawDetail);
  const orderNumber = clean(order.orderNo);
  if (!orderNumber) return [];

  const orderStatusCode = clean(order.orderStatus);
  const orderStatusLabel = ORDER_STATUS_LABELS[orderStatusCode] ?? orderStatusCode;
  const orderCreatedAt = parseSheinUtc8ToIso(
    order.orderAllocateTime || listOrderCreateTime || order.orderTime,
  );
  const updatedAt =
    parseSheinUtc8ToIso(order.orderMsgUpdateTime || order.orderAllocateTime || order.orderTime)
    || orderCreatedAt;
  const requiredAt = parseSheinUtc8ToIso(order.requestHandoverTime || order.needDeliveryTime);

  if (fromIso && toIso && orderCreatedAt) {
    const createdMs = Date.parse(orderCreatedAt);
    if (Number.isFinite(createdMs) && (createdMs < Date.parse(fromIso) || createdMs > Date.parse(toIso))) {
      return [];
    }
  }

  const receiveMsg = asRecord(order.receiveMsg);
  const state = clean(receiveMsg.province);
  const city = clean(receiveMsg.city);
  const orderCurrency = clean(order.orderCurrency || order.saleCurrency);

  const packages = Array.isArray(order.packageWaybillList)
    ? order.packageWaybillList.map(asRecord)
    : [];
  const packageByGoodsId = new Map<string, Record<string, unknown>>();
  for (const pkg of packages) {
    const inventories = Array.isArray(pkg.productInventoryList) ? pkg.productInventoryList : [];
    for (const inv of inventories) {
      const productId = clean(asRecord(inv).productId);
      if (productId && !packageByGoodsId.has(productId)) {
        packageByGoodsId.set(productId, pkg);
      }
    }
  }
  const fallbackPackage = packages.length === 1 ? packages[0] : undefined;

  const goodsList = Array.isArray(order.orderGoodsInfoList)
    ? order.orderGoodsInfoList.map(asRecord)
    : [];

  const orderShippingSubsidyUsd = amount(order.sellerShippingFee);
  const orderTotalFulfillmentFeeUsd = amount(order.totalPerformanceServiceCharge);
  const chargedPackageKeys = new Set<string>();
  const usedLineIds = new Set<string>();

  return goodsList.map((goods, index) => {
    const goodsId = clean(goods.goodsId);
    const sheinSku = clean(goods.skuCode);
    const spec = extractSpec(goods.skuAttribute);
    const baseLineId = goodsId
      ? `${orderNumber}|${goodsId}`
      : [orderNumber, "", sheinSku, spec].join("|");
    let lineId = baseLineId;
    if (usedLineIds.has(lineId)) {
      let suffix = 2;
      while (usedLineIds.has(`${baseLineId}#${suffix}`)) suffix += 1;
      lineId = `${baseLineId}#${suffix}`;
    }
    usedLineIds.add(lineId);
    const matchedPackage = packageByGoodsId.get(goodsId) ?? fallbackPackage;
    const goodsStatusCode = clean(goods.newGoodsStatus);
    const orderStatus = ORDER_STATUS_LABELS[goodsStatusCode] ?? (goodsStatusCode || orderStatusLabel);

    const itemPerformanceFee = amount(goods.performanceServiceCharge);
    let fulfillmentFeeUsd = 0;
    if (itemPerformanceFee > 0) {
      fulfillmentFeeUsd = itemPerformanceFee;
    } else if (matchedPackage) {
      const pkgKey =
        clean(matchedPackage.packageNo || matchedPackage.waybillNo || matchedPackage.deliveryNo)
        || "__default_pkg__";
      if (!chargedPackageKeys.has(pkgKey)) {
        chargedPackageKeys.add(pkgKey);
        const pkgFee = amount(matchedPackage.performanceServiceCharge);
        fulfillmentFeeUsd =
          pkgFee > 0 ? pkgFee : packages.length <= 1 && index === 0 ? orderTotalFulfillmentFeeUsd : 0;
      }
    } else if (index === 0) {
      fulfillmentFeeUsd = orderTotalFulfillmentFeeUsd;
    }

    const shippingSubsidyUsd = index === 0 ? orderShippingSubsidyUsd : 0;

    return {
      lineId,
      orderNumber,
      orderStatus,
      orderCreatedAt,
      updatedAt,
      requiredAt,
      productName: clean(goods.goodsTitle),
      productCode: clean(goods.goodsSn || goods.sellerSku),
      spec,
      sheinSku,
      skc: clean(goods.skc),
      productId: goodsId,
      trackingNumber: clean(matchedPackage?.waybillNo || matchedPackage?.deliveryNo),
      packageCode: clean(matchedPackage?.packageNo),
      currency: orderCurrency,
      expectedIncome: amount(goods.estimatedIncome ?? goods.sellerCurrencyPrice ?? goods.costPrice),
      consumptionTaxCny: amount(goods.saleTax),
      fulfillmentServiceFeeCny: amount(
        goods.performanceServiceCharge ?? matchedPackage?.performanceServiceCharge,
      ),
      fulfillmentFeeUsd,
      shippingSubsidyUsd,
      stockMark: clean(goods.storageTag),
      fulfillmentMode: resolveFulfillmentMode(order, goods, matchedPackage),
      signedAt: resolveSignedAt(order, goods, matchedPackage),
      productImageUrl: resolveProductImageUrl(goods),
      state,
      city,
    };
  });
}

export function mapAfterSalesDetailToReturnCase(
  rawDetail: unknown,
  options: { fromIso?: string; toIso?: string; listUpdateTime?: string } = {},
): StoreReturnCase | undefined {
  const entry = asRecord(rawDetail);
  const returnId = clean(entry.aftersalesOrderNo);
  if (!returnId) return undefined;

  const createdAt = parseSheinUtc8ToIso(entry.requestTime);
  if (options.fromIso && options.toIso && createdAt) {
    const createdMs = Date.parse(createdAt);
    if (
      Number.isFinite(createdMs)
      && (createdMs < Date.parse(options.fromIso) || createdMs > Date.parse(options.toIso))
    ) {
      return undefined;
    }
  }

  const statusCode = clean(entry.aftersalesOrderSubStatus);
  const status = AFTERSALES_STATUS_LABELS[statusCode] ?? statusCode;
  const updatedAt =
    parseSheinUtc8ToIso(
      options.listUpdateTime
      || entry.resolutionConfirmTime
      || entry.sellerHandleTime
      || entry.etaTime
      || entry.requestTime,
    ) || createdAt;
  const isCompleted = ["9", "11", "12", "13"].includes(statusCode) || /成功|完成|取消|关闭/.test(status);
  const completedAt = isCompleted
    ? parseSheinUtc8ToIso(entry.resolutionConfirmTime || options.listUpdateTime || entry.etaTime)
    : "";

  const logistics = Array.isArray(entry.returnLogisticsInfo) ? asRecord(entry.returnLogisticsInfo[0]) : {};
  const pkgStatusCode = clean(logistics.returnPackageStatus);
  const returnPackageStatus = RETURN_PACKAGE_STATUS_LABELS[pkgStatusCode] ?? pkgStatusCode;

  const goodsList = Array.isArray(entry.goodsList) ? entry.goodsList.map(asRecord) : [];
  const reasons = new Set<string>();
  for (const goods of goodsList) {
    const rawReasons = Array.isArray(goods.aftersalesReasonList)
      ? goods.aftersalesReasonList.map(asRecord)
      : [];
    const zhReason = rawReasons.find(
      (r) => ["zh", "zh-cn", "cn"].includes(clean(r.language).toLowerCase()) && clean(r.reason),
    );
    const picked = zhReason ?? rawReasons.find((r) => clean(r.reason));
    const text = clean(picked?.reason);
    if (text) reasons.add(text);
  }

  const costSummary = asRecord(entry.costSummary);
  const refundAmount = amount(
    costSummary.totalGoodsSettlePrice
    ?? costSummary.totalEstimateIncomeMoney
    ?? goodsList.reduce(
      (sum, goods) => sum + amount(goods.goodsSettlePrice ?? goods.estimateIncomeMoney),
      0,
    ),
  );

  return {
    returnId,
    returnNumber: clean(entry.returnOrderNo) || returnId,
    orderNumber: clean(entry.orderNo),
    status,
    ...(returnPackageStatus ? { returnPackageStatus } : {}),
    reason: [...reasons].join("；"),
    createdAt,
    updatedAt,
    completedAt,
    currency: clean(entry.currency),
    refundAmount,
    carrier: clean(logistics.expressCompanyName),
    trackingNumber: clean(logistics.expressNo),
    items: goodsList.map((goods) => {
      const orderGoodsId = clean(goods.orderGoodsId || goods.entityId);
      return {
        itemId: [returnId, orderGoodsId].join("|"),
        orderLineId: "",
        productId: clean(goods.entityId || goods.orderGoodsId),
        productCode: clean(goods.goodsSn),
        productName: clean(goods.goodsTitle),
        sku: clean(goods.skuCode || goods.skuSn),
        spec: extractSpec(goods.goodsAttributes ?? goods.skuAttribute),
        quantity: Math.max(1, Math.trunc(amount(goods.quantity) || 1)),
      };
    }),
  };
}

function extractSpec(rawAttributes: unknown): string {
  if (!Array.isArray(rawAttributes) || !rawAttributes.length) return "";
  const items = rawAttributes
    .map(asRecord)
    .map((item) => ({
      language: clean(item.language).toLowerCase(),
      attrName: clean(item.attrName ?? item.attrValueNames),
    }))
    .filter((item) => Boolean(item.attrName) && item.attrName !== "-");
  if (!items.length) return "";

  const zhCodes = new Set(["zh", "zh-cn", "zh_cn", "cn", "chs"]);
  const enCodes = new Set(["en", "en-us", "en_us", "us"]);
  const preferred = items.filter((item) => zhCodes.has(item.language));
  const english = items.filter((item) => enCodes.has(item.language));
  const chosen = preferred.length ? preferred : english.length ? english : [items[0]!];
  return [...new Set(chosen.map((item) => item.attrName))].join("-");
}

function parseSheinUtc8ToIso(value: unknown): string {
  const text = clean(value);
  if (!text) return "";
  const normalized = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(text)
    ? `${text.replace(" ", "T")}+08:00`
    : text;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : "";
}

function parseCursor(cursor?: string): { sliceIndex: number; page: number } {
  if (!cursor) return { sliceIndex: 0, page: 1 };
  if (!cursor.startsWith(SHEIN_CURSOR_PREFIX)) {
    throw new StoreRequestError("invalid_request", "Invalid SHEIN OpenAPI cursor.", 400);
  }
  const [sliceRaw, pageRaw] = cursor.slice(SHEIN_CURSOR_PREFIX.length).split(":");
  const sliceIndex = Number(sliceRaw);
  const page = Number(pageRaw);
  if (!Number.isInteger(sliceIndex) || sliceIndex < 0 || !Number.isInteger(page) || page < 1) {
    throw new StoreRequestError("invalid_request", "Invalid SHEIN OpenAPI cursor.", 400);
  }
  return { sliceIndex, page };
}

function encodeCursor(sliceIndex: number, page: number): string {
  return `${SHEIN_CURSOR_PREFIX}${sliceIndex}:${page}`;
}
