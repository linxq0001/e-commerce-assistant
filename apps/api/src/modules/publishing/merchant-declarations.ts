// 商家于 2026-09-14 确认：本部署全部商品均不属于危险品。
// 1002328 / 316914660 为已核实的 SHEIN 字段与“不属于危险品”枚举。
export function merchantDeclarations(platform: string): Record<string, { value: string; source: string; evidenceRef: string }> {
  return platform === "shein-us-marketplace" ? {
    "1002328": {
      value: "316914660",
      source: "manual",
      evidenceRef: "merchant-declaration:non-hazardous",
    },
  } : {};
}
