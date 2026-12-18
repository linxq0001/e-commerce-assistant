import { moneyCny, moneyUsd, percent } from "@/lib/money-format";
import type { ForwarderComparisonEntry, ForwarderDirectory, ProductSelectionEvaluation } from "@/lib/product-selection-types";

const failedCheckLabels = {
  purchase_price: "供货价超过品类上限",
  weight: "重量不在 0.05-0.8 kg",
  competitor_margin: "竞品毛利率低于 20%",
} as const;

export function ProductSelectionEvaluationDetails({
  evaluation,
  children,
}: {
  evaluation: ProductSelectionEvaluation;
  children?: React.ReactNode;
}) {
  const { calculations, recommendation, parameters, input } = evaluation;
  const effectiveForwarderName = evaluation.forwarder.name;
  const ppCodeHalfPriceResult = calculations.ppCodeHalfPriceProfitCny >= 0
    ? `预计盈利 ${moneyCny(calculations.ppCodeHalfPriceProfitCny)}`
    : `预计亏损 ${moneyCny(Math.abs(calculations.ppCodeHalfPriceProfitCny))}`;
  return <>
    <div className={`border-b px-5 py-4 sm:px-6 ${recommendation.recommended ? "border-emerald-200 bg-emerald-50" : "border-rose-200 bg-rose-50"}`}>
      <p className="text-sm font-medium text-stone-600">系统建议</p>
      <h2 className={`mt-1 text-2xl font-semibold ${recommendation.recommended ? "text-emerald-900" : "text-rose-900"}`}>
        {recommendation.recommended ? "建议入选" : "不建议入选"}
      </h2>
      <p className="mt-2 text-sm leading-6 text-stone-700">生效货代：{effectiveForwarderName}。建议仅供参考，你可以按自己的判断确认入选。</p>
    </div>

    <div className="bg-stone-200">
      <div className="grid gap-px bg-amber-200 sm:grid-cols-2">
        <div className="border-l-4 border-amber-500 bg-amber-50 px-5 py-4">
          <p className="text-xs font-medium text-amber-900">SHEIN 重新报价</p>
          <p className="mt-1 font-mono text-3xl font-semibold tracking-tight text-amber-950">{moneyUsd(calculations.suggestedSalePriceUsd)}</p>
          <p className="mt-1 text-xs text-amber-900">按当前运补规则计算，仅作为售价建议。</p>
        </div>
        <div className="border-l-4 border-violet-500 bg-violet-50 px-5 py-4">
          <p className="text-xs font-medium text-violet-900">无运补建议价</p>
          <p className="mt-1 font-mono text-3xl font-semibold tracking-tight text-violet-950">{moneyUsd(calculations.unsubsidizedSuggestedSalePriceUsd)}</p>
          <p className="mt-1 text-xs text-violet-900">按平台运补为 0 反推，目标毛利率保持不变。</p>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-px sm:grid-cols-4">
        <Metric label="产品原价（人民币）" value={moneyCny(calculations.suggestedListPriceCny)} />
        <Metric
          label="PP 码价"
          value={moneyUsd(calculations.ppCodePriceUsd)}
          note={`主产品价 ${moneyUsd(calculations.suggestedSalePriceUsd)} · 普通物流新成本 ${moneyCny(calculations.ppCodeTotalCostCny)} · 50% 价格 ${moneyUsd(calculations.ppCodeHalfPriceUsd)}，${ppCodeHalfPriceResult} · 普通物流 ${parameters.ppCodeInternationalFreightCnyPerKg} 元/kg · 折扣跟随主产品`}
        />
        <Metric label="总成本" value={moneyCny(calculations.totalCostCny)} />
        <Metric label="竞品毛利率" value={percent(calculations.competitorMargin)} />
      </div>
    </div>

    <div className="space-y-5 p-5 sm:p-6">
      <div>
        <h3 className="text-sm font-semibold">判断明细</h3>
        <ul className="mt-3 space-y-2 text-sm">
          <Check label={`供货价不高于 ${moneyCny(calculations.purchaseLimitCny)}`} passed={!recommendation.failedChecks.includes("purchase_price")} />
          <Check label={`重量在 ${parameters.minimumWeightKg}-${parameters.maximumWeightKg} kg`} passed={!recommendation.failedChecks.includes("weight")} />
          <Check label={`竞品毛利率不低于 ${percent(parameters.minimumCompetitorMargin)}`} passed={!recommendation.failedChecks.includes("competitor_margin")} />
        </ul>
        {recommendation.failedChecks.length ? (
          <p className="mt-3 text-sm text-rose-700">
            未通过：{recommendation.failedChecks.map((check) => failedCheckLabels[check]).join("、")}
          </p>
        ) : null}
      </div>

      {evaluation.forwarderComparison?.length ? (
        <div>
          <h3 className="text-sm font-semibold">货代对比</h3>
          <div className="mt-3"><ForwarderComparisonTable entries={evaluation.forwarderComparison} /></div>
        </div>
      ) : null}

      <details className="rounded-lg border border-stone-200 bg-stone-50 p-4">
        <summary className="cursor-pointer text-sm font-semibold">查看全部计算数据</summary>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <CalculationGroup title="竞品分析">
            <Data label="竞品人民币价" value={moneyCny(calculations.competitorPriceCny)} />
            <Data label="竞品运补" value={moneyCny(calculations.competitorShippingSubsidyCny)} />
            <Data label="竞品总收入" value={moneyCny(calculations.competitorRevenueCny)} />
            <Data label="竞品利润" value={moneyCny(calculations.competitorProfitCny)} />
            <Data label="竞品毛利率" value={percent(calculations.competitorMargin)} />
          </CalculationGroup>
          <CalculationGroup title="履约成本">
            <Data label="供货价" value={moneyCny(input.supplierPriceCny)} />
            <Data label="运费" value={moneyCny(input.shippingCostCny)} />
            <Data label="国际物流费" value={moneyCny(calculations.internationalFreightCny)} />
            <Data label="打包费" value={moneyCny(parameters.packingFeeCny)} />
            <Data label="操作费" value={moneyCny(parameters.operationFeeCny)} />
            <Data label="尾程运费" value={moneyCny(parameters.lastMileFeeCny)} />
            <Data label="总成本" value={moneyCny(calculations.totalCostCny)} />
          </CalculationGroup>
          <CalculationGroup title="建议定价">
            <Data label="目标总收入" value={moneyCny(calculations.targetRevenueCny)} />
            <Data label="目标运补" value={moneyCny(calculations.targetShippingSubsidyCny)} />
            <Data label="产品收入" value={moneyCny(calculations.targetProductRevenueCny)} />
            <Data label="SHEIN 重新报价" value={moneyUsd(calculations.suggestedSalePriceUsd)} />
            <Data label="无运补建议价" value={moneyUsd(calculations.unsubsidizedSuggestedSalePriceUsd)} />
            <Data label="建议原价人民币" value={moneyCny(calculations.suggestedListPriceCny)} />
            <Data label="PP 码价" value={moneyUsd(calculations.ppCodePriceUsd)} />
            <Data label="主产品价" value={moneyUsd(calculations.suggestedSalePriceUsd)} />
            <Data label="50% 价格" value={moneyUsd(calculations.ppCodeHalfPriceUsd)} />
            <Data label={ppCodeHalfPriceResult.startsWith("预计盈利") ? "50% 价格预计盈利" : "50% 价格预计亏损"} value={moneyCny(Math.abs(calculations.ppCodeHalfPriceProfitCny))} />
            <Data label="PP 码保本价" value={moneyUsd(calculations.ppCodeBreakEvenPriceUsd)} />
            <Data label="普通物流新成本" value={moneyCny(calculations.ppCodeTotalCostCny)} />
            <Data label="PP 码运补" value={moneyCny(calculations.ppCodeShippingSubsidyCny)} />
          </CalculationGroup>
          <CalculationGroup title="利润目标">
            <Data label="目标毛利润" value={moneyCny(calculations.targetGrossProfitCny)} />
            <Data label="目标毛利率" value={percent(calculations.targetGrossMargin)} />
            <Data label="供货价上限" value={moneyCny(calculations.purchaseLimitCny)} />
            <Data label="重量" value={`${input.weightKg} kg`} />
            <Data label="美元汇率" value={`${parameters.exchangeRateCnyPerUsd}`} />
          </CalculationGroup>
          <CalculationGroup title="计算过程" className="sm:col-span-2" kind="process">
            <ol className="space-y-2 text-sm leading-6 text-stone-700">
              <FormulaStep
                label="国际物流费"
                formula={`${input.weightKg} kg × ${moneyCny(parameters.internationalFreightCnyPerKg)}/kg = ${moneyCny(calculations.internationalFreightCny)}`}
              />
              <FormulaStep
                label="总成本"
                formula={`${moneyCny(input.supplierPriceCny)} + ${moneyCny(input.shippingCostCny)} + ${moneyCny(calculations.internationalFreightCny)} + ${moneyCny(parameters.packingFeeCny)} + ${moneyCny(parameters.operationFeeCny)} + ${moneyCny(parameters.lastMileFeeCny)} = ${moneyCny(calculations.totalCostCny)}`}
              />
              <FormulaStep
                label="竞品总收入"
                formula={`${moneyUsd(input.competitorPriceUsd)} × ${parameters.exchangeRateCnyPerUsd} + ${moneyCny(calculations.competitorShippingSubsidyCny)} = ${moneyCny(calculations.competitorRevenueCny)}`}
                note={calculations.competitorShippingSubsidyCny > 0 ? "竞品售价低于 $29，计入 ¥21 运补。" : "竞品售价不低于 $29，不计运补。"}
              />
              <FormulaStep
                label="竞品毛利率"
                formula={`(${moneyCny(calculations.competitorRevenueCny)} - ${moneyCny(calculations.totalCostCny)}) ÷ ${moneyCny(calculations.competitorRevenueCny)} = ${percent(calculations.competitorMargin)}`}
              />
              <FormulaStep
                label="目标总收入"
                formula={`${moneyCny(calculations.totalCostCny)} ÷ (1 - ${percent(parameters.targetGrossMargin)}) = ${moneyCny(calculations.targetRevenueCny)}`}
              />
              <FormulaStep
                label="产品收入"
                formula={`${moneyCny(calculations.targetRevenueCny)} - ${moneyCny(calculations.targetShippingSubsidyCny)} = ${moneyCny(calculations.targetProductRevenueCny)}`}
                note={calculations.targetShippingSubsidyCny > 0 ? "目标总收入低于 ¥150，计入 ¥21 运补。" : "目标总收入不低于 ¥150，不计运补。"}
              />
              <FormulaStep
                label="产品原价"
                formula={`${moneyCny(calculations.targetProductRevenueCny)} ÷ ${percent(parameters.discountRate)} = ${moneyCny(calculations.suggestedListPriceCny)}`}
                note="这里使用成品评估的原始产品折扣，不使用后期营销折扣。"
              />
              <FormulaStep
                label="重新报价美金"
                formula={`${moneyCny(calculations.suggestedListPriceCny)} ÷ ${parameters.exchangeRateCnyPerUsd} = ${moneyUsd(calculations.suggestedSalePriceUsd)}`}
              />
              <FormulaStep
                label="无运补建议价"
                formula={`${moneyCny(calculations.targetRevenueCny)} ÷ ${percent(parameters.discountRate)} ÷ ${percent(parameters.effectiveDiscountRate)} ÷ ${parameters.exchangeRateCnyPerUsd} = ${moneyUsd(calculations.unsubsidizedSuggestedSalePriceUsd)}`}
                note="平台运补固定按 0 计算，目标毛利率与其他定价参数保持不变。"
              />
            </ol>
          </CalculationGroup>
        </div>
      </details>

      {children}
    </div>
  </>;
}

