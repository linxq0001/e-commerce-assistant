// SHEIN USD 报价和折后供货价先精确到美分，再按任务汇率折算人民币分。
export function discountedShoePrice(quoteUsd: number, rate: number, fx: number) {
  const saleUsd = Math.round(quoteUsd * 100 * rate + 1e-8) / 100;
  const supplyCny = Math.round(saleUsd * fx * 100 + 1e-8) / 100;
  return { saleUsd, supplyCny };
}

export function checkShoeQuote(floor: number, targetCny: number, rate: number, fx: number) {
  if (![floor, targetCny, rate, fx].every(n => Number.isFinite(n) && n > 0)) throw new RangeError("无效的成本或汇率");
  const target = Math.ceil(targetCny * 100 - 1e-8);
  const saleCents = Math.ceil((target - 0.5) / fx - 1e-9);
  const quoteUsd = Math.max(Math.round(floor * 100), Math.ceil((saleCents - 0.5) / rate - 1e-9)) / 100;
  const price = discountedShoePrice(quoteUsd, rate, fx);
  if (Math.round(price.supplyCny * 100) < target) throw new RangeError("折后供货价低于成本加价目标");
  return { quoteUsd, ...price };
}
