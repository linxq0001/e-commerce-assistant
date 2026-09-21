export interface RuleDrivenFieldRule {
  required: boolean;
  requirement?: "required" | "recommended" | "optional";
  label: string;
  labelEn?: string;
  control: string;
  options: string[];
  optionLabels: Record<string, string>;
  conditions?: Array<{ fieldId: string; equals: string }>;
  constraints: {
    minLength?: number;
    maxLength?: number;
    minimum?: number;
    maximum?: number;
    step?: number;
    pattern?: string;
    ratioTotal?: number;
    maximumSelections?: number;
  };
}

export interface RuleDrivenFieldValue {
  value?: unknown;
  source?: string;
  evidenceRef?: string;
  confidence?: "high" | "medium" | "low";
  reason?: string;
}

export function RuleDrivenDynamicFields({ fields, rules, ruleChanges }: {
  fields: Record<string, RuleDrivenFieldValue>;
  rules: Record<string, RuleDrivenFieldRule>;
  ruleChanges?: { latestRuleVersionId: string; addedFields: string[] } | null;
}) {
  const fieldIds = [...new Set([...Object.keys(rules), ...Object.keys(fields)])].sort((left, right) => {
    const rank = (fieldId: string) => ({ required: 0, recommended: 1, optional: 2 })[
      rules[fieldId]?.requirement ?? (rules[fieldId]?.required ? "required" : "optional")
    ];
    return rank(left) - rank(right) || (rules[left]?.label ?? left).localeCompare(rules[right]?.label ?? right, "zh-CN");
  });
  return <div>
    {ruleChanges ? <p className="mt-2 rounded-xl border-l-4 border-[#d99582] bg-[#fff0e7] p-3 text-xs">规则已更新至 {ruleChanges.latestRuleVersionId}。新增字段：{ruleChanges.addedFields.join("、") || "字段约束或选项发生变化"}</p> : null}
    <p className="mt-2 text-xs leading-5 text-[#835c71]">字段随当前店铺和末级类目规则生成。普通字段没有来源值时可留空；带“来源参数”的值可人工修改。</p>
    <div className="mt-3 grid gap-3 sm:grid-cols-2">{fieldIds.map((fieldId) => {
      const field = fields[fieldId];
      const rule = rules[fieldId];
      const ruleControl = rule?.control ?? "text";
      const control = rule?.options.length ? "select" : ruleControl;
      const requirement = rule?.requirement ?? (rule?.required ? "required" : "optional");
      const selectedOptions = dynamicOptionIds(field?.value);
      return <div key={fieldId} className="rounded-xl border border-[#efd6d5] bg-[#fffaf7] px-3 py-3 text-xs">
        <input type="hidden" name="dynamicFieldId" value={fieldId} />
        <input type="hidden" name={`dynamicFieldControl-${fieldId}`} value={control} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-medium">{rule?.label ?? fieldId}{rule?.labelEn ? ` / ${rule.labelEn}` : ""}{rule?.required ? " *" : ""}</p>
          <span className="rounded-full bg-white px-2 py-1 text-[10px] text-[#835c71]">{requirementLabel(requirement)}</span>
        </div>
        {field ? <p className={`mt-1 text-[10px] ${field.source === "ai_suggestion" ? "text-[#7b283a]" : "text-[#835c71]"}`}>
          · {fieldSourceLabel(field.source)}
          {field.confidence ? `（${confidenceLabel(field.confidence)}）` : ""}
          {field.evidenceRef ? " · 已保留来源证据" : ""}
          {field.source === "ai_suggestion" ? " · 发布前请确认" : ""}
        </p> : null}
        {field?.source === "ai_suggestion" && field.reason ? <p className="mt-1 text-[10px] text-[#835c71]">AI 依据：{field.reason}</p> : null}
        {rule?.conditions?.length ? <p className="mt-1 text-[10px] text-[#835c71]">条件：{rule.conditions.map(({ fieldId: dependency, equals }) => `${rules[dependency]?.label ?? dependency} = ${rules[dependency]?.optionLabels[equals] ?? equals}`).join("；")}</p> : null}
        {rule?.options.length ? <select name={`dynamic-${fieldId}`} required={rule.required} defaultValue={selectedOptions[0] ?? ""} className={dynamicInputClass}>
          <option value="">请选择</option>{rule.options.map((option) => <option key={option} value={option}>{rule.optionLabels[option] ?? option}</option>)}
        </select> : control === "textarea"
          ? <textarea name={`dynamic-${fieldId}`} required={rule?.required} minLength={rule?.constraints.minLength} maxLength={rule?.constraints.maxLength} defaultValue={dynamicScalarValue(field?.value)} className={dynamicInputClass} />
          : <input name={`dynamic-${fieldId}`} type={control === "number" ? "number" : "text"} required={rule?.required} minLength={rule?.constraints.minLength} maxLength={rule?.constraints.maxLength} min={rule?.constraints.minimum} max={rule?.constraints.maximum} step={rule?.constraints.step} pattern={rule?.constraints.pattern} defaultValue={dynamicScalarValue(field?.value)} className={dynamicInputClass} />}
      </div>;
    })}</div>
  </div>;
}

function dynamicOptionIds(value: unknown): string[] {
  if (!Array.isArray(value)) return value === undefined || value === null || value === "" ? [] : [String(value)];
  return value.flatMap((item) => {
    if (typeof item === "string" || typeof item === "number") return [String(item)];
    if (item && typeof item === "object" && "optionId" in item) return [String((item as { optionId?: unknown }).optionId ?? "")].filter(Boolean);
    return [];
  });
}

function dynamicScalarValue(value: unknown): string | number {
  return typeof value === "number" ? value : typeof value === "string" ? value : "";
}

function requirementLabel(requirement: "required" | "recommended" | "optional"): string {
  return requirement === "required" ? "必填" : requirement === "recommended" ? "重要" : "普通";
}

function fieldSourceLabel(source: string | undefined): string {
  return ({
    collected_product: "来源参数",
    manual: "人工填写",
    platform_rule: "平台规则",
    generated: "系统生成",
    ai_suggestion: "AI 建议",
  } as Record<string, string>)[source ?? ""] ?? "未填写";
}

function confidenceLabel(confidence: "high" | "medium" | "low"): string {
  return confidence === "high" ? "高置信度" : confidence === "medium" ? "中置信度" : "低置信度";
}

const dynamicInputClass = "mt-1 block w-full border-b border-[#cbaeb5] bg-transparent py-1 outline-none focus:border-[#c24b61]";
