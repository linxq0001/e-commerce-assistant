export interface SourceParameter {
  attributeId?: string | null;
  name: string;
  valueId?: string | null;
  value: string;
}

export interface SourceParameterFieldRule {
  id: string;
  label?: string;
  labelEn?: string;
  control?: "text" | "textarea" | "select" | "multi-select" | "ratio-list" |
    "radio" | "checkbox" | "number";
  required: boolean;
  requirement?: "required" | "recommended" | "optional";
  options?: string[];
  optionLabels?: Record<string, string>;
}

export interface SourceMappedField {
  value: unknown;
  source: "collected_product";
  evidenceRef: string;
}

type SourceSemantic = keyof typeof sourceNamesBySemantic;

const sourceNamesBySemantic = {
  upperMaterial: ["鞋面材质", "鞋帮材质", "帮面材质", "upper material"],
  outsoleMaterial: ["鞋底材质", "大底材质", "outsole material"],
  liningMaterial: ["内里材质", "内衬材质", "lining material"],
  insoleMaterial: ["鞋垫材质", "insole material"],
  occasion: ["适用场景", "适用场合", "场合", "occasion"],
  style: ["风格", "style"],
  season: ["上市年份季节（上市时间）", "上市年份季节", "适用季节", "季节", "season"],
  details: ["流行元素", "细节", "details"],
  heels: ["鞋跟款式", "跟底", "heels"],
  type: ["产品类别", "类型", "type"],
  lined: ["是否加绒", "加绒", "lined for added warmth"],
  sizeFit: ["尺码是否合适", "尺寸大小", "size fit"],
  toe: ["鞋头形状", "鞋尖", "toe"],
  strapType: ["带子类型", "strap type"],
  closureType: ["穿着方式", "闭合方式", "closure type"],
  series: ["系列", "series"],
} as const;

// SHEIN attribute IDs are the stable target identity. Display labels are not used
// to decide which source semantic a platform field represents.
const semanticBySheinFieldId: Record<string, SourceSemantic> = {
  "112": "upperMaterial",
  "68": "outsoleMaterial",
  "1000003": "liningMaterial",
  "51": "insoleMaterial",
  "128": "occasion",
  "101": "style",
  "77": "season",
  "31": "details",
  "47": "heels",
  "109": "type",
  "1000437": "lined",
  "146": "sizeFit",
  "106": "toe",
  "99": "strapType",
  "25": "closureType",
  "1002319": "series",
};

export function mapSourceParameters(
  product: { sourceProductId: string; attributes?: SourceParameter[] },
  fields: SourceParameterFieldRule[],
): Record<string, SourceMappedField> {
  const attributes = Array.isArray(product.attributes) ? product.attributes : [];
  return Object.fromEntries(fields.flatMap((field) => {
    const semantic = semanticBySheinFieldId[field.id];
    if (!semantic) return [];
    const matches = attributes.map((attribute, index) => ({ attribute, index }))
      .filter(({ attribute }) => sourceNamesBySemantic[semantic]
        .some((name) => normalize(name) === normalize(attribute.attributeId ?? "") ||
          normalize(name) === normalize(attribute.name)));
    const uniqueValues = new Set(matches.map(({ attribute }) => normalize(attribute.value)));
    if (matches.length === 0 || uniqueValues.size !== 1) return [];
    const match = matches[0]!;
    const value = mapValue(field, semantic, match.attribute.value);
    if (value === undefined) return [];
    const evidenceIdentity = match.attribute.attributeId?.trim() || String(match.index);
    return [[field.id, {
      value,
      source: "collected_product" as const,
      evidenceRef: `collected-product:${product.sourceProductId}#attribute:${evidenceIdentity}`,
    }]];
  }));
}

function mapValue(
  field: SourceParameterFieldRule,
  semantic: SourceSemantic,
  sourceValue: string,
): unknown {
  if (field.control === "text" || field.control === "textarea") return sourceValue.trim() || undefined;
  if (field.control === "number") {
    const value = Number(sourceValue.trim());
    return Number.isFinite(value) ? value : undefined;
  }
  const optionId = uniqueOptionId(field, sourceValueTokens(semantic, sourceValue));
  if (!optionId) return undefined;
  if (field.control === "ratio-list") return [{ optionId, ratio: 100 }];
  if (field.control === "multi-select") return [optionId];
  return optionId;
}

function uniqueOptionId(field: SourceParameterFieldRule, sourceTokens: Set<string>): string | undefined {
  const matches = (field.options ?? []).filter((optionId) => {
    const labels = optionLabelTokens(field.optionLabels?.[optionId] ?? "");
    return [...sourceTokens].some((token) => labels.has(token));
  });
  if (matches.length === 1) return matches[0];
  if (matches.length) return undefined;
  // 来源用简称、平台用全称时（1688「超纤」对应 SHEIN「超纤皮革」）按前缀再补一次匹配。
  // 仍然只在唯一命中时采用，避免把“皮革”这类宽泛词猜到某个具体枚举。
  const prefixed = (field.options ?? []).filter((optionId) => {
    const labels = optionLabelTokens(field.optionLabels?.[optionId] ?? "");
    return [...sourceTokens].some((token) => token.length >= 2
      && [...labels].some((label) => label.startsWith(token)));
  });
  return prefixed.length === 1 ? prefixed[0] : undefined;
}

function sourceValueTokens(semantic: SourceSemantic, value: string): Set<string> {
  const tokens = optionLabelTokens(value);
  const normalized = normalize(value);
  if (semantic === "style" && normalized.endsWith("风")) tokens.add(normalized.slice(0, -1));
  for (const [chinese, english] of [
    ["春季", "spring"], ["夏季", "summer"], ["秋季", "fall"], ["冬季", "winter"],
  ] as const) {
    if (normalized.includes(chinese)) {
      tokens.add(normalize(chinese));
      tokens.add(normalize(english));
    }
  }
  return tokens;
}

function optionLabelTokens(value: string): Set<string> {
  return new Set(
    [value, ...value.split(/[\/|、,，;+()（）\[\]]+/)].map(normalize).filter(Boolean),
  );
}

function normalize(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
}
