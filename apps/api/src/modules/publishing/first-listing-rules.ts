import type { DraftContent } from "./publishing-draft-readiness.js";
import { PublishingRequestError } from "./target-store.js";

export const firstListingWarehouse = "零界限-美东JFK";

export interface FirstListingQuote {
  selectionId: string;
  forwarderId: string;
  planId: string;
  quoteCents: number;
  /** Retention multiplier (0 < rate <= 1, e.g. 0.65 => 35% drop). Optional for legacy rows. */
  discountRate?: number;
  planName?: string;
}

export interface FirstListingSku {
  storeSku: string;
  priceCents: number;
  inventory: number;
  size: number;
  color: string;
}

export function dollarsToCents(value: unknown): number | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value).trim());
  if (!match) return undefined;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : undefined;
}

export function firstListingSkuTargets(content: DraftContent, quoteCents: number, keepVerifiedQuote = false): FirstListingSku[] {
  const axes = content.variantAxes ?? [];
  const enabled = (content.skus ?? []).filter((sku) => sku.enabled === true);
  const items = enabled.map((sku) => {
    const sizes = (sku.selections ?? []).flatMap(({ axisCode, valueId }) => {
      const axis = axes.find((entry) => entry.axisCode === axisCode);
      const value = axis?.values?.find((entry) => entry.valueId === valueId);
      // 仅使用确认后的平台中国码，来源页面中的纯数字可能来自其他尺码体系。
      if (!value?.platformValueId || value.platformValueSource === "custom") return [];
      const label = value.platformValueLabel;
      const match = typeof label === "string" ? /^CN\s*(\d{2})$/i.exec(label.trim()) : null;
      return match ? [Number(match[1])] : [];
    });
    const colors = (sku.selections ?? []).flatMap(({ axisCode, valueId }) => {
      const axis = axes.find((entry) => entry.axisCode === axisCode);
      const value = axis?.values?.find((entry) => entry.valueId === valueId);
      const label = value?.platformValueLabel ?? value?.sourceLabel;
      return value && (String(axis?.platformAttributeId) === "27" || /^(?:color|colour|颜色|颜色分类)$/i.test(String(axisCode)))
        && typeof label === "string" && label.trim() ? [label.trim()] : [];
    });
    const storeSku = typeof sku.storeSku === "string" ? sku.storeSku.trim() : "";
    if (sizes.length !== 1 || !storeSku) throw invalidSizes();
    if (colors.length !== 1) throw invalidColors();
    return { storeSku, size: sizes[0]!, color: colors[0]! };
  });
  const regular = items.filter(({ size }) => size !== 32 && size !== 48);
  if (!regular.length || new Set(items.map(({ storeSku }) => storeSku)).size !== items.length) {
    throw invalidSizes();
  }
  const platformVariants = items.map(({ size, color }) => `${color.replace(/\s+/g, "").replace(/色$/, "").toLowerCase()}:${size}`);
  if (new Set(platformVariants).size !== items.length) throw invalidColors();
  const smallest = Math.min(...regular.map(({ size }) => size));
  const ppPriceCents = Math.round(quoteCents / 2);
  return items.map(({ storeSku, size, color }) => ({
    storeSku, size, color,
    priceCents: !keepVerifiedQuote && size === smallest ? ppPriceCents : quoteCents,
    inventory: size === 32 || size === 48 ? 0 : size === smallest ? 1 : 100,
  }));
}

function invalidSizes(): PublishingRequestError {
  return new PublishingRequestError(
    "first_listing_sizes_invalid", "首次上架要求每个启用规格都有唯一的店铺 SKU 和中国单码，且至少有一个非 32、48 的常规码。", 409,
  );
}

function invalidColors(): PublishingRequestError {
  return new PublishingRequestError(
    "first_listing_colors_invalid", "首次上架要求每个启用 SKU 都能按 SHEIN 颜色和中国单码唯一匹配。", 409,
  );
}

export function firstListingMedia<T extends {
  sourceResourceId?: unknown;
  sourceRole?: unknown;
  assetRef?: unknown;
  colorValueId?: unknown;
}>(media: readonly T[], selected: readonly string[]): { initial: T[]; final: T[] } {
  if (selected.length && selected.every(id => id.startsWith("library:"))) {
    const images = media.filter(m => selected.includes(String(m.sourceResourceId)));
    const final = media.filter(m => !images.includes(m));
    const colors = new Set(images.map(m => m.colorValueId));
    if (images.length !== selected.length || new Set(selected).size !== selected.length
      || new Set(images.map(m => m.assetRef)).size !== 1
      || images.some((m, i) => !m.assetRef || m.sourceResourceId !== selected[i])
      || [...colors].some(c => !c || images.filter(m => m.colorValueId === c).length !== 3
        || !final.some(m => m.colorValueId === c && m.sourceRole !== "swatch" && m.sourceRole !== "square"))) {
      throw new PublishingRequestError("first_listing_media_invalid", "每个颜色需要三张垫图和原商品图。", 409);
    }
    return { initial: [...images, ...final], final };
  }
  const pads = selected.map((id) => media.filter((item) => item.sourceResourceId === id));
  const invalid = () => new PublishingRequestError(
    "first_listing_media_invalid", "请选择 3 张可识别且不同的商品详情图作为垫图，并为涉及的颜色保留正常详情图。", 409,
  );
  if (pads.length !== 3 || new Set(selected).size !== 3 || pads.some((matches) => matches.length !== 1)) {
    throw invalid();
  }
  const images = pads.map(([item]) => item!);
  const final = media.filter((item) => !selected.includes(String(item.sourceResourceId)));
  if (new Set(images.map(({ assetRef }) => assetRef)).size !== 3 || images.some((item) =>
    item.sourceRole !== "detail" || String(item.sourceResourceId).startsWith("ai-gen:")
    || !item.colorValueId || !item.assetRef
    || final.some((other) => other.assetRef === item.assetRef)
    || !final.some((other) => other.colorValueId === item.colorValueId
      && (other.sourceRole === "detail" || other.sourceRole === "sku")))) {
    throw invalid();
  }
  return { initial: [...images, ...final], final };
}
