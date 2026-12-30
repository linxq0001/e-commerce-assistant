import { z } from "zod";

export const packageDimensionsCmSchema = z.object({
  length: z.number().positive(),
  width: z.number().positive(),
  height: z.number().positive(),
});

export const packageParametersSchema = z.object({
  weightGrams: z.number().int().positive().optional(),
  dimensionsCm: packageDimensionsCmSchema.optional(),
  volumeCubicCm: z.number().positive().optional(),
});

export interface PackageParameters {
  weightGrams?: number;
  dimensionsCm?: {
    length: number;
    width: number;
    height: number;
  };
  volumeCubicCm?: number;
}

const weightAttributeNames = [
  "含包装重量",
  "包装重量",
  "包裹重量",
  "毛重",
  "商品重量",
  "单件重量",
  "净重",
  "重量",
  "packageweight",
  "grossweight",
  "shippingweight",
  "weight",
];

const dimensionsAttributeNames = [
  "包装尺寸",
  "含包装尺寸",
  "外箱尺寸",
  "包装体积",
  "商品体积",
  "体积",
  "packagedimensions",
  "packagevolume",
  "productdimensions",
  "dimensions",
];

const gramsPerUnit: Record<string, number> = {
  kg: 1_000,
  "千克": 1_000,
  "公斤": 1_000,
  g: 1,
  "克": 1,
};

const weightPattern = /^(\d+(?:\.\d+)?)\s*(kg|千克|公斤|g|克)$/i;
const bareAmountPattern = /^(\d+(?:\.\d+)?)$/;
const embeddedWeightPattern = /(\d+(?:\.\d+)?)\s*(kg|千克|公斤|g|克)/i;
const dimensionsPattern =
  /^(\d+(?:\.\d+)?)\s*(?:cm|厘米)?\s*[x×*+]\s*(\d+(?:\.\d+)?)\s*(?:cm|厘米)?\s*[x×*+]\s*(\d+(?:\.\d+)?)\s*(?:cm|厘米)?$/i;

export function extractPackageParameters(
  attributes: Array<{ name: string; value: string }>,
): PackageParameters | undefined {
  const weightGrams = firstParsedValue(attributes, weightAttributeNames, parseWeightGrams);
  const dimensionsCm = firstParsedValue(attributes, dimensionsAttributeNames, parseDimensionsCm);
  if (weightGrams === undefined && dimensionsCm === undefined) return undefined;
  return {
    ...(weightGrams !== undefined ? { weightGrams } : {}),
    ...(dimensionsCm ? { dimensionsCm } : {}),
  };
}

function firstParsedValue<T>(
  attributes: Array<{ name: string; value: string }>,
  names: string[],
  parse: (value: string) => T | undefined,
): T | undefined {
  const normalizedNames = new Map(
    attributes.map((attribute) => [normalizeName(attribute.name), attribute.value]),
  );
  for (const name of names) {
    const value = normalizedNames.get(normalizeName(name));
    if (value === undefined) continue;
    const parsed = parse(value);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

function parseWeightGrams(value: string): number | undefined {
  const text = value.trim();
  const explicit = weightPattern.exec(text);
  if (explicit) return gramsOf(Number(explicit[1]), explicit[2]!);
  if (bareAmountPattern.test(text)) return gramsOfBare(Number(text));
  const embedded = embeddedWeightPattern.exec(text);
  return embedded ? gramsOf(Number(embedded[1]), embedded[2]!) : undefined;
}

function gramsOf(amount: number, unit: string): number | undefined {
  const grams = amount * (gramsPerUnit[unit.toLowerCase()] ?? 0);
  return Number.isFinite(grams) && grams > 0 ? Math.round(grams) : undefined;
}

function gramsOfBare(amount: number): number | undefined {
  return Number.isFinite(amount) && amount > 0
    ? Math.round(amount < 10 ? amount * 1_000 : amount)
    : undefined;
}

function parseDimensionsCm(value: string): PackageParameters["dimensionsCm"] {
  const match = dimensionsPattern.exec(value.trim());
  if (!match) return undefined;
  return packageDimensionsFrom(...(match.slice(1, 4).map(Number) as [number, number, number]));
}

export function packageDimensionsFrom(
  length: number | undefined,
  width: number | undefined,
  height: number | undefined,
): PackageParameters["dimensionsCm"] {
  if (
    ![length, width, height].every(
      (side) => typeof side === "number" && Number.isFinite(side) && side > 0,
    )
  ) {
    return undefined;
  }
  const [longest, middle, shortest] = [length!, width!, height!].sort(
    (left, right) => right - left,
  );
  return { length: longest!, width: middle!, height: shortest! };
}

function normalizeName(name: string): string {
  return name.normalize("NFKC").trim().toLowerCase().replaceAll(/[\s_()（）/\-]+/g, "");
}
