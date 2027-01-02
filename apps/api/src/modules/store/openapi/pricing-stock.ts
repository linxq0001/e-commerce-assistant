import {
  validPadGroups,
  type FirstListingAction,
  type FirstListingObservation,
  type FirstListingTarget,
} from "@commerce/contracts";
import { StoreRequestError } from "../errors.js";
import { uniformFirstListingQuote, type NegotiationTicket } from "../types.js";
import { extractImagePathname } from "./media.js";
import {
  asRecord,
  clean,
  finiteNumber,
  pickLocalizedText,
  type OpenApiTransport,
} from "./oauth.js";
import {
  collectSpuSkuCodes,
  collectStockBySku,
  mapSheinDocumentStateToObservation,
  mapSheinSearchProductRows,
  parseSheinDocumentStateRows,
} from "./products.js";
import type {
  SheinDiscussRecord,
  SheinModifyShelfResult,
  SheinOpenApiStoreCredentials,
  SheinOpenApiWarehouse,
  SupplyCost,
} from "./types.js";

interface InspectedFirstListingSpu {
  spu: string;
  safeToWrite: boolean;
  recolorVerified: boolean;
  pricesVerified: boolean;
  allSkusMatched: boolean;
  skcNames: string[];
  skcs: Array<{
    skcName: string;
    color: string;
    listed: boolean;
    pendingFirstShelf: boolean;
  }>;
  skuMatches: Array<{
    desired: FirstListingTarget["skus"][number];
    skcName?: string;
    skuCode?: string;
    currentUsdCents?: number;
  }>;
}

function normalizeColorName(value: string | undefined): string {
  return String(value ?? "").replace(/[\s\u00a0]+/g, "").replace(/色$/, "").toLowerCase();
}

