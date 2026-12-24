import type { Cn46BackfillPlan, OnlineProductSnapshot, PackageValue } from "./types.js";

export function maintenanceSourceMismatches(
  source: OnlineProductSnapshot,
  plan: Cn46BackfillPlan,
): string[] {
  const mismatches: string[] = [];
  if (source.spu !== plan.spu || source.itemCode !== plan.itemCode) mismatches.push("商品身份");
  if (source.productStatus !== "online") mismatches.push("商品状态");
  if (source.sizes.includes("CN46")) mismatches.push("CN46 已存在");
  const colors = source.colors.filter((color) => color.status === "online");
  if (colors.length !== plan.colors.length) mismatches.push("已上架颜色数量");
  for (const target of plan.colors) {
    const color = colors.find((candidate) => candidate.color === target.color);
    if (!color) {
      mismatches.push(`${target.color}:颜色`);
      continue;
    }
    if (color.skc !== target.skc) mismatches.push(`${target.color}:SKC`);
    const pkg = firstCompleteMaintenancePackage(color);
    if (
      pkg?.weightGrams !== target.package.weightGrams
      || pkg.dimensionsCm?.length !== target.package.dimensionsCm.length
      || pkg.dimensionsCm?.width !== target.package.dimensionsCm.width
      || pkg.dimensionsCm?.height !== target.package.dimensionsCm.height
      || pkg.unit !== target.package.unit
    ) {
      mismatches.push(`${target.color}:包装`);
    }
    const cn32Warehouses = color.cn32?.warehouses;
    const firstWarehouse = cn32Warehouses?.[0];
    const warehouse =
      cn32Warehouses && firstWarehouse
        ? cn32Warehouses.reduce(
          (best, candidate) => (candidate.inventory > best.inventory ? candidate : best),
          firstWarehouse,
        )
        : undefined;
    if (!warehouse || warehouse.name !== target.warehouse.name) mismatches.push(`${target.color}:仓库`);
  }
  return mismatches;
}

export function firstCompleteMaintenancePackage(
  color: OnlineProductSnapshot["colors"][number],
): PackageValue | undefined {
  const packages = color.sizePackages?.length
    ? color.sizePackages.map((candidate) => candidate.package)
    : [color.cn32?.package];
  for (const pkg of packages) {
    const dimensions = pkg?.dimensionsCm;
    if (
      typeof pkg?.weightGrams === "number"
      && pkg.weightGrams > 0
      && typeof dimensions?.length === "number"
      && dimensions.length > 0
      && typeof dimensions?.width === "number"
      && dimensions.width > 0
      && typeof dimensions?.height === "number"
      && dimensions.height > 0
      && pkg.unit === "cm"
    ) {
      return {
        weightGrams: pkg.weightGrams,
        dimensionsCm: {
          length: dimensions.length,
          width: dimensions.width,
          height: dimensions.height,
        },
        unit: "cm",
      };
    }
  }
  return undefined;
}
