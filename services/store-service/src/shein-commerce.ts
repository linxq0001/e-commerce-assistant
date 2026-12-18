import type {
  StoreCommercePage,
  StoreCommerceQuery,
  StoreOrderLine,
  StoreReturnCase,
} from "./store-browser.js";

export const sheinCommerceParserVersion = "shein-commerce-api-2";

/**
 * 在已登录的 SHEIN 卖家页面内调用列表页自身使用的只读接口。脚本只发送查询请求，
 * 不点击发货、退款或订单状态操作，也不调用任何写接口。
 */
export function sheinCommerceTableScript(
  kind: "orders" | "returns",
  query: StoreCommerceQuery,
): string {
  return `(async () => {
    const kind = ${JSON.stringify(kind)};
    const from = ${JSON.stringify(query.from)};
    const to = ${JSON.stringify(query.to)};
    const page = Math.max(1, Math.trunc(Number(${JSON.stringify(query.cursor ?? "1")}) || 1));
    const perPage = 50;
    const clean = (value) => String(value == null ? '' : value).trim();
    const amount = (value) => {
      const parsed = Number(clean(value).replace(/[^0-9.-]/g, ''));
      return Number.isFinite(parsed) ? parsed : 0;
    };
    const iso = (value) => {
      const text = clean(value);
      if (!text) return '';
      const normalized = /^\\d{4}-\\d{2}-\\d{2}[ T]\\d{2}:\\d{2}:\\d{2}$/.test(text)
        ? text.replace(' ', 'T') + 'Z'
        : text;
      const time = Date.parse(normalized);
      return Number.isFinite(time) ? new Date(time).toISOString() : '';
    };
    const inWindow = (value) => {
      const time = Date.parse(value);
      return !Number.isFinite(time) || (time >= Date.parse(from) && time <= Date.parse(to));
    };
    const dateTime = (value, endOfDay) => {
      const date = new Date(value).toISOString().slice(0, 10);
      return date + (endOfDay ? ' 23:59:59' : ' 00:00:00');
    };
    const post = async (path, body) => {
      const response = await fetch(path, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error('commerce-api-http-' + response.status);
      const payload = await response.json();
      if (!payload || String(payload.code) !== '0') {
        throw new Error(clean(payload?.msg || payload?.message || 'commerce-api-rejected'));
      }
      return payload.info;
    };
    const nextCursor = (rawItems, meta) => {
      const total = Number(meta?.count);
      const hasNext = Number.isFinite(total)
        ? page * perPage < total
        : rawItems.length === perPage;
      return hasNext ? String(page + 1) : undefined;
    };
    try {
      if (kind === 'orders') {
        const orderPage = await post('/gsp/orderPlus/listOrder', {
          allocateTimeStart: dateTime(from, false),
          allocateTimeEnd: dateTime(to, true),
          excludeOrderType: 5,
          tabIndex: 1,
          page,
          perPage,
        });
        const seeds = Array.isArray(orderPage?.data) ? orderPage.data : [];
        const orders = seeds.length
          ? await post('/gsp/orderPlus/listOrderItem', {
            orderPlusListPageVOList: seeds,
            tabIndex: 1,
            loadTimeline: true,
          })
          : [];
        if (!Array.isArray(orders)) throw new Error('commerce-order-response-unrecognized');
        const items = orders.flatMap((order) => {
          const orderNumber = clean(order?.orderNo);
          return (Array.isArray(order?.groupList) ? order.groupList : []).flatMap((group) => {
            const logisticsTimes = Array.isArray(group?.statusTimeline?.logisticsTimes)
              ? group.statusTimeline.logisticsTimes : [];
            const effectiveTimes = Array.isArray(group?.statusTimeline?.effectiveTimes)
              ? group.statusTimeline.effectiveTimes : [];
            const orderTime = logisticsTimes.find((time) => time?.timeCode === 'ORDER_TIME')
              || logisticsTimes.find((time) => time?.timeCode === 'ORDER_SPLIT_TIME');
            const requiredTime = effectiveTimes.find((time) => time?.timeCode === 'REQUEST_COLLECT_TIME');
            const orderCreatedAt = iso(orderTime?.g_zcs_time || orderTime?.time || order?.allocateTime);
            return (Array.isArray(group?.goodsList) ? group.goodsList : []).map((goods) => {
              const goodsId = clean(goods?.id || goods?.entityId);
              const sku = clean(goods?.skuCode || goods?.skuSn);
              const spec = clean(goods?.suffix);
              return {
                lineId: [orderNumber, goodsId, sku, spec].join('|'),
                orderNumber,
                orderStatus: clean(goods?.goodsPerformanceStatusDesc
                  || group?.packagePerformanceStatusDesc || order?.orderStatusDesc),
                orderCreatedAt,
                updatedAt: iso(order?.signedTime || order?.g_zcs_allocateTime || order?.allocateTime)
                  || orderCreatedAt,
                requiredAt: iso(requiredTime?.g_zcs_time || requiredTime?.time),
                productName: clean(goods?.goodsTitle),
                productCode: clean(goods?.goodsSn),
                spec,
                sheinSku: sku,
                skc: clean(goods?.skcName),
                productId: clean(goods?.entityId || goods?.id),
                trackingNumber: clean(group?.logistics?.expressCode),
                packageCode: clean(group?.groupNo || group?.logistics?.sellerNo),
                currency: clean(goods?.currencyCode),
                expectedIncome: amount(goods?.currencyPrice),
                consumptionTaxCny: 0,
                fulfillmentServiceFeeCny: 0,
                stockMark: '',
                state: '',
                city: '',
              };
            });
          });
        }).filter((item) => item.orderNumber && inWindow(item.orderCreatedAt));
        return JSON.stringify({
          ok: true,
          parserVersion: ${JSON.stringify(sheinCommerceParserVersion)},
          items,
          nextCursor: nextCursor(seeds, orderPage?.meta),
        });
      }

      const returnPage = await post('/gsp/aftersalesOrder/list', {
        quickType: 0,
        page,
        perPage,
      });
      const rawReturns = Array.isArray(returnPage?.data) ? returnPage.data : [];
      const items = rawReturns.flatMap((entry) => {
        const createdAt = iso(entry?.g_zcs_requestTime || entry?.requestTime);
        if (!inWindow(createdAt)) return [];
        const returnId = clean(entry?.aftersalesOrderNo || entry?.id);
        const returnNumber = clean(entry?.returnOrderNo || entry?.aftersalesOrderNo);
        const guideTime = iso(entry?.afterSalesStatusGuide?.etaTime);
        const status = clean(entry?.orderSubStatusName);
        const express = Array.isArray(entry?.returnExpressInfoList)
          ? entry.returnExpressInfoList[0] : undefined;
        return [{
          returnId,
          returnNumber,
          orderNumber: clean(entry?.orderNo),
          status,
          returnPackageStatus: clean(entry?.returnPackageStatusName),
          reason: (Array.isArray(entry?.afterSalesReasonList)
            ? entry.afterSalesReasonList : []).map((reason) => clean(reason?.reasonName)).filter(Boolean).join('；'),
          createdAt,
          updatedAt: iso(entry?.returnPackageStatusUpdateTime) || guideTime || createdAt,
          completedAt: /成功|完成|取消|关闭/.test(status) ? guideTime : '',
          currency: clean(entry?.priceAmountCurrencyCode),
          refundAmount: amount(entry?.priceAmountTotal),
          carrier: clean(express?.expressCompanyName),
          trackingNumber: clean(express?.expressNo),
          items: (Array.isArray(entry?.afterSalesOrderGoodsInfos)
            ? entry.afterSalesOrderGoodsInfos : []).map((goods) => ({
            itemId: [returnId, clean(goods?.goodsId || goods?.entityId)].join('|'),
            orderLineId: '',
            productId: clean(goods?.entityId || goods?.goodsId),
            productCode: clean(goods?.goodsSn),
            productName: clean(goods?.goodsTitle),
            sku: clean(goods?.skuSn),
            spec: clean(goods?.suffix),
            quantity: Math.max(1, Math.trunc(amount(goods?.quantity) || 1)),
          })),
        }];
      });
      return JSON.stringify({
        ok: true,
        parserVersion: ${JSON.stringify(sheinCommerceParserVersion)},
        items,
        nextCursor: nextCursor(rawReturns, returnPage?.meta),
      });
    } catch (error) {
      return JSON.stringify({
        ok: false,
        reason: error instanceof Error ? error.message : 'commerce-api-failed',
      });
    }
  })()`;
}

export function parseSheinCommercePage<T extends StoreOrderLine | StoreReturnCase>(
  value: unknown,
): StoreCommercePage<T> {
  const parsed = typeof value === "string" ? JSON.parse(value) as Record<string, unknown> : value as Record<string, unknown>;
  if (!parsed || parsed.ok !== true || !Array.isArray(parsed.items)) {
    throw new Error(String(parsed?.reason ?? "The SHEIN commerce list could not be read."));
  }
  return {
    items: parsed.items as T[],
    ...(typeof parsed.nextCursor === "string" ? { nextCursor: parsed.nextCursor } : {}),
  };
}
