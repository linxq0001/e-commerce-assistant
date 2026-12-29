import type { CollectedProduct } from "./collection-service-import.js";

/** 采集端没有件重尺或数据不完整时使用的默认值：重量 500 g，长宽高 25×15×10 cm。 */
const defaultDimensionsCm = [25, 15, 10] as const;
const defaultWeightGrams = 500;
/** 女士胸针在采集端缺失件重尺时的默认值：重量 10 g，长宽高 10×10×5 cm。 */
const broochDefaultDimensionsCm = [10, 10, 5] as const;
const broochDefaultWeightGrams = 10;
const broochProductKeyword = /(?:女士胸针|胸针|胸花|领针|防走光胸针|防走光扣|丝巾扣|brooch(?:es)?|lapel[\s-]?pins?|enamel[\s-]?pins?|collar[\s-]?pins?|scarf[\s-]?pins?|badge[\s-]?pins?|breastpins?|corsages?)/i;
const giftBroochMention = /(?:赠送|附赠|送|赠|搭配|配|含|带)(?:胸针|胸花|别针)/g;

function isBroochProduct(product?: CollectedProduct): boolean {
  if (!product) return false;
  if (product.standardCategoryId?.startsWith("women-accessories")) return true;
  const categoryText = [
    product.sourceCategory?.name ?? "",
    ...(product.sourceCategory?.path ?? []),
  ].join(" ");
  if (broochProductKeyword.test(categoryText)) return true;
  const titleWithoutGift = (product.title?.text ?? "").replace(giftBroochMention, "");
  return broochProductKeyword.test(titleWithoutGift);
}

export type ResolvedPackage = {
  weightGrams: number;
  dimensionsCm: { length: number; width: number; height: number };
  volumeCubicCm: number;
  weightSource: PackageValueSource;
  dimensionsSource: PackageValueSource;
};

/** 包装数值的来源：采集、人工改动，或采集缺失时的系统默认值。 */
export type PackageValueSource = "collected_product" | "generated" | "manual";

/**
 * 商品级包装数据：SHEIN 的包装信息是「每个 SKU 填同一组数值」，
 * 所以这里把逐 SKU 的件重尺收敛成一组，某一项采集缺失或不合法时按项回退到默认值。
 */
export function resolvePackage(product: CollectedProduct): ResolvedPackage {
  const weight = collectedWeightGrams(product);
  const dimensions = collectedDimensions(product);
  const [length, width, height] = dimensions.value;
  return {
    weightGrams: weight.value,
    dimensionsCm: { length, width, height },
    volumeCubicCm: collectedVolumeCubicCm(product) ?? length * width * height,
    weightSource: weight.source,
    dimensionsSource: dimensions.source,
  };
}

/**
 * 保存草稿时的包装规范化。
 * 提交值有效时以它为准，但只有真正改过的那一项才标记为 `manual`：
 * 表单把采集值或系统默认值原样回传时，来源必须原样保留，否则草稿页会把
 * 「系统默认」误显示成「人工填写」，运营人员就分不清哪些值是自己确认过的。
 * 提交值不完整时返回草稿已有的那一组，不用空值把权威结构清掉。
 */
export function normalizePackageSnapshot(
  submitted: unknown,
  current: unknown,
): ResolvedPackage | undefined {
  const base = readPackage(current);
  const candidate = submitted && typeof submitted === "object"
    ? submitted as Record<string, unknown>
    : undefined;
  const weight = Number(candidate?.weightGrams);
  const hasWeight = Number.isFinite(weight) && weight > 0;
  const dimensions = candidate?.dimensionsCm && typeof candidate.dimensionsCm === "object"
    ? candidate.dimensionsCm as Record<string, unknown>
    : undefined;
  const sides = [dimensions?.length, dimensions?.width, dimensions?.height].map(Number);
  const hasDimensions = sides.every((side) => Number.isFinite(side) && side > 0);
  // 只提交其中一项也是合法的：没提交的那部分沿用草稿已有的值，不用空值清掉。
  if (!hasWeight && !hasDimensions) return base;
  if (!base) {
    // 旧草稿还没有结构化包装数据：把这次没填的一侧按系统默认补齐并标成 generated，
    // 让保存产出一组完整可见的权威值，而不是把运营人员刚填的重量丢掉。
    const fallback = defaultPackage();
    const dimensionsCm = hasDimensions
      ? { length: sides[0]!, width: sides[1]!, height: sides[2]! }
      : fallback.dimensionsCm;
    return {
      weightGrams: hasWeight ? weight : fallback.weightGrams,
      dimensionsCm,
      volumeCubicCm: dimensionsCm.length * dimensionsCm.width * dimensionsCm.height,
      weightSource: hasWeight ? "manual" : "generated",
      dimensionsSource: hasDimensions ? "manual" : "generated",
    };
  }
  const weightGrams = hasWeight ? weight : base.weightGrams;
  const dimensionsCm = hasDimensions
    ? { length: sides[0]!, width: sides[1]!, height: sides[2]! }
    : base.dimensionsCm;
  const dimensionsChanged = hasDimensions
    && (base.dimensionsCm.length !== dimensionsCm.length
    || base.dimensionsCm.width !== dimensionsCm.width
    || base.dimensionsCm.height !== dimensionsCm.height);
  return {
    weightGrams,
    dimensionsCm,
    volumeCubicCm: dimensionsChanged
      ? dimensionsCm.length * dimensionsCm.width * dimensionsCm.height
      : base.volumeCubicCm,
    weightSource: !hasWeight || base.weightGrams === weightGrams
      ? base.weightSource
      : "manual",
    dimensionsSource: dimensionsChanged ? "manual" : base.dimensionsSource,
  };
}