function Metric({ label, value, note }: { label: string; value: string; note?: string }) {
  return <div className="bg-white px-5 py-4"><p className="text-xs text-stone-500">{label}</p><p className="mt-1 font-mono text-xl font-semibold tracking-tight">{value}</p>{note ? <p className="mt-1 text-[11px] text-stone-500">{note}</p> : null}</div>;
}

export function ForwarderComparisonTable({ entries }: { entries: ForwarderComparisonEntry[] | undefined }) {
  if (!entries?.length) return null;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[420px] border-collapse text-sm" aria-label="货代报价对比">
        <thead>
          <tr className="border-b border-stone-200 text-left text-xs text-stone-500">
            <th scope="col" className="py-2 pr-3 font-medium">货代</th>
            <th scope="col" className="py-2 pr-3 text-right font-medium">总成本</th>
            <th scope="col" className="py-2 pr-3 text-right font-medium">重新报价</th>
            <th scope="col" className="py-2 pr-3 text-right font-medium">竞品毛利率</th>
            <th scope="col" className="py-2 text-right font-medium">建议</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-100">
          {entries.map((entry) => (
            <tr key={entry.forwarderId} className={entry.isEffective ? "bg-amber-50" : undefined}>
              <td className="py-2 pr-3">
                <span className={entry.isPrimary ? "font-semibold text-stone-950" : "text-stone-700"}>{entry.name}</span>
                {entry.isPrimary ? <span className="ml-1.5 text-[11px] font-medium text-amber-800">主货代</span> : null}
                {entry.isEffective ? <span className="ml-1.5 text-[11px] font-medium text-emerald-700">生效</span> : null}
              </td>
              <td className="py-2 pr-3 text-right font-mono text-stone-900">{moneyCny(entry.totalCostCny)}</td>
              <td className="py-2 pr-3 text-right font-mono text-stone-900">{moneyUsd(entry.suggestedSalePriceUsd)}</td>
              <td className="py-2 pr-3 text-right font-mono text-stone-900">{percent(entry.competitorMargin)}</td>
              <td className={`py-2 text-right text-xs font-medium ${entry.recommended ? "text-emerald-700" : "text-rose-700"}`}>
                {entry.recommended ? "建议入选" : entry.failedChecks.map((check) => failedCheckLabels[check]).join("、") || "不建议入选"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ForwarderSelect({
  directory,
  name = "forwarderId",
  ariaLabel = "货代",
  followLabel = "主货代",
  value,
  onChange,
  className,
}: {
  directory: ForwarderDirectory | null | undefined;
  name?: string;
  ariaLabel?: string;
  followLabel?: string;
  value?: string;
  onChange?: (event: React.ChangeEvent<HTMLSelectElement>) => void;
  className?: string;
}) {
  const enabled = (directory?.items ?? []).filter((item) => item.enabled);
  return (
    <select name={name} aria-label={ariaLabel} value={value} onChange={onChange} className={className}>
      <option value="">{followLabel}</option>
      {enabled.map((item) => (
        <option key={item.forwarderId} value={item.forwarderId}>
          {item.name}{item.isPrimary ? "（主货代）" : ""}
        </option>
      ))}
    </select>
  );
}

function Check({ label, passed }: { label: string; passed: boolean }) {
  return <li className="flex items-start justify-between gap-4"><span className="text-stone-700">{label}</span><span className={passed ? "font-medium text-emerald-700" : "font-medium text-rose-700"}>{passed ? "通过" : "未通过"}</span></li>;
}

function Data({ label, value }: { label: string; value: string }) {
  return <div><dt className="text-xs text-stone-500">{label}</dt><dd className="mt-1 font-mono font-medium text-stone-900">{value}</dd></div>;
}

function CalculationGroup({
  title,
  children,
  className = "",
  kind = "data",
}: {
  title: string;
  children: React.ReactNode;
  className?: string;
  kind?: "data" | "process";
}) {
  return (
    <section className={`border-l-2 border-amber-400 bg-white px-4 py-3 ${className}`}>
      <h4 className="text-sm font-semibold text-stone-800">{title}</h4>
      {kind === "data" ? (
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3">{children}</dl>
      ) : (
        <div className="mt-3">{children}</div>
      )}
    </section>
  );
}

function FormulaStep({ label, formula, note }: { label: string; formula: string; note?: string }) {
  return (
    <li>
      <span className="font-semibold text-stone-900">{label}：</span>
      <span className="font-mono text-xs text-stone-800 sm:text-sm">{formula}</span>
      {note ? <span className="ml-2 text-xs text-stone-500">{note}</span> : null}
    </li>
  );
}
