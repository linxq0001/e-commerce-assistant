"use client";

import { StatusBadge } from "@/components/ui/badge";
import { PlatformDraftCopyActions } from "../../platform-draft-copy-actions";
import { RuleDrivenDynamicFields } from "../../rule-driven-dynamic-fields";
import { DraftSection } from "./draft-section";
import {
  type PlatformProduct,
  type SourcePublishingEvidence,
  confidenceLabel,
  confidenceTone,
  formatBeijingDateTime,
  ghostButtonClass,
  inputClass,
  maxTitleLength,
  secondaryButtonClass,
} from "./spec-selector-helpers";
import type { SpecSelectorState } from "./use-spec-selector-state";

export function DraftBasicAndAttributesSections({
  platformProduct,
  sourceEvidence,
  state,
}: {
  platformProduct: PlatformProduct;
  sourceEvidence?: SourcePublishingEvidence | undefined;
  state: SpecSelectorState;
}) {
  const {
    titleValue, setTitleValue,
    descriptionValue, setDescriptionValue,
    searchKeywordsText, setSearchKeywordsText,
    keywordsCopied, setKeywordsCopied,
    categoryId,
    fieldSchema,
    schemaError,
    schemaNotice,
    loadingSchema,
    resolution,
    resolving,
    resolutionError,
    localCategoryCount,
    catalogSyncedAt,
    showCategoryOptions, setShowCategoryOptions,
    setIsDirty,
    fillingAttributes,
    schemaRenderSeq,
    handleCategoryIdChange,
    loadFieldSchema,
    fillAttributesWithAi,
    identifyCategory,
    adoptCandidate,
    attributeIssueCount,
    fieldRules,
    titleCharCount,
    titleOverLimit,
    copyGeneration,
    matchedCategoryLabel,
  } = state;

  return (
    <>
          <DraftSection
            id="basic"
            index="01"
            title="基础信息"
            description="确认英文标题、平台末级类目与英文详情描述。"
          >
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="draft-english-title" className="text-sm font-medium text-[var(--text-primary)]">
                  商品标题（英语 · 旧模式）
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  {platformProduct.platform === "shein-us-marketplace" ? (
                    <PlatformDraftCopyActions
                      draftId={platformProduct.platformProductId}
                      generation={copyGeneration}
                      hasAiCopy={platformProduct.content.title?.source === "ai_suggestion"
                        || platformProduct.content.description?.source === "ai_suggestion"}
                      allowGenerateWhenEmpty
                      compact
                    />
                  ) : null}
                  <span className={`font-mono text-xs font-medium tabular-nums ${titleOverLimit ? "text-[var(--status-danger-text)]" : "text-[var(--text-muted)]"}`}>
                    {`${titleCharCount} / ${maxTitleLength} 字`}
                  </span>
                </div>
              </div>
              <input
                id="draft-english-title"
                name="title"
                value={titleValue}
                onChange={(event) => { setTitleValue(event.target.value); setIsDirty(true); }}
                required
                className={inputClass}
              />
              {sourceEvidence?.sourceTitle ? (
                <p className="mt-1.5 text-xs text-[var(--text-muted)]">
                  1688 原标题：<span className="text-[var(--text-secondary)]">{sourceEvidence.sourceTitle}</span>
                </p>
              ) : null}
            </div>

            <div className="grid gap-4 lg:grid-cols-[13rem_minmax(0,1fr)]">
              <label className="block text-sm font-medium text-[var(--text-primary)]">
                商品货号
                <input
                  name="productCode"
                  value={sourceEvidence?.productCode ?? platformProduct.content.productCode?.value ?? ""}
                  readOnly
                  required
                  className={`${inputClass} bg-[var(--bg-subtle)] font-mono text-[var(--text-muted)]`}
                />
              </label>

              <div>
                <span className="block text-sm font-medium text-[var(--text-primary)]">SHEIN 末级类目</span>
                <div className="mt-1.5 flex min-h-9 flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-3 py-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-medium text-[var(--text-primary)]">{matchedCategoryLabel}</span>
                    {resolution?.confidence && resolution.confidence !== "none" ? (
                      <StatusBadge tone={confidenceTone(resolution.confidence)} className="shrink-0 px-2 py-0 text-[11px]">
                        {confidenceLabel(resolution.confidence)}
                      </StatusBadge>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <label className="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                      <span>ID</span>
                      <input
                        name="categoryId"
                        aria-label="SHEIN 末级类目 ID"
                        value={categoryId}
                        onChange={(event) => handleCategoryIdChange(event.target.value)}
                        required
                        placeholder="类目 ID"
                        className="h-7 w-24 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                      />
                    </label>
                    <button
                      type="button"
                      aria-expanded={showCategoryOptions}
                      onClick={() => setShowCategoryOptions((current) => !current)}
                      className="inline-flex h-7 items-center rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-canvas)]"
                    >
                      {showCategoryOptions ? "收起候选" : "换候选 / 重识别"}
                    </button>
                  </div>
                </div>

                {showCategoryOptions || resolutionError ? (
                  <div className="mt-2 space-y-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] p-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[var(--text-muted)]">
                        {localCategoryCount !== null ? `本地共 ${localCategoryCount} 个末级类目` : "切换候选类目或重新识别"}
                        {catalogSyncedAt ? ` · 最近同步 ${formatBeijingDateTime(catalogSyncedAt)}` : ""}
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <button type="button" disabled={resolving} onClick={() => void identifyCategory(false, true)} className={ghostButtonClass}>
                          {resolving ? "正在识别…" : resolution ? "重新识别" : "立即识别"}
                        </button>
                        <button type="button" disabled={resolving} onClick={() => void identifyCategory(true, true)} className={secondaryButtonClass}>
                          同步平台目录
                        </button>
                      </div>
                    </div>
                    {resolution?.candidates?.length ? (
                      <ul className="space-y-1.5 border-t border-[var(--border-cell)] pt-2">
                        {resolution.candidates.map((candidate) => (
                          <li key={candidate.categoryId} className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              aria-pressed={candidate.categoryId === categoryId}
                              onClick={() => adoptCandidate(candidate.categoryId)}
                              className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                                candidate.categoryId === categoryId
                                  ? "border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success-text)]"
                                  : "border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent-brand)]"
                              }`}
                            >
                              {(candidate.path?.length ? candidate.path.join(" > ") : candidate.label)}（ID {candidate.categoryId}）
                            </button>
                            <span className="text-[var(--text-muted)]">{candidate.reason}</span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {resolutionError ? (
                      <p role="alert" className="rounded-lg border-l-4 border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-3 py-2 text-[var(--status-danger-text)]">
                        {resolutionError}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>

            <label className="block text-sm font-medium text-[var(--text-primary)]">
              商品描述（英语）
              <textarea
                name="description"
                value={descriptionValue}
                onChange={(event) => { setDescriptionValue(event.target.value); setIsDirty(true); }}
                required
                rows={4}
                className={`${inputClass} h-auto min-h-24 resize-y py-2 leading-6`}
              />
            </label>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="draft-search-keywords" className="text-sm font-medium text-[var(--text-primary)]">
                  搜索关键词（英语 · 逗号或换行分隔）
                </label>
                <button
                  type="button"
                  disabled={!searchKeywordsText.trim()}
                  onClick={() => {
                    void navigator.clipboard?.writeText(searchKeywordsText.trim());
                    setKeywordsCopied(true);
                    setTimeout(() => setKeywordsCopied(false), 1500);
                  }}
                  className="inline-flex h-7 items-center rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] disabled:opacity-40"
                >
                  {keywordsCopied ? "已复制关键词" : "复制关键词"}
                </button>
              </div>
              <textarea
                id="draft-search-keywords"
                name="searchKeywordsText"
                value={searchKeywordsText}
                onChange={(event) => { setSearchKeywordsText(event.target.value); setIsDirty(true); }}
                rows={2}
                placeholder={
                  /(?:胸针|胸花|领针|丝巾扣|防走光扣|brooch|lapel[\s-]?pin|enamel[\s-]?pin|collar[\s-]?pin|scarf[\s-]?pin|badge[\s-]?pin|breastpin|corsage)/i.test(
                    `${sourceEvidence?.categoryLabel ?? ""} ${sourceEvidence?.sourceTitle ?? ""} ${resolution?.candidates?.find((c) => c.categoryId === categoryId)?.label ?? ""}`,
                  )
                    ? "例如：women pearl flower brooch pin, gold tone lapel pin for coat, vintage rhinestone brooch"
                    : "例如：women pointed toe pumps, block heel office shoes, casual slingback heels"
                }
                className={`${inputClass} h-auto min-h-16 resize-y py-2 leading-6`}
              />
              {(platformProduct.content.visualStyleTags?.tags?.length
                || platformProduct.content.visualStyleTags?.productPositioning
                || platformProduct.content.visualStyleTags?.misleadingSourceTerms?.length) ? (
                <div className="mt-2 space-y-1.5 text-xs text-[var(--text-muted)]">
                  {platformProduct.content.visualStyleTags?.productPositioning ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span>视觉买手定位：</span>
                      <span className="rounded-full border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-primary)]">
                        {platformProduct.content.visualStyleTags.productPositioning}
                      </span>
                    </div>
                  ) : null}
                  {platformProduct.content.visualStyleTags?.tags?.length ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span>图片视觉款式词：</span>
                      {platformProduct.content.visualStyleTags.tags.map((tag) => (
                        <span
                          key={tag}
                          className="rounded-full border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  {platformProduct.content.visualStyleTags?.misleadingSourceTerms?.length ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span>已忽略 1688 冲突词：</span>
                      {platformProduct.content.visualStyleTags.misleadingSourceTerms.map((term) => (
                        <span
                          key={term}
                          className="rounded-full border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-muted)] line-through"
                        >
                          {term}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </DraftSection>

          <DraftSection
            id="attributes"
            index="02"
            title="商品属性"
            description="相同末级类目共用同一套属性，优先匹配 1688 参数并高亮待确认项。"
            action={
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" disabled={!categoryId.trim() || loadingSchema} onClick={fillAttributesWithAi} className={secondaryButtonClass}>
                  {fillingAttributes ? "AI 补齐中…" : "AI 补齐属性"}
                </button>
                <button type="button" disabled={!categoryId.trim() || loadingSchema} onClick={loadFieldSchema} className={ghostButtonClass}>
                  {loadingSchema && !fillingAttributes ? "正在读取…" : "读取 SHEIN 类目字段"}
                </button>
              </div>
            }
          >
            {schemaError ? (
              <p role="alert" className="rounded-lg border-l-4 border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-3.5 py-2.5 text-xs text-[var(--status-danger-text)]">
                {schemaError}
              </p>
            ) : null}
            {!schemaError && schemaNotice ? (
              <p role="status" className="rounded-lg border-l-4 border-[var(--status-info-border,var(--border-strong))] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
                {schemaNotice}
              </p>
            ) : null}
            {fieldSchema ? (
              <div key={`${fieldSchema.categoryId}:${fieldSchema.ruleVersionId}:${schemaRenderSeq}`} className="space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--bg-subtle)] px-3 py-2 text-xs">
                  <span className="text-[var(--text-muted)]">
                    {fieldSchema.rulesSource === "shein-api" ? "SHEIN API · " : fieldSchema.rulesSource === "local-cache" ? "本地缓存 · " : ""}规则版本 <span className="font-mono text-[var(--text-secondary)]">{fieldSchema.ruleVersionId}</span>
                    {` · 已从 1688 自动匹配 ${fieldSchema.sourceMappedFieldIds.length} 项`}
                  </span>
                  {attributeIssueCount ? (
                    <span className="font-medium text-[var(--status-warning-text)]">
                      仍有 {attributeIssueCount} 项属性待处理
                    </span>
                  ) : (
                    <span className="font-medium text-[var(--status-success-text)]">
                      类目字段检查已通过
                    </span>
                  )}
                </div>
                <RuleDrivenDynamicFields fields={fieldSchema.dynamicFields} rules={fieldRules} />
              </div>
            ) : (
              <p role="status" className="text-xs text-[var(--text-muted)]">
                {loadingSchema ? "正在读取类目字段…"
                  : categoryId.trim() ? "类目字段尚未加载，请点击「读取 SHEIN 类目字段」。"
                  : "选定末级类目后将自动加载属性字段。"}
              </p>
            )}
          </DraftSection>

    </>
  );
}