/** 一份包装快照是否重量与长宽高都齐全：只有齐全的一组才能原样填进 SHEIN。 */
export function isCompletePackage(value: unknown): boolean {
  return readPackage(value) !== undefined;
}

/**
 * 店铺发布快照要用的包装数据：已经有完整一组就原样返回，
 * 缺项时按来源商品的采集值补齐，连采集值都没有才用系统默认件重尺。
 * 草稿页显示走的是同一条优先级，所以补齐后页面与发布看到的是同一组值。
 */
export function resolveSnapshotPackage(
  current: unknown,
  product: CollectedProduct | undefined,
): ResolvedPackage {
  return readPackage(current) ?? (product ? resolvePackage(product) : defaultPackage(product));
}

/** 读取一份已经物化的包装快照；缺项或非法时不返回半成品。 */
function readPackage(value: unknown): ResolvedPackage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const pkg = value as Partial<ResolvedPackage>;
  const weight = Number(pkg.weightGrams);
  const dimensions = pkg.dimensionsCm;
  const sides = [dimensions?.length, dimensions?.width, dimensions?.height].map(Number);
  if (!Number.isFinite(weight) || weight <= 0) return undefined;
  if (!sides.every((side) => Number.isFinite(side) && side > 0)) return undefined;
  const volume = Number(pkg.volumeCubicCm);
  return {
    weightGrams: weight,
    dimensionsCm: { length: sides[0]!, width: sides[1]!, height: sides[2]! },
    volumeCubicCm: Number.isFinite(volume) && volume > 0
      ? volume
      : sides[0]! * sides[1]! * sides[2]!,
    weightSource: packageValueSource(pkg.weightSource),
    dimensionsSource: packageValueSource(pkg.dimensionsSource),
  };
}

function packageValueSource(value: unknown): PackageValueSource {
  return value === "collected_product" || value === "generated" ? value : "manual";
}

/** 采集端完全没有件重尺时的整组默认值；体积按默认长宽高算。 */
export function defaultPackage(product?: CollectedProduct): ResolvedPackage {
  const isBrooch = isBroochProduct(product);
  const [length, width, height] = isBrooch ? broochDefaultDimensionsCm : defaultDimensionsCm;
  return {
    weightGrams: isBrooch ? broochDefaultWeightGrams : defaultWeightGrams,
    dimensionsCm: { length, width, height },
    volumeCubicCm: length * width * height,
    weightSource: "generated",
    dimensionsSource: "generated",
  };
}

interface PlatformField {
  id: string;
  label?: string;
  control?: string;
}

export function packageFieldDefault(
  product: CollectedProduct,
  field: PlatformField,
): { value: string | number; source: "collected_product" | "generated" } | undefined {
  const fieldName = normalize(`${field.id} ${field.label ?? ""}`);
  if (!/(包装|package|packed)/i.test(fieldName)) return undefined;

  if (/(重量|weight)/i.test(fieldName)) {
    const weightGrams = collectedWeightGrams(product);
    const value = /kg|千克|公斤/i.test(fieldName) ? weightGrams.value / 1_000 : weightGrams.value;
    return { value, source: weightGrams.source };
  }

  const dimensions = collectedDimensions(product);
  const index = /(长度|长|length)/i.test(fieldName) ? 0
    : /(宽度|宽|width)/i.test(fieldName) ? 1
      : /(高度|高|height)/i.test(fieldName) ? 2
        : undefined;
  if (index !== undefined) return { value: dimensions.value[index], source: dimensions.source };
  if (field.control === "number" && /(体积|volume)/i.test(fieldName)) {
    const volume = collectedVolumeCubicCm(product);
    return volume === undefined
      ? { value: dimensions.value[0] * dimensions.value[1] * dimensions.value[2], source: dimensions.source }
      : { value: volume, source: "collected_product" };
  }
  if (field.control !== "number" && /(尺寸|体积|dimensions?|volume)/i.test(fieldName)) {
    return { value: dimensions.value.join("×"), source: dimensions.source };
  }
  return undefined;
}

