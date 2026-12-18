export interface DynamicFieldFormValue {
  value?: unknown;
  source?: string;
  evidenceRef?: string;
}

export function readRuleDrivenDynamicFields(
  form: FormData,
  previous: Record<string, DynamicFieldFormValue> = {},
): Record<string, DynamicFieldFormValue> {
  const fields = structuredClone(previous);
  // 商家逐项勾选「已核对」的 AI 候选值，才从 AI 建议转为人工确认；只保存表单不算确认。
  const confirmed = new Set(form.getAll("dynamicConfirm").map(String));
  for (const fieldId of form.getAll("dynamicFieldId").map(String)) {
    const current = fields[fieldId];
    const control = String(form.get(`dynamicFieldControl-${fieldId}`) ?? "text");
    const value = readValue(form, fieldId, control);
    if (!hasValue(value)) {
      delete fields[fieldId];
      continue;
    }
    if (current && JSON.stringify(current.value) === JSON.stringify(value)) {
      fields[fieldId] = current.source === "ai_suggestion" && confirmed.has(fieldId)
        ? { value: current.value, source: "manual" }
        : current;
      continue;
    }
    fields[fieldId] = {
      value,
      source: fieldId === "brand" && value === "no-brand" ? "platform_rule" : "manual",
    };
  }
  return fields;
}

function readValue(form: FormData, fieldId: string, control: string): unknown {
  const values = form.getAll(`dynamic-${fieldId}`).map(String).filter(Boolean);
  if (control === "multi-select") return values;
  if (control === "ratio-list") {
    return values.map((optionId) => ({
      optionId,
      ratio: Number(form.get(`dynamicRatio-${fieldId}-${optionId}`) ?? ""),
    }));
  }
  return values[0] ?? "";
}

function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "" &&
    (!Array.isArray(value) || value.length > 0);
}
