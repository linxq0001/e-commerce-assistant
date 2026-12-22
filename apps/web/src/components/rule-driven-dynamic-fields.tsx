"use client";

import { useMemo, useState } from "react";
import { checkboxControlClass, compactInputControlClass, compactSelectControlClass } from "./ui/form-field";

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
  const [filterMode, setFilterMode] = useState<"all" | "attention">("all");
  const [confirmedAiIds, setConfirmedAiIds] = useState<Record<string, boolean>>({});

  const fieldIds = useMemo(() => [...new Set([...Object.keys(rules), ...Object.keys(fields)])].sort((left, right) => {
    const rank = (fieldId: string) => ({ required: 0, recommended: 1, optional: 2 })[
      rules[fieldId]?.requirement ?? (rules[fieldId]?.required ? "required" : "optional")
    ];
    return rank(left) - rank(right) || (rules[left]?.label ?? left).localeCompare(rules[right]?.label ?? right, "zh-CN");
  }), [fields, rules]);

  const bucketOf = (fieldId: string): "required" | "recommended" | "optional" =>
    rules[fieldId]?.requirement ?? (rules[fieldId]?.required ? "required" : "optional");

  const requiredIds = fieldIds.filter((id) => bucketOf(id) === "required");
  const activeRequiredIds = requiredIds.filter((id) => (rules[id]?.conditions ?? []).every(
    ({ fieldId, equals }) => fields[fieldId]?.value === equals,
  ));
  const pendingRequiredIds = activeRequiredIds.filter((id) => fields[id]?.source === "ai_suggestion");
  const recommendedIds = fieldIds.filter((id) => bucketOf(id) === "recommended");
  const optionalIds = fieldIds.filter((id) => bucketOf(id) === "optional");
  const highConfidenceAiIds = fieldIds.filter((id) =>
    fields[id]?.source === "ai_suggestion" && fields[id]?.confidence === "high");

  const countFilled = (ids: string[]) => ids.filter((id) => hasDynamicFieldValue(fields[id])).length;
  const needsAttention = (id: string) =>
    fields[id]?.source === "ai_suggestion" || !hasDynamicFieldValue(fields[id]);

  const renderFieldItem = (fieldId: string) => {
    const field = fields[fieldId];
    const rule = rules[fieldId];
    const ruleControl = rule?.control ?? "text";
    // 多选和比例列表保留原控件：降级成单选会把数组/比例写扁成一个字符串。
    const control = ruleControl === "multi-select" || ruleControl === "ratio-list"
      ? ruleControl
      : rule?.options.length ? "select" : ruleControl;
    const selectedOptions = dynamicOptionIds(field?.value);
    const isAi = field?.source === "ai_suggestion";
    const missingRequired = activeRequiredIds.includes(fieldId) && !hasDynamicFieldValue(field);
    const isHighlighted = missingRequired || isAi;
    const spanFull = control === "multi-select" || control === "ratio-list" || control === "textarea";
    // 筛选只隐藏视觉呈现，不能卸载节点，确保表单提交时所有已填字段仍完整携带。
    const hiddenByFilter = filterMode === "attention" && !needsAttention(fieldId);

    return (
      <div
        key={fieldId}
        className={`text-xs transition-colors ${hiddenByFilter ? "hidden" : ""} ${spanFull ? "sm:col-span-2" : ""} ${
          missingRequired
            ? "rounded-lg border border-[var(--status-danger-border)]/75 border-l-4 bg-[var(--status-danger-bg)]/35 p-3"
            : isAi
              ? "rounded-lg border border-[var(--status-warning-border)]/75 border-l-4 bg-[var(--status-warning-bg)]/45 p-3"
              : "space-y-1.5"
        }`}
      >
        <input type="hidden" name="dynamicFieldId" value={fieldId} />
        <input type="hidden" name={`dynamicFieldControl-${fieldId}`} value={control} />

        <div className="flex items-baseline justify-between gap-2">
          <span className="font-medium text-[var(--text-primary)]">
            {rule?.label ?? fieldId}
            {rule?.labelEn ? <span className="font-normal text-[var(--text-muted)]"> · {rule.labelEn}</span> : null}
            {rule?.required ? <span className="ml-0.5 text-[var(--status-danger-text)]">*</span> : null}
          </span>
          {missingRequired ? (
            <span className="shrink-0 text-[11px] font-semibold text-[var(--status-danger-text)]">必填待补齐</span>
          ) : isAi ? (
            <span className="shrink-0 text-[11px] font-semibold text-[var(--status-warning-text)]">
              AI 候选{field.confidence ? ` · ${confidenceLabel(field.confidence)}` : ""}
            </span>
          ) : field?.source ? (
            <span className="shrink-0 text-[11px] text-[var(--text-subtle)]">{fieldSourceLabel(field.source)}</span>
          ) : null}
        </div>

        {rule?.conditions?.length ? (
          <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
            生效条件：{rule.conditions.map(({ fieldId: dependency, equals }) => `${rules[dependency]?.label ?? dependency} = ${rules[dependency]?.optionLabels[equals] ?? equals}`).join("；")}
          </p>
        ) : null}

        <div className={isHighlighted ? "mt-2" : ""}>
          {control === "multi-select" || control === "ratio-list" ? (
            <div className="flex flex-wrap gap-x-4 gap-y-2 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5">
              {(rule?.options ?? []).map((option) => {
                const ratio = ratioOf(field?.value, option);
                return (
                  <div key={option} className="inline-flex items-center gap-1.5">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-[var(--text-primary)]">
                      <input
                        type="checkbox"
                        name={`dynamic-${fieldId}`}
                        value={option}
                        defaultChecked={selectedOptions.includes(option)}
                        className={checkboxControlClass}
                      />
                      <span>{rule?.optionLabels[option] ?? option}</span>
                    </label>
                    {control === "ratio-list" ? (
                      <span className="inline-flex items-center gap-1">
                        <input
                          type="number"
                          min="0"
                          max="100"
                          name={`dynamicRatio-${fieldId}-${option}`}
                          defaultValue={ratio ?? ""}
                          aria-label={`${rule?.optionLabels[option] ?? option} 占比`}
                          className="h-7 w-14 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-1.5 text-right text-xs tabular-nums text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                        />
                        <span className="text-[11px] text-[var(--text-muted)]">%</span>
                      </span>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : rule?.options.length ? (
            <select
              name={`dynamic-${fieldId}`}
              required={rule.required}
              defaultValue={selectedOptions[0] ?? ""}
              className={compactSelectControlClass}
            >
              <option value="">请选择</option>
              {rule.options.map((option) => (
                <option key={option} value={option}>{rule.optionLabels[option] ?? option}</option>
              ))}
            </select>
          ) : control === "textarea" ? (
            <textarea
              name={`dynamic-${fieldId}`}
              required={rule?.required}
              minLength={rule?.constraints.minLength}
              maxLength={rule?.constraints.maxLength}
              defaultValue={dynamicScalarValue(field?.value)}
              rows={2}
              className="block min-h-16 w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)] focus:ring-2 focus:ring-[var(--ring-focus)]"
            />
          ) : (
            <input
              name={`dynamic-${fieldId}`}
              type={control === "number" ? "number" : "text"}
              required={rule?.required}
              minLength={rule?.constraints.minLength}
              maxLength={rule?.constraints.maxLength}
              min={rule?.constraints.minimum}
              max={rule?.constraints.maximum}
              step={rule?.constraints.step}
              pattern={rule?.constraints.pattern}
              defaultValue={dynamicScalarValue(field?.value)}
              className={compactInputControlClass}
            />
          )}
        </div>

        {isAi ? (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            {field.reason ? (
              <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--text-muted)]" title={field.reason}>
                依据：{field.reason}
              </span>
            ) : <span />}
            <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-[var(--status-warning-border)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--status-warning-text)]">
              <input
                type="checkbox"
                name="dynamicConfirm"
                value={fieldId}
                checked={Boolean(confirmedAiIds[fieldId])}
                onChange={(event) =>
                  setConfirmedAiIds((current) => ({ ...current, [fieldId]: event.target.checked }))
                }
                className={checkboxControlClass}
              />
              确认使用此候选
            </label>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {ruleChanges ? (
        <p className="rounded-lg border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-3 py-2 text-xs text-[var(--status-warning-text)]">
          规则已更新至 {ruleChanges.latestRuleVersionId}。新增字段：{ruleChanges.addedFields.join("、") || "字段约束或选项发生变化"}
        </p>
      ) : null}

      {fieldIds.length ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-cell)] pb-3">
          <div className="inline-flex rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] p-0.5 text-xs">
            <button
              type="button"
              aria-pressed={filterMode === "all"}
              onClick={() => setFilterMode("all")}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                filterMode === "all"
                  ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              全部 ({fieldIds.length})
            </button>
            <button
              type="button"
              aria-pressed={filterMode === "attention"}
              onClick={() => setFilterMode("attention")}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                filterMode === "attention"
                  ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              仅看未填 / AI 待确认
            </button>
          </div>
          {highConfidenceAiIds.length ? (
            <button
              type="button"
              onClick={() => setConfirmedAiIds((current) => ({
                ...current,
                ...Object.fromEntries(highConfidenceAiIds.map((id) => [id, true])),
              }))}
              className="inline-flex h-8 items-center rounded-md border border-[var(--accent-brand)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--accent-brand)] transition-colors hover:bg-[var(--accent-brand-soft)]"
            >
              一键确认高置信度 AI ({highConfidenceAiIds.length})
            </button>
          ) : null}
        </div>
      ) : null}

      {requiredIds.length ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold tracking-wide text-[var(--text-primary)]">
              必填属性
            </h4>
            <span className="text-xs tabular-nums text-[var(--text-muted)]">
              已确认 {countFilled(activeRequiredIds) - countFilled(pendingRequiredIds)} / {activeRequiredIds.length}
              {pendingRequiredIds.length ? ` · ${pendingRequiredIds.length} 项待确认` : ""}
            </span>
          </div>
          <div className="grid gap-x-5 gap-y-4 sm:grid-cols-2">
            {requiredIds.map(renderFieldItem)}
          </div>
        </div>
      ) : null}

      {recommendedIds.length ? (
        <details open className="rounded-xl border border-[var(--border-cell)] bg-[var(--bg-subtle)]/45 p-4">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-semibold text-[var(--text-primary)]">
            <span>重要属性（提升平台完整度）</span>
            <span className="rounded-full bg-[var(--bg-surface)] px-2.5 py-0.5 font-medium tabular-nums text-[var(--text-muted)]">
              已填 {countFilled(recommendedIds)} / {recommendedIds.length}
            </span>
          </summary>
          <div className="mt-3.5 grid gap-x-5 gap-y-4 sm:grid-cols-2">
            {recommendedIds.map(renderFieldItem)}
          </div>
        </details>
      ) : null}

      {optionalIds.length ? (
        <details open className="rounded-xl border border-[var(--border-cell)] bg-[var(--bg-subtle)]/45 p-4">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-semibold text-[var(--text-primary)]">
            <span>普通属性（点击展开或收起）</span>
            <span className="rounded-full bg-[var(--bg-surface)] px-2.5 py-0.5 font-medium tabular-nums text-[var(--text-muted)]">
              已填 {countFilled(optionalIds)} / {optionalIds.length}
            </span>
          </summary>
          <div className="mt-3.5 grid gap-x-5 gap-y-4 sm:grid-cols-2">
            {optionalIds.map(renderFieldItem)}
          </div>
        </details>
      ) : null}
    </div>
  );
}

function hasDynamicFieldValue(field: RuleDrivenFieldValue | undefined): boolean {
  if (!field) return false;
  if (Array.isArray(field.value)) return field.value.length > 0;
  if (typeof field.value === "number") return Number.isFinite(field.value);
  return typeof field.value === "string" && field.value.trim().length > 0;
}

function dynamicOptionIds(value: unknown): string[] {
  if (!Array.isArray(value)) return value === undefined || value === null || value === "" ? [] : [String(value)];
  return value.flatMap((item) => {
    if (typeof item === "string" || typeof item === "number") return [String(item)];
    if (item && typeof item === "object" && "optionId" in item) return [String((item as { optionId?: unknown }).optionId ?? "")].filter(Boolean);
    return [];
  });
}

function ratioOf(value: unknown, optionId: string): number | undefined {
  if (!Array.isArray(value)) return undefined;
  const entry = value.find((item) => item && typeof item === "object"
    && String((item as { optionId?: unknown }).optionId) === optionId) as { ratio?: unknown } | undefined;
  return typeof entry?.ratio === "number" ? entry.ratio : undefined;
}

function dynamicScalarValue(value: unknown): string | number {
  return typeof value === "number" ? value : typeof value === "string" ? value : "";
}

function fieldSourceLabel(source: string | undefined): string {
  return ({
    collected_product: "1688 匹配",
    manual: "人工确认",
    platform_rule: "平台规则",
    generated: "系统生成",
    ai_suggestion: "AI 建议",
    auto_confirmed: "系统已自动确认",
    manual_confirmed: "人工已确认",
  } as Record<string, string>)[source ?? ""] ?? "";
}

function confidenceLabel(confidence: "high" | "medium" | "low"): string {
  return confidence === "high" ? "高置信度" : confidence === "medium" ? "中置信度" : "低置信度";
}