export function parsePackageDimensions(value: string): [number, number, number] | undefined {
  const number = "(\\d+(?:\\.\\d+)?)";
  const unit = "(?:\\s*(?:cm|厘米))?";
  const match = new RegExp(
    `^\\s*${number}${unit}\\s*[x×*+]\\s*${number}${unit}\\s*[x×*+]\\s*${number}${unit}\\s*$`,
    "i",
  ).exec(value);
  if (!match) return undefined;
  const dimensions = match.slice(1, 4).map(Number) as [number, number, number];
  return dimensions.every((dimension) => Number.isFinite(dimension) && dimension > 0)
    ? dimensions
    : undefined;
}

function collectedDimensions(product: CollectedProduct): {
  value: readonly [number, number, number];
  source: "collected_product" | "generated";
} {
  // 采集侧各 SKU 的件重尺可能不同（例如 36 码 750 g、43 码 890 g）。
  // SHEIN 的包装信息是商品级字段，逐 SKU 有值时取各边最大值，保证不会少报。
  const collected = skuDimensions(product) ?? product.package?.dimensionsCm;
  if (collected && [collected.length, collected.width, collected.height]
    .every((dimension) => Number.isFinite(dimension) && dimension > 0)) {
    return { value: [collected.length, collected.width, collected.height], source: "collected_product" };
  }
  const attribute = product.attributes?.find(({ name }) =>
    /(包装体积|包装尺寸|含包装尺寸|packagevolume|packagedimensions?)/i.test(normalize(name)));
  const parsed = attribute ? parsePackageDimensions(attribute.value) : undefined;
  const fallbackDimensions = isBroochProduct(product) ? broochDefaultDimensionsCm : defaultDimensionsCm;
  return parsed
    ? { value: parsed, source: "collected_product" }
    : { value: fallbackDimensions, source: "generated" };
}

function collectedWeightGrams(product: CollectedProduct): {
  value: number;
  source: "collected_product" | "generated";
} {
  const weightGrams = skuWeightGrams(product) ?? product.package?.weightGrams;
  if (typeof weightGrams === "number" && Number.isFinite(weightGrams) && weightGrams > 0) {
    return { value: weightGrams, source: "collected_product" };
  }
  const attribute = product.attributes?.find(({ name }) =>
    /^(包装重量|含包装重量|毛重|packageweight)$/i.test(normalize(name)));
  const parsed = attribute ? parseWeightGrams(attribute.value) : undefined;
  const fallbackWeight = isBroochProduct(product) ? broochDefaultWeightGrams : defaultWeightGrams;
  return parsed === undefined
    ? { value: fallbackWeight, source: "generated" }
    : { value: parsed, source: "collected_product" };
}

function collectedVolumeCubicCm(product: CollectedProduct): number | undefined {
  const volume = product.package?.volumeCubicCm;
  return typeof volume === "number" && Number.isFinite(volume) && volume > 0 ? volume : undefined;
}

function skuWeightGrams(product: CollectedProduct): number | undefined {
  const weights = (product.variants?.skus ?? []).flatMap((sku) => {
    const weightGrams = sku.package?.weightGrams;
    return typeof weightGrams === "number" && Number.isFinite(weightGrams) && weightGrams > 0
      ? [weightGrams]
      : [];
  });
  return weights.length ? Math.max(...weights) : undefined;
}

function skuDimensions(
  product: CollectedProduct,
): { length: number; width: number; height: number } | undefined {
  const sides = (product.variants?.skus ?? []).flatMap((sku) => {
    const dimensions = sku.package?.dimensionsCm;
    if (!dimensions) return [];
    const side = [dimensions.length, dimensions.width, dimensions.height];
    return side.every((value) => Number.isFinite(value) && value > 0)
      ? [side as [number, number, number]]
      : [];
  });
  if (!sides.length) return undefined;
  const [length, width, height] = [
    Math.max(...sides.map(([longest]) => longest)),
    Math.max(...sides.map(([, middle]) => middle)),
    Math.max(...sides.map(([, , shortest]) => shortest)),
  ]
    .sort((left, right) => right - left);
  return { length: length!, width: width!, height: height! };
}

function parseWeightGrams(value: string): number | undefined {
  const match = /^\s*(\d+(?:\.\d+)?)\s*(kg|千克|公斤|g|克)\s*$/i.exec(value);
  if (!match) return undefined;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return undefined;
  return /^(kg|千克|公斤)$/i.test(match[2]!) ? amount * 1_000 : amount;
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[\s_()（）/\-]/g, "");
}