function parseCostCents(value: unknown): number | undefined {
  const text = clean(value);
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return undefined;
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

const skcImageTypes = new Map([
  ["MAIN", 1],
  ["DETAIL", 2],
  ["SQUARE", 5],
  ["PIECE", 6],
]);

function skcImages(skc: Record<string, unknown>) {
  const group = asRecord(skc.image_info);
  const raw = skc.skcImageInfoList ?? skc.imageInfoList ?? group.image_info_list ?? skc.siteDetailImageInfoList;
  return (Array.isArray(raw) ? raw : [])
    .map(asRecord)
    .map((image) => ({
      type:
        skcImageTypes.get(clean(image.imageType ?? image.image_type))
        ?? Number(image.imageType ?? image.image_type),
      sort: Number(image.sort ?? image.imageSort ?? image.image_sort),
      group: clean(image.groupCode ?? image.imageGroupCode ?? skc.imageGroupCode ?? group.image_group_code),
      url: clean(image.imageUrl ?? image.image_url ?? image.url),
    }))
    .sort((a, b) => a.sort - b.sort);
}

type RecolorImageChange = {
  skc_name: string;
  image_info: {
    image_group_code: string;
    image_info_list: Array<{ image_url: string; image_type: number; image_sort: number }>;
  };
};

function inspectRecolorImageGroups(
  target: FirstListingTarget,
  info: Record<string, unknown>,
  inspected: InspectedFirstListingSpu,
): { changes: RecolorImageChange[] } | { reason: string } {
  if (!validPadGroups(target.pads, target.galleries)) {
    return { reason: "平台图库与首次上传凭证不符（垫图凭证无效），暂不复色。" };
  }
  if (!target.skus.length || !inspected.allSkusMatched || inspected.recolorVerified || !Array.isArray(info.skcInfoList)) {
    return { reason: "平台图库与首次上传凭证不符，暂不复色。" };
  }
  if (inspected.skcs.length !== target.galleries.length) {
    return {
      reason: `平台图库与首次上传凭证不符（平台 SKC ${inspected.skcs.length} 个，凭证 ${target.galleries.length} 个），暂不复色。`,
    };
  }
  if (new Set(inspected.skcNames).size !== inspected.skcs.length) {
    return { reason: "平台图库与首次上传凭证不符（平台存在重复 SKC），暂不复色。" };
  }
  if (inspected.skcs.some((skc) => !skc.pendingFirstShelf)) {
    return { reason: "平台图库与首次上传凭证不符，暂不复色。" };
  }

  const changes: RecolorImageChange[] = [];
  const removed = new Set<string>();
  for (const [index, skc] of inspected.skcs.entries()) {
    const color = normalizeColorName(skc.color);
    const colorLabel = skc.color || skc.skcName;
    const galleries = target.galleries.filter((g) => normalizeColorName(g.color) === color);
    if (!color || galleries.length !== 1) {
      return { reason: `平台图库与首次上传凭证不符（颜色「${colorLabel}」未匹配唯一凭证），暂不复色。` };
    }
    const raw = asRecord(info.skcInfoList[index]);
    const images = skcImages(raw);
    const main = images.filter((img) => img.type === 1 || img.type === 2);
    const paths = main.map((img) => extractImagePathname(img.url));
    const expectedIds = galleries[0]!.platformImageIds;
    if (paths.length !== expectedIds.length) {
      return {
        reason: `平台图库与首次上传凭证不符（${colorLabel}：平台 ${paths.length} 张，凭证 ${expectedIds.length} 张），暂不复色。`,
      };
    }
    const diffIdx = paths.findIndex((path, i) => path !== expectedIds[i]);
    if (diffIdx >= 0) {
      return {
        reason: `平台图库与首次上传凭证不符（${colorLabel}：第 ${diffIdx + 1} 张图与凭证不一致），暂不复色。`,
      };
    }
    const matching = target.pads.filter((pad) => normalizeColorName(pad.color) === color);
    if (!matching.length) continue;
    const group = images[0]?.group;
    if (
      !group
      || main[0]?.type !== 1
      || images.some(
        (img) => ![1, 2, 5, 6].includes(img.type) || !img.url || img.group !== group || !Number.isInteger(img.sort),
      )
      || new Set(images.map((img) => img.sort)).size !== images.length
    ) {
      return { reason: `平台图库与首次上传凭证不符（${colorLabel}：平台图库分组、类型或排序异常），暂不复色。` };
    }
    for (const pad of matching) {
      if (!pad.resourceId.startsWith("library:") && paths.filter((path) => path === pad.platformImageId).length !== 1) {
        return { reason: `平台图库与首次上传凭证不符（${colorLabel}：垫图匹配数量异常），暂不复色。` };
      }
      removed.add(pad.resourceId);
    }
    const kept = main.filter((img) => !matching.some((pad) => pad.platformImageId === extractImagePathname(img.url)));
    if (!kept.length) {
      return { reason: `平台图库与首次上传凭证不符（${colorLabel}：垫图匹配数量异常），暂不复色。` };
    }
    const ordered = [
      ...kept,
      ...(galleries[0]!.restoreUrls ?? []).map((url) => ({ url, type: 2 })),
      ...images.filter((img) => img.type === 5 || img.type === 6),
    ];
    changes.push({
      skc_name: skc.skcName,
      image_info: {
        image_group_code: group,
        image_info_list: ordered.map((img, i) => ({
          image_url: img.url,
          image_type: i === 0 ? 1 : img.type,
          image_sort: i + 1,
        })),
      },
    });
  }
  if (removed.size !== target.pads.length) {
    return { reason: "平台图库与首次上传凭证不符（垫图匹配数量异常），暂不复色。" };
  }
  return { changes };
}

function recolorImageGroups(
  target: FirstListingTarget,
  info: Record<string, unknown>,
  inspected: InspectedFirstListingSpu,
) {
  const result = inspectRecolorImageGroups(target, info, inspected);
  return "changes" in result ? result.changes : null;
}

function canInitializeStock(target: FirstListingTarget, inspected: InspectedFirstListingSpu | null) {
  return (
    target.stockMode === "initialize"
    && target.verifyStock === true
    && target.spu === inspected?.spu
    && inspected?.pricesVerified
    && inspected.skcs.length > 0
    && inspected.skcs.every((skc) => skc.skcName && skc.pendingFirstShelf && !skc.listed)
  );
}

function inspectFirstListingSpu(
  target: FirstListingTarget,
  rawSpuInfo: unknown,
): InspectedFirstListingSpu | null {
  const info = asRecord(rawSpuInfo);
  const observedSpu = clean(info.spuName ?? info.spu_name);
  const skcList = Array.isArray(info.skcInfoList) ? info.skcInfoList.map(asRecord) : [];
  const observedItemCode =
    clean(info.supplierCode ?? info.supplier_code)
    || skcList.map((skc) => clean(skc.supplierCode ?? skc.supplier_code)).find(Boolean)
    || "";
  if (!observedSpu || (target.spu && observedSpu !== target.spu) || observedItemCode !== target.productCode) {
    return null;
  }

  const onWay = info.onWayDocument ?? info.on_way_document;
  const safeToWrite = onWay !== true;

  const detailSkus: Record<string, unknown>[] = [];
  const detailGalleries: string[][] = [];
  const skcs: InspectedFirstListingSpu["skcs"] = [];

  for (const skc of skcList) {
    const skcName = clean(skc.skcName ?? skc.skc_name);
    const color =
      pickLocalizedText(skc.attributeValueMultiList, ["attributeValueName"], ["zh-cn", "en"])
      || clean(skc.attributeValueId)
      || skcName;
    const shelfList = Array.isArray(skc.shelfStatusInfoList) ? skc.shelfStatusInfoList.map(asRecord) : [];
    const usShelf = shelfList.filter((entry) => {
      const site = clean(entry.siteAbbr ?? entry.site_abbr).toLowerCase();
      return !site || site === "shein-us";
    });
    const listed = usShelf.some((entry) => Number(entry.shelfStatus ?? entry.shelf_status) === 1);
    const us = usShelf.length === 1 ? usShelf[0] : undefined;
    const firstShelfTime = clean(us?.firstShelfTime ?? us?.first_shelf_time);
    const pendingFirstShelf =
      clean(us?.siteAbbr ?? us?.site_abbr).toLowerCase() === "shein-us"
      && clean(us?.shelfStatus ?? us?.shelf_status) === "0"
      && (!firstShelfTime || firstShelfTime === "1970-01-01 08:00:01");
    skcs.push({ skcName, color, listed, pendingFirstShelf });

    const skuList = Array.isArray(skc.skuInfoList) ? skc.skuInfoList.map(asRecord) : [];
    detailSkus.push(...skuList.map((sku) => ({ ...sku, parentSkc: skcName })));

    const gallery = skcImages(skc)
      .filter((img) => img.type === 1 || img.type === 2)
      .map((img) => extractImagePathname(img.url))
      .filter(Boolean);
    detailGalleries.push(gallery);
  }

  const noPads = target.pads.length === 0 && target.galleries.length === 0;
  const expectedGalleries = target.galleries.map((gallery) =>
    gallery.platformImageIds
      .filter(
        (id) =>
          !target.pads.some(
            (pad) => normalizeColorName(pad.color) === normalizeColorName(gallery.color) && pad.platformImageId === id,
          ),
      )
      .concat((gallery.restoreUrls ?? []).map((url) => extractImagePathname(url))),
  );
  const recolorVerified =
    safeToWrite
    && (noPads
      ? skcs.length > 0 && detailGalleries.every((gallery) => gallery.length > 0)
      : validPadGroups(target.pads, target.galleries)
        && expectedGalleries.length > 0
        && expectedGalleries.every(
          (gallery, index) =>
            gallery.length > 0
            && detailGalleries.filter(
              (ids, i) =>
                normalizeColorName(skcs[i]!.color) === normalizeColorName(target.galleries[index]!.color)
                && JSON.stringify(ids) === JSON.stringify(gallery),
            ).length === 1,
        )
        && !detailGalleries.some((gallery) => target.pads.some((pad) => gallery.includes(pad.platformImageId))));

  const skuMatches: InspectedFirstListingSpu["skuMatches"] = target.skus.map((desired) => {
    const matched = detailSkus.filter((sku) => clean(sku.supplierSku ?? sku.supplier_sku) === desired.storeSku);
    if (matched.length !== 1) {
      return { desired };
    }
    const sku = matched[0]!;
    const skuCode = clean(sku.skuCode ?? sku.sku_code) || undefined;
    const costList = Array.isArray(sku.costInfoList) ? sku.costInfoList.map(asRecord) : [];
    const usdCost = costList.find((c) => clean(c.currency).toUpperCase() === "USD");
    const currentUsdCents = usdCost ? parseCostCents(usdCost.costPrice ?? usdCost.cost_price) : undefined;
    return {
      desired,
      skcName: clean(sku.parentSkc),
      ...(skuCode ? { skuCode } : {}),
      ...(currentUsdCents !== undefined ? { currentUsdCents } : {}),
    };
  });

  const matchedCodes = skuMatches.map((m) => m.skuCode).filter((code): code is string => Boolean(code));
  const allSkusMatched =
    detailSkus.length === target.skus.length
    && matchedCodes.length === target.skus.length
    && new Set(matchedCodes).size === target.skus.length;

  const pricesVerified =
    recolorVerified
    && allSkusMatched
    && skuMatches.every((match) => match.currentUsdCents === match.desired.priceCents);

  return {
    spu: observedSpu,
    safeToWrite,
    recolorVerified,
    pricesVerified,
    allSkusMatched,
    skcNames: skcs.map((skc) => skc.skcName).filter(Boolean),
    skcs,
    skuMatches,
  };
}

function observeDiscussQuote(target: FirstListingTarget, spu: string, records: SheinDiscussRecord[]) {
  const tickets = mapSheinDiscussToNegotiationTickets(records, spu);
  const quoteTickets = tickets
    .filter((ticket): ticket is NegotiationTicket & { status: "actionable" | "accepted" | "rejected" } =>
      Boolean(ticket.status),
    )
    .map((ticket) => ({ id: ticket.id, status: ticket.status }));

  let quoteStatus: FirstListingObservation["quoteStatus"];
  if (quoteTickets.length > 0) {
    if (quoteTickets.every((ticket) => ticket.status === "accepted")) {
      quoteStatus = "accepted";
    } else if (quoteTickets.every((ticket) => ticket.status === "rejected")) {
      quoteStatus = "rejected";
    } else if (quoteTickets.some((ticket) => ticket.status === "actionable")) {
      quoteStatus = "actionable";
    }
  }

  const quoteCents = tickets.length > 0 ? uniformFirstListingQuote({ ...target, spu }, tickets) : undefined;
  const quoteBlockedReason =
    tickets.length && (!quoteStatus || quoteTickets.length !== tickets.length || quoteCents === undefined)
      ? "议价单状态、SKU 或整款核价缺失或不一致。"
      : undefined;

  return {
    ...(quoteCents !== undefined ? { quoteCents } : {}),
    ...(quoteStatus ? { quoteStatus } : {}),
    ...(quoteBlockedReason ? { quoteBlockedReason } : {}),
    ...(quoteTickets.length ? { quoteTickets } : {}),
  };
}

export function parseSheinDiscussRows(rawData: unknown): SheinDiscussRecord[] {
  if (!Array.isArray(rawData)) return [];
  const records: SheinDiscussRecord[] = [];
  for (const raw of rawData) {
    const row = asRecord(raw);
    const discussSn = clean(row.discussSn);
    const spuName = clean(row.spuName);
    if (!discussSn || !spuName) continue;
    const rawSkus = Array.isArray(row.skuCostPrices) ? row.skuCostPrices : [];
    const skuCostPrices = rawSkus.map((entry) => {
      const sku = asRecord(entry);
      const saleAttributeValues = Array.isArray(sku.saleAttributeValues)
        ? sku.saleAttributeValues.map(clean).filter(Boolean)
        : [];
      const suggestCostPrice = finiteNumber(sku.suggestCostPrice);
      const latestCostPrice = finiteNumber(sku.latestCostPrice);
      const suggestCostCurrency = clean(sku.suggestCostCurrency) || undefined;
      return {
        skuCode: clean(sku.skuCode),
        saleAttributeValues,
        ...(suggestCostPrice !== undefined ? { suggestCostPrice } : {}),
        ...(suggestCostCurrency ? { suggestCostCurrency } : {}),
        ...(latestCostPrice !== undefined ? { latestCostPrice } : {}),
      };
    });
    const productTitle = clean(row.productTitle) || undefined;
    records.push({
      discussSn,
      discussStatus: Number(row.discussStatus),
      spuName,
      skcName: clean(row.skcName),
      supplierCode: clean(row.supplierCode),
      ...(productTitle ? { productTitle } : {}),
      saleAttributeValue: clean(row.saleAttributeValue),
      skuCostPrices,
    });
  }
  return records;
}

export function mapSheinDiscussToNegotiationTickets(
  records: SheinDiscussRecord[],
  spu: string,
): NegotiationTicket[] {
  return records
    .filter((record) => record.spuName === spu)
    .map((record) => {
      const status: NegotiationTicket["status"] =
        record.discussStatus === 1
          ? "actionable"
          : record.discussStatus === 3 || record.discussStatus === 5
            ? "accepted"
            : record.discussStatus === 4 || record.discussStatus === 6
              ? "rejected"
              : undefined;
      const items = record.skuCostPrices.map((sku) => {
        const sizeText =
          sku.saleAttributeValues.find((value) => /CN\s*\d{2}/i.test(value))
          ?? sku.saleAttributeValues.find((value) => /\b\d{2}\b/.test(value))
          ?? "";
        const sizeMatch = /(?:CN\s*)?(\d{2})\b/i.exec(sizeText);
        const size = sizeMatch ? Number(sizeMatch[1]) : null;
        const priceValue =
          sku.suggestCostCurrency && sku.suggestCostCurrency !== "USD" ? undefined : sku.suggestCostPrice;
        const amountCents =
          priceValue !== undefined && Number.isFinite(priceValue) ? Math.round(priceValue * 100) : null;
        return {
          skuId: sku.skuCode,
          size,
          amountCents,
        };
      });
      return {
        spu: record.spuName,
        id: record.discussSn,
        skc: record.skcName,
        color: record.saleAttributeValue,
        ...(status ? { status } : {}),
        items,
      };
    });
}

export function buildFirstListingObservationFromOpenApi(input: {
  target: FirstListingTarget;
  spuInfo: unknown;
  warehouses: SheinOpenApiWarehouse[];
  stockBySku: Map<string, Array<{ warehouseCode: string; inventory: number }>>;
  discussRecords: SheinDiscussRecord[];
}): FirstListingObservation | null {
  const inspected = inspectFirstListingSpu(input.target, input.spuInfo);
  if (!inspected) return null;

  const matchingWarehouses = input.warehouses.filter((wh) => wh.warehouseName === input.target.warehouse);
  const warehouseCode = matchingWarehouses.length === 1 ? matchingWarehouses[0]!.warehouseCode : undefined;

  let inventoryVerified = false;
  if (inspected.pricesVerified && inspected.allSkusMatched && warehouseCode) {
    inventoryVerified = inspected.skuMatches.every((match) => {
      if (!match.skuCode) return false;
      const entries = (input.stockBySku.get(match.skuCode) ?? []).filter(
        (entry) => entry.warehouseCode === warehouseCode,
      );
      return entries.length === 1 && entries[0]!.inventory === match.desired.inventory;
    });
  }

  const sellableColors = new Set(
    input.target.skus
      .filter((sku) => sku.inventory > 0)
      .map((sku) => normalizeColorName(sku.color))
      .filter(Boolean),
  );
  const listed =
    inspected.skcs.length > 0
    && (sellableColors.size > 0
      ? [...sellableColors].every((color) => {
          const matches = inspected.skcs.filter((skc) => normalizeColorName(skc.color) === color);
          return matches.length === 1 && matches[0]!.listed;
        })
      : inspected.skcs.every((skc) => skc.listed));
  const pendingListing = !listed;
  const recolorCheck =
    inspected.recolorVerified
    || !inspected.safeToWrite
    || !inspected.skcs.length
    || inspected.skcs.some((skc) => !skc.pendingFirstShelf)
    || !inspected.allSkusMatched
      ? undefined
      : inspectRecolorImageGroups(input.target, asRecord(input.spuInfo), inspected);
  const recolorBlockedReason = inspected.recolorVerified
    ? undefined
    : !inspected.safeToWrite
      ? "商品有审核中的变更，等待审核完成。"
      : !inspected.skcs.length || inspected.skcs.some((skc) => !skc.pendingFirstShelf)
        ? "尚未确认全部颜色在美国站待首次上架。"
        : !inspected.allSkusMatched
          ? "平台 SKU 与首次提交记录不一致，暂不复色。"
          : recolorCheck && "reason" in recolorCheck
            ? recolorCheck.reason
            : undefined;

  const skcNames = [...new Set(inspected.skcs.map((skc) => skc.skcName).filter(Boolean))];
  return {
    spu: inspected.spu,
    ...(skcNames.length > 0 ? { skcNames } : {}),
    ...(input.target.requiresQuote === false
      ? {}
      : observeDiscussQuote(input.target, inspected.spu, input.discussRecords)),
    ...(!inspected.allSkusMatched
      ? { conflict: "平台 SKU 与原提交不一致。" }
      : !input.target.verifyRecolor && recolorBlockedReason?.startsWith("平台图库")
        ? { conflict: recolorBlockedReason }
        : {}),
    pendingListing,
    canRecolor: false,
    ...(recolorBlockedReason ? { recolorBlockedReason } : {}),
    recolorVerified: inspected.recolorVerified,
    pricesVerified: inspected.pricesVerified,
    inventoryVerified,
    automaticShelf: true,
    canList: pendingListing && inventoryVerified,
    listed,
  };
}

export function createOpenApiPricingStockOps(
  transport: OpenApiTransport,
  listWarehouses: (credentials: SheinOpenApiStoreCredentials) => Promise<SheinOpenApiWarehouse[]>,
) {
  type Scan = { id: string; tickets?: SheinDiscussRecord[] };
  const scans = new Map<string, Scan>();

  function scanFor(credentials: SheinOpenApiStoreCredentials, id: string) {
    const previous = scans.get(credentials.openKeyId);
    if (previous?.id === id) return previous;
    const scan: Scan = { id };
    scans.set(credentials.openKeyId, scan);
    return scan;
  }

  async function findSpuByProductCode(
    credentials: SheinOpenApiStoreCredentials,
    productCode: string,
  ): Promise<string> {
    const expected = clean(productCode);
    if (!expected) return "";
    const matches = new Set<string>();
    const pageSize = 10;
    for (let pageNum = 1; pageNum <= 10; pageNum += 1) {
      const info = await transport.postBusinessApi<{ data?: unknown[] }>(
        credentials,
        "/open-api/goods/searchProduct",
        { pageNum, pageSize },
      );
      const rows = Array.isArray(info?.data) ? info.data : [];
      for (const item of mapSheinSearchProductRows(rows)) {
        if (item.itemCode === expected) matches.add(item.spu);
      }
      if (rows.length < pageSize) break;
    }
    return matches.size === 1 ? [...matches][0]! : "";
  }

  async function readFirstListingStock(credentials: SheinOpenApiStoreCredentials, skuCodes: string[]) {
    const stockBySku = new Map<string, Array<{ warehouseCode: string; inventory: number }>>();
    let empty = skuCodes.length > 0;
    for (let offset = 0; offset < skuCodes.length; offset += 50) {
      const info = await transport.postBusinessApi<unknown>(credentials, "/open-api/stock/stock-query", {
        invType: "VI",
        skuCodeList: skuCodes.slice(offset, offset + 50),
      });
      if (!Array.isArray(info) || info.length !== 0) empty = false;
      collectStockBySku(info, stockBySku);
    }
    return { stockBySku, empty };
  }

  async function recolorPermission(credentials: SheinOpenApiStoreCredentials, spu: string) {
    const permission = await transport
      .postBusinessApi<{ editable?: boolean; reason?: string }>(
        credentials,
        "/open-api/goods/product/check-edit-permission",
        { spuName: spu },
        { language: "CN" },
      )
      .catch(() => null);
    if (permission?.editable === true) return undefined;
    return clean(permission?.reason) || "尚未确认 SHEIN 允许编辑该商品，暂不复色。";
  }

  async function partialEdit(
    credentials: SheinOpenApiStoreCredentials,
    spu: string,
    groups: Array<{ skc_name: string }>,
  ): Promise<"submitted" | "not_applied" | "unknown"> {
    const docs = await transport.postBusinessApi<{ data?: unknown[] }>(
      credentials,
      "/open-api/goods/query-document-state",
      { spuList: [{ spuName: spu }] },
      { language: "zh-cn" },
    );
    const rows = parseSheinDocumentStateRows(docs?.data).filter((row) => row.spuName === spu);
    const states = rows[0]?.skcList ?? [];
    if (
      rows.length !== 1
      || states.some((row) => row.documentState !== 2)
      || !groups.every((group) => states.some((row) => row.skcName === group.skc_name))
    ) {
      return "not_applied";
    }
    try {
      const result = await transport.postBusinessApi<Record<string, unknown>>(
        credentials,
        "/open-api/goods/product/partialEdit",
        { spu_name: spu, skc_list: groups },
        { language: "zh-cn" },
      );
      return clean(result?.spu_name ?? result?.spuName) === spu ? "submitted" : "unknown";
    } catch {
      return "unknown";
    }
  }

  async function readTickets(credentials: SheinOpenApiStoreCredentials, scanId?: string) {
    const scan = scanId ? scanFor(credentials, scanId) : undefined;
    if (scan?.tickets) return scan.tickets;
    const seen = new Map<string, SheinDiscussRecord>();
    let total = 0;
    const overlaps: number[] = [];
    async function readPage(pageNum: number, pageSize: number) {
      const info = await transport.postBusinessApi<{ data?: unknown[]; count?: number }>(
        credentials,
        "/open-api/goods/discuss/query-discuss-list",
        { pageNum, pageSize },
        { language: "CN" },
      );
      if (!Array.isArray(info?.data)) throw new Error("议价单分页数据不可用");
      const page = parseSheinDiscussRows(info.data);
      if (page.length !== info.data.length) throw new Error("议价单缺少身份信息");
      const before = seen.size;
      for (const row of page) {
        const previous = seen.get(row.discussSn);
        if (previous && JSON.stringify(previous) !== JSON.stringify(row)) throw new Error("分页期间议价单已变化");
        seen.set(row.discussSn, row);
      }
      if (pageSize === 200 && page.length && seen.size === before) throw new Error("议价单分页重复");
      if (pageSize === 200 && seen.size < before + page.length) overlaps.push(pageNum);
      return { count: finiteNumber(info.count), length: page.length };
    }
    for (let pageNum = 1; ; pageNum++) {
      const page = await readPage(pageNum, 200);
      total = page.count ?? 0;
      if (page.count === undefined ? page.length < 200 : pageNum * 200 >= total) break;
      if (!page.length) throw new Error("议价单分页提前结束");
    }
    for (const pageNum of overlaps) {
      if (seen.size >= total) break;
      const pageSize = 200 - Math.ceil(100 / pageNum);
      await readPage(pageNum, pageSize);
    }
    if (seen.size < total) throw new Error("议价单分页不完整");
    const records = [...seen.values()];
    if (scan) scan.tickets = records;
    return records;
  }

  async function updateCost(
    credentials: SheinOpenApiStoreCredentials,
    input: { spuName: string; skuInfoList: SupplyCost[] },
  ) {
    const groups = new Map<string, SupplyCost[]>();
    for (const sku of input.skuInfoList) {
      if (!sku.skcName || !sku.skuCode) {
        throw new StoreRequestError("invalid_request", "改价缺少平台 SKC 或 SKU 编码。", 409);
      }
      const group = groups.get(sku.skcName) ?? [];
      group.push(sku);
      groups.set(sku.skcName, group);
    }
    for (const [skcName, skus] of groups) {
      for (let offset = 0; offset < skus.length; offset += 20) {
        await transport.postBusinessApi<unknown>(
          credentials,
          "/open-api/goods/update-cost",
          {
            spu_name: input.spuName,
            skc_info_list: [
              {
                skc_name: skcName,
                sku_info_list: skus.slice(offset, offset + 20).map((sku) => ({
                  sku_code: sku.skuCode,
                  cost: sku.cost,
                  currency: sku.currency,
                })),
              },
            ],
          },
          { language: "zh-cn" },
        );
      }
    }
  }

  async function changeInventoryV2(
    credentials: SheinOpenApiStoreCredentials,
    input: {
      idempotencyKey: string;
      skuCode: string;
      warehouseCode: string;
      changeType: "OVERWRITE" | "ADD" | "SUB";
      changeQuantity: number;
      invType?: "VI" | "JI";
      changeReason?: string;
    },
  ) {
    const info = await transport.postBusinessApi<{ failedList?: Array<{ reason?: string }> }>(
      credentials,
      "/open-api/stock/change-inventory/v2",
      {
        updateSkuInventoryQuantityRequests: [
          {
            ...input,
            idempotencyKey: input.idempotencyKey.slice(0, 32),
            invType: input.invType ?? "VI",
          },
        ],
      },
    );
    if (info?.failedList?.length) {
      throw new StoreRequestError(
        "first_listing_stock_rejected",
        info.failedList[0]?.reason || "平台拒绝库存更新。",
        409,
      );
    }
  }

  async function updateSpuTitle(
    credentials: SheinOpenApiStoreCredentials,
    input: { spuName: string; title: string; language?: string },
  ): Promise<{ status: "submitted" | "rejected"; reason?: string }> {
    const spuName = clean(input.spuName);
    const title = clean(input.title);
    if (!spuName || !title) {
      throw new StoreRequestError("invalid_request", "修改标题缺少平台 SPU 或目标标题。", 400);
    }
    const permission = await transport
      .postBusinessApi<{ editable?: boolean; reason?: string }>(
        credentials,
        "/open-api/goods/product/check-edit-permission",
        { spuName },
        { language: "CN" },
      )
      .catch(() => null);
    if (permission?.editable !== true) {
      return {
        status: "rejected",
        reason: clean(permission?.reason) || "SHEIN 当前不允许编辑该商品标题。",
      };
    }
    try {
      await transport.postBusinessApi<Record<string, unknown>>(
        credentials,
        "/open-api/goods/product/partialEdit",
        {
          spu_name: spuName,
          multi_language_name_list: [{ language: input.language ?? "en", name: title }],
        },
        { language: "zh-cn" },
      );
      return { status: "submitted" };
    } catch (error) {
      if (error instanceof StoreRequestError && error.code === "shein_openapi_rejected") {
        return { status: "rejected", reason: error.message };
      }
      throw error;
    }
  }

  return {
    partialEdit,
    updateSpuTitle,
    queryDiscussList: async (
      credentials: SheinOpenApiStoreCredentials,
      input: {
        discussStatus?: 1 | 2 | 3 | 4 | 5 | 6;
        pageNum?: number;
        pageSize?: number;
        startTime?: string;
        endTime?: string;
      } = {},
    ) => {
      const body: Record<string, unknown> = {
        pageNum: input.pageNum ?? 1,
        pageSize: Math.min(200, Math.max(1, input.pageSize ?? 200)),
        ...(input.discussStatus !== undefined ? { discussStatus: input.discussStatus } : {}),
        ...(input.startTime ? { startTime: input.startTime } : {}),
        ...(input.endTime ? { endTime: input.endTime } : {}),
      };
      const info = await transport.postBusinessApi<{ count?: number; data?: unknown[] }>(
        credentials,
        "/open-api/goods/discuss/query-discuss-list",
        body,
        { language: "CN" },
      );
      const items = parseSheinDiscussRows(info?.data);
      const count = finiteNumber(info?.count) ?? items.length;
      return { count, items };
    },
    processDiscuss: async (
      credentials: SheinOpenApiStoreCredentials,
      confirmInfos: Array<{ discussSn: string; discussAuditType: "1" | "2" }>,
    ) => {
      if (!confirmInfos.length) return { successCount: 0, failCount: 0 };
      const info = await transport.postBusinessApi<{ successCount?: number; failCount?: number }>(
        credentials,
        "/open-api/goods/discuss/process-discuss",
        { confirmInfos },
        { language: "CN" },
      );
      return {
        successCount: finiteNumber(info?.successCount) ?? 0,
        failCount: finiteNumber(info?.failCount) ?? 0,
      };
    },
    updateCost,
    changeInventoryV2,
    modifySkcShelf: async (
      credentials: SheinOpenApiStoreCredentials,
      items: Array<{ skcName: string; shelfState: 1 | 2; siteList?: string[] }>,
    ): Promise<SheinModifyShelfResult> => {
      let successCount = 0;
      let failureCount = 0;
      let totalCount = 0;
      const failureResults: Array<{ code?: string; identity?: string; msg?: string }> = [];
      for (let offset = 0; offset < items.length; offset += 100) {
        const chunk = items.slice(offset, offset + 100);
        const info = await transport.postBusinessApi<Record<string, unknown>>(
          credentials,
          "/open-api/goods/modify-skc-shelf",
          {
            skc_site_info_list: chunk.map((item) => ({
              skc_name: item.skcName,
              shelf_state: item.shelfState,
              site_list: item.siteList?.length ? item.siteList : ["shein-us"],
            })),
          },
          { language: "zh-cn" },
        );
        successCount += finiteNumber(info?.success_count) ?? 0;
        failureCount += finiteNumber(info?.failure_count) ?? 0;
        totalCount += finiteNumber(info?.total_count) ?? chunk.length;
        if (Array.isArray(info?.failure_results)) {
          for (const raw of info.failure_results) {
            const row = asRecord(raw);
            failureResults.push({
              ...(clean(row.code) ? { code: clean(row.code) } : {}),
              ...(clean(row.identity) ? { identity: clean(row.identity) } : {}),
              ...(clean(row.msg) ? { msg: clean(row.msg) } : {}),
            });
          }
        }
      }
      return { successCount, failureCount, totalCount, failureResults };
    },
    observeFirstListing: async (
      credentials: SheinOpenApiStoreCredentials,
      target: FirstListingTarget,
    ): Promise<FirstListingObservation | null> => {
      const spu = clean(target.spu) || (await findSpuByProductCode(credentials, target.productCode));
      if (!spu) return null;
      const resolvedTarget: FirstListingTarget = { ...target, spu };
      const tickets = target.requiresQuote ? await readTickets(credentials, target.scanId) : undefined;
      const records = tickets?.filter((record) => record.spuName === spu);
      if (records?.length || (target.requiresQuote && target.spu)) {
        if (records?.some((record) => !record.skcName || record.supplierCode !== target.productCode)) return null;
        const skcNames = [...new Set((records ?? []).map((record) => record.skcName).filter(Boolean))];
        return {
          spu,
          ...(skcNames.length > 0 ? { skcNames } : {}),
          ...observeDiscussQuote(resolvedTarget, spu, records ?? []),
          pendingListing: false,
          canRecolor: false,
          recolorVerified: false,
          pricesVerified: false,
          inventoryVerified: false,
          automaticShelf: true,
          canList: false,
          listed: false,
        };
      }
      const verifyStock = target.requiresQuote === undefined || target.verifyStock;
      const [spuInfo, warehouses, discussResult] = await Promise.all([
        transport
          .postBusinessApi<Record<string, unknown>>(
            credentials,
            "/open-api/goods/spu-info",
            { spuName: spu, languageList: ["zh-cn", "en"] },
            { language: "zh-cn" },
          )
          .catch((error) => {
            if (error instanceof StoreRequestError && error.details.sheinCode === "0003") return null;
            throw error;
          }),
        verifyStock ? listWarehouses(credentials) : [],
        tickets ?? (!target.quoteTicketId || target.requiresQuote === false ? [] : readTickets(credentials)),
      ]);
      if (!spuInfo) return null;
      const skuCodes = verifyStock ? collectSpuSkuCodes(spuInfo) : [];
      const { stockBySku, empty } = await readFirstListingStock(credentials, skuCodes);
      const view = buildFirstListingObservationFromOpenApi({
        target: resolvedTarget,
        spuInfo,
        warehouses,
        stockBySku,
        discussRecords: discussResult,
      });
      if (view && target.verifyStock && !view.conflict) {
        const matched = warehouses.filter((wh) => wh.warehouseName === target.warehouse);
        if (matched.length !== 1) return { ...view, conflict: "无法唯一确认零界限-美东JFK 仓库。" };
        if (empty && (target.stockMode === "confirm" || canInitializeStock(target, inspectFirstListingSpu(target, spuInfo)))) {
          return view;
        }
        if (empty) {
          return { ...view, conflict: `${target.warehouse} 整款未返回库存记录（${skuCodes.length} 个 SKU），无法确认实际库存。` };
        }
        const counts = skuCodes.map(
          (code) => (stockBySku.get(code) ?? []).filter((entry) => entry.warehouseCode === matched[0]!.warehouseCode).length,
        );
        const missing = counts.filter((count) => count === 0).length;
        const duplicate = counts.filter((count) => count > 1).length;
        if (missing || duplicate) {
          return {
            ...view,
            conflict: `${target.warehouse} SKU 库存记录缺失 ${missing} 个，重复 ${duplicate} 个，请核实后重新复核。`,
          };
        }
      }
      if (view && target.verifyRecolor) {
        const docs = await transport.postBusinessApi<{ data?: unknown[] }>(
          credentials,
          "/open-api/goods/query-document-state",
          { spuList: [{ spuName: spu }] },
          { language: "zh-cn" },
        );
        const matches = parseSheinDocumentStateRows(docs?.data).filter((doc) => doc.spuName === spu);
        const doc = matches.length === 1 ? matches[0] : undefined;
        const status = doc && mapSheinDocumentStateToObservation(doc);
        if (status?.state === "rejected") return { ...view, conflict: status.reason || "复色审核驳回。" };
        if (!doc || status?.state !== "published") return { ...view, recolorVerified: false };
        const skcs = Array.isArray(spuInfo.skcInfoList) ? spuInfo.skcInfoList.map(asRecord) : [];
        if (
          skcs.length !== doc.skcList.length
          || skcs.some((skc) => !doc.skcList.some((item) => item.skcName === skc.skcName))
        ) {
          return { ...view, conflict: "复色审核的 SKC 与实际商品不一致。" };
        }
        return view;
      }
      if (!view || target.requiresQuote || view.recolorVerified || view.recolorBlockedReason) return view;
      const reason = await recolorPermission(credentials, spu);
      return reason ? { ...view, recolorBlockedReason: reason } : { ...view, canRecolor: true };
    },
    applyFirstListing: async (
      credentials: SheinOpenApiStoreCredentials,
      target: FirstListingTarget,
      action: FirstListingAction,
      quoteCents?: number,
    ): Promise<"submitted" | "not_applied" | "unknown"> => {
      if (action === "hold_listing") {
        return "not_applied";
      }
      const spu = clean(target.spu);
      if (!spu) return "not_applied";

      if (action === "accept_quote" || action === "reject_quote") {
        if (!target.quoteTicketId || quoteCents === undefined || !Number.isSafeInteger(quoteCents)) {
          return "not_applied";
        }
        const records = (await readTickets(credentials)).filter((row) => row.spuName === spu);
        if (records.some((row) => row.supplierCode !== target.productCode || !row.skcName)) return "not_applied";
        const tickets = mapSheinDiscussToNegotiationTickets(records, spu);
        if (tickets.some((ticket) => ticket.status === (action === "accept_quote" ? "rejected" : "accepted"))) {
          return "not_applied";
        }
        const targetTicket = tickets.find((ticket) => ticket.id === target.quoteTicketId);
        const uniform = uniformFirstListingQuote(target, tickets);
        if (!targetTicket || targetTicket.status !== "actionable" || uniform !== quoteCents) {
          return "not_applied";
        }
        const result = await transport.postBusinessApi<{ successCount?: number; failCount?: number }>(
          credentials,
          "/open-api/goods/discuss/process-discuss",
          {
            confirmInfos: [
              {
                discussSn: target.quoteTicketId,
                discussAuditType: action === "accept_quote" ? "1" : "2",
              },
            ],
          },
          { language: "CN" },
        );
        const successCount = finiteNumber(result?.successCount) ?? 0;
        const failCount = finiteNumber(result?.failCount) ?? 0;
        return successCount >= 1 && failCount === 0 ? "submitted" : "unknown";
      }

      const [spuInfo, warehouses] = await Promise.all([
        transport.postBusinessApi<Record<string, unknown>>(
          credentials,
          "/open-api/goods/spu-info",
          { spuName: spu, languageList: ["zh-cn", "en"] },
          { language: "zh-cn" },
        ),
        action === "stock" || action === "list"
          ? listWarehouses(credentials).catch(() => [] as SheinOpenApiWarehouse[])
          : Promise.resolve([] as SheinOpenApiWarehouse[]),
      ]);
      const inspected = inspectFirstListingSpu(target, spuInfo);
      if (!inspected || !inspected.safeToWrite) return "not_applied";

      if (action === "recolor") {
        const groups = recolorImageGroups(target, spuInfo, inspected);
        if (!groups || (await recolorPermission(credentials, spu))) return "not_applied";
        return partialEdit(credentials, spu, groups);
      }

      if (action === "price") {
        if (!inspected.recolorVerified || !inspected.allSkusMatched) return "not_applied";
        const changes: SupplyCost[] = [];
        for (const match of inspected.skuMatches) {
          if (match.currentUsdCents === undefined || !match.skuCode || !match.skcName) return "not_applied";
          if (match.desired.priceCents > match.currentUsdCents) return "not_applied";
          if (match.desired.priceCents < match.currentUsdCents) {
            changes.push({
              skcName: match.skcName,
              skuCode: match.skuCode,
              cost: Number((match.desired.priceCents / 100).toFixed(2)),
              currency: "USD",
            });
          }
        }
        if (!changes.length) return "not_applied";
        try {
          await updateCost(credentials, { spuName: spu, skuInfoList: changes });
        } catch (error) {
          if (error instanceof StoreRequestError && error.code === "shein_openapi_rejected") {
            throw new StoreRequestError(
              "first_listing_price_rejected",
              `SHEIN 拒绝改价，${error.message}`,
              409,
              error.details,
            );
          }
          throw error;
        }
        return "submitted";
      }

      const skuCodes = collectSpuSkuCodes(spuInfo);
      const { stockBySku, empty } = await readFirstListingStock(credentials, skuCodes);
      if (action === "stock") {
        if (target.stockMode === "confirm" || (empty && !canInitializeStock(target, inspected))) return "not_applied";
        if (!inspected.pricesVerified || !inspected.allSkusMatched || inspected.skcs.some((skc) => skc.listed)) {
          return "not_applied";
        }
        const matchingWarehouses = warehouses.filter((wh) => wh.warehouseName === target.warehouse);
        if (matchingWarehouses.length !== 1) return "not_applied";
        const warehouseCode = matchingWarehouses[0]!.warehouseCode;
        const pendingChanges: Array<{ skuCode: string; desiredInventory: number }> = [];
        for (const match of inspected.skuMatches) {
          if (!match.skuCode) return "not_applied";
          const entries = (stockBySku.get(match.skuCode) ?? []).filter(
            (entry) => entry.warehouseCode === warehouseCode,
          );
          if (!empty && entries.length !== 1) return "not_applied";
          if (empty || entries[0]!.inventory !== match.desired.inventory) {
            pendingChanges.push({
              skuCode: match.skuCode,
              desiredInventory: match.desired.inventory,
            });
          }
        }
        if (!pendingChanges.length) return "not_applied";
        let wroteCount = 0;
        try {
          for (const change of pendingChanges) {
            const keySuffix = `${transport.now().toString(36)}-${wroteCount}`;
            const rawKey = `fl-${change.skuCode}-${change.desiredInventory}-${keySuffix}`;
            await changeInventoryV2(credentials, {
              idempotencyKey: rawKey,
              skuCode: change.skuCode,
              invType: "VI",
              warehouseCode,
              changeType: "OVERWRITE",
              changeQuantity: change.desiredInventory,
            });
            wroteCount += 1;
          }
          return "submitted";
        } catch (error) {
          if (wroteCount > 0) return "unknown";
          if (
            error instanceof StoreRequestError
            && ["shein_openapi_rejected", "shein_openapi_http_error"].includes(error.code)
            && error.message.includes("未通过验签策略")
          ) {
            throw new StoreRequestError(
              "first_listing_stock_rejected",
              `SHEIN 库存请求验签失败，未写入库存。${error.message}`,
              409,
              error.details,
            );
          }
          throw error;
        }
      }

      if (action === "list") {
        const observation = buildFirstListingObservationFromOpenApi({
          target,
          spuInfo,
          warehouses,
          stockBySku,
          discussRecords: [],
        });
        if (!observation || observation.listed || !observation.inventoryVerified) return "not_applied";
        const colors = new Set(
          target.skus.filter((sku) => sku.inventory > 0).map((sku) => normalizeColorName(sku.color)),
        );
        const pending: string[] = [];
        for (const color of colors) {
          const matches = inspected.skcs.filter((skc) => normalizeColorName(skc.color) === color);
          if (!color || matches.length !== 1 || !matches[0]?.skcName) return "not_applied";
          if (!matches[0].listed) pending.push(matches[0].skcName);
        }
        if (!pending.length || new Set(pending).size !== pending.length) return "not_applied";
        let result: Record<string, unknown> | undefined;
        try {
          result = await transport.postBusinessApi<Record<string, unknown>>(
            credentials,
            "/open-api/goods/modify-skc-shelf",
            {
              skc_site_info_list: pending.map((skcName) => ({
                skc_name: skcName,
                shelf_state: 1,
                site_list: ["shein-us"],
              })),
            },
            { language: "zh-cn" },
          );
        } catch (error) {
          if (error instanceof StoreRequestError && isListingQuotaExhaustedMessage(error.message)) {
            throw new StoreRequestError("shein_listing_quota_exhausted", error.message, 409);
          }
          throw error;
        }
        const successCount = finiteNumber(result?.success_count) ?? 0;
        const failureCount = finiteNumber(result?.failure_count) ?? 0;
        if (failureCount === 0 && successCount > 0) return "submitted";
        const failureReason = extractShelfFailureReason(result)
          || (failureCount > 0 ? `SHEIN 上架失败（failure_count=${failureCount}）：${JSON.stringify(result).slice(0, 300)}` : "");
        if (failureReason) {
          if (isListingQuotaExhaustedMessage(failureReason)) {
            const displayReason = failureReason === "上下架操作失败"
              ? "上下架操作失败（通常为店铺上架额度不足，已切换为每 6 小时自动重试）"
              : failureReason;
            throw new StoreRequestError("shein_listing_quota_exhausted", displayReason, 409);
          }
          throw new StoreRequestError("shein_openapi_rejected", failureReason, 409);
        }
        return "unknown";
      }

      return "not_applied";
    },
  };
}

const LISTING_QUOTA_EXHAUSTED_PATTERN = /额度|上限|超限|可上架|在售.*数|已满|数量限制|上下架操作失败|quota|limit/i;

export function isListingQuotaExhaustedMessage(message: string): boolean {
  return LISTING_QUOTA_EXHAUSTED_PATTERN.test(message);
}

export function extractShelfFailureReason(result: Record<string, unknown> | undefined): string {
  if (!result) return "";
  const messages: string[] = [];
  const push = (value: unknown) => {
    const text = clean(value);
    if (text && !messages.includes(text)) messages.push(text);
  };
  for (const key of [
    "failure_results",
    "failureResults",
    "fail_reason_list",
    "failure_list",
    "fail_list",
    "error_list",
    "result_list",
    "skc_site_info_list",
  ]) {
    const raw = result[key];
    if (!Array.isArray(raw)) continue;
    for (const item of raw) {
      if (typeof item === "string") {
        push(item);
        continue;
      }
      const rec = asRecord(item);
      for (const field of ["fail_reason", "failReason", "reason", "error_msg", "errorMsg", "message", "msg"]) {
        push(rec[field]);
      }
    }
  }
  if (messages.length === 0) {
    for (const field of ["fail_reason", "failReason", "error_msg", "errorMsg", "message", "msg"]) {
      push(result[field]);
    }
  }
  return messages.join("；");
}
