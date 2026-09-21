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
  for (const fieldId of form.getAll("dynamicFieldId").map(String)) {
    const current = fields[fieldId];
    const control = String(form.get(`dynamicFieldControl-${fieldId}`) ?? "text");
    const value = readValue(form, fieldId, control);
    if (!hasValue(value)) {
      delete fields[fieldId];
      continue;
    }
    fields[fieldId] = current && JSON.stringify(current.value) === JSON.stringify(value)
      ? current
      : {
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
