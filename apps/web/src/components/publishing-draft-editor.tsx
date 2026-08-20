import type { PublishingWorkspaceData } from "@/lib/publishing-service-client";
import { formatDate, sourceLabel, statusLabel } from "./publishing-ui-labels";

export function PublishingDraftEditor({ drafts, stores }: {
  drafts: PublishingWorkspaceData["drafts"];
  stores: PublishingWorkspaceData["stores"];
}) {
  if (!drafts.length) return null;
  return (
    <section className="mt-5 rounded-[1.75rem] border border-[#b8cfca] bg-white p-5 sm:p-6">
      <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#0c7c78]">Draft revisions</p>
      <h2 className="mt-1 text-lg font-semibold">编辑草稿</h2>
      <form action="/publishing" method="get" className="mt-4 grid gap-2 sm:grid-cols-5">
        <select name="draftStoreId" defaultValue="" className={compactInputClass}>
          <option value="">全部店铺</option>
          {stores.map((store) => <option key={store.storeId} value={store.storeId}>{store.name}</option>)}
        </select>
        <select name="draftStatus" defaultValue="" className={compactInputClass}>
          <option value="">全部状态</option><option value="needs_input">需要补充</option>
          <option value="ready">可以发布</option><option value="source_replaced">来源已替代</option>
        </select>
        <select name="draftIssue" defaultValue="" className={compactInputClass}>
          <option value="">全部问题</option><option value="rule_changed">规则已变化</option>
          <option value="needs_input">字段待补充</option><option value="source_replaced">来源已替代</option>
        </select>
        <input name="draftCategoryId" placeholder="按目标类目筛选" className={compactInputClass} />
        <button className="rounded-full bg-[#16252b] px-3 py-2 text-xs font-semibold text-white">筛选草稿</button>
      </form>
      <div className="mt-4 space-y-4">
        {drafts.map((draft) => <DraftCard key={draft.draftId} draft={draft} />)}
      </div>
    </section>
  );
}

function DraftCard({ draft }: { draft: PublishingWorkspaceData["drafts"][number] }) {
  return (
    <article id={`draft-${draft.draftId}`} className="scroll-mt-6 rounded-2xl border border-[#d2dfdc] p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><p className="font-medium">{draft.importedProductId}</p><p className="mt-1 text-xs text-[#5e7773]">{draft.categoryId} · 修订 {draft.version} · {statusLabel(draft.status)}</p></div>
        <form action={`/api/publishing/drafts/${encodeURIComponent(draft.draftId)}/ai-suggestions`} method="post">
          <input type="hidden" name="fields" value="title,description" />
          <button className="rounded-full border border-[#0c7c78] px-3 py-2 text-xs font-semibold text-[#075c59]">生成 AI 英文建议</button>
        </form>
      </div>
      <form action={`/api/publishing/drafts/${encodeURIComponent(draft.draftId)}/revisions`} method="post" className="mt-4 grid gap-4 lg:grid-cols-2">
        <input type="hidden" name="baseContent" value={JSON.stringify(draft.content)} />
        <label className="text-xs font-medium">英文标题 <FieldSource value={draft.content.title?.source} />
          <input name="title" defaultValue={draft.content.title?.value ?? ""} className={inputClass} />
        </label>
        <label className="text-xs font-medium">英文描述 <FieldSource value={draft.content.description?.source} />
          <textarea name="description" defaultValue={draft.content.description?.value ?? ""} rows={3} className={inputClass} />
        </label>
        <DynamicFields
          fields={draft.content.dynamicFields ?? {}}
          rules={draft.dynamicFieldRules}
          ruleChanges={draft.ruleChanges}
        />
        <SkuEditor skus={draft.content.skus ?? []} />
        <div className="lg:col-span-2"><p className="text-xs font-medium">店铺默认值</p><div className="mt-2 flex flex-wrap gap-2">
          {Object.entries(draft.content.defaults ?? {}).map(([key, value]) => <span key={key} className="rounded-full bg-[#eef4f1] px-3 py-1.5 text-xs">{key}: {String(value)} · {sourceLabel(draft.content.defaultSources?.[key])}</span>)}
        </div></div>
        <div className="lg:col-span-2 text-xs text-[#5e7773]">店铺媒体：{(draft.content.media ?? []).map((media) => media.assetRef).filter(Boolean).join("、") || "缺少媒体"}</div>
        <button className="w-fit rounded-full bg-[#0c7c78] px-4 py-2.5 text-xs font-semibold text-white">保存新修订</button>
      </form>
      <form action={`/api/publishing/drafts/${encodeURIComponent(draft.draftId)}/media`} method="post" encType="multipart/form-data" className="mt-3 flex flex-wrap items-center gap-2">
        <label className="text-xs font-medium">上传替代媒体 <input name="media" type="file" accept="image/jpeg,image/png,image/webp" required className="ml-2 text-xs font-normal" /></label>
        <button className="rounded-full border border-[#789b96] px-3 py-2 text-xs font-semibold">验证并加入草稿</button>
      </form>
      {draft.suggestions.map(({ suggestionId, suggestion }) => (
        <div key={suggestionId} className="mt-4 rounded-xl bg-[#fff8df] p-4 text-sm">
          <p className="font-medium">待确认的 AI 候选</p>
          {suggestion.title ? <p className="mt-2"><span className="text-[#5e7773]">标题：</span>{suggestion.title}</p> : null}
          {suggestion.description ? <p className="mt-1"><span className="text-[#5e7773]">描述：</span>{suggestion.description}</p> : null}
          <div className="mt-3 flex gap-2">
            <DecisionForm draftId={draft.draftId} suggestionId={suggestionId} decision="accept" label="接受建议" />
            <DecisionForm draftId={draft.draftId} suggestionId={suggestionId} decision="reject" label="拒绝建议" />
          </div>
        </div>
      ))}
      <details className="mt-4 border-t border-[#d2dfdc] pt-3">
        <summary className="cursor-pointer text-xs font-semibold text-[#075c59]">查看修订历史（{draft.revisions.length}）</summary>
        <ol className="mt-2 space-y-2">{draft.revisions.map((revision) => (
          <li key={revision.version} className="rounded-xl bg-[#eef4f1] p-3 text-xs">
            <p className="font-mono">v{revision.version} · {revision.contentHash.slice(0, 12)} · {formatDate(revision.createdAt)}</p>
            <p className="mt-1 truncate">{revision.content.title?.value || "未填写标题"}</p>
            <p className="mt-1 truncate text-[#5e7773]">{revision.content.description?.value || "未填写描述"}</p>
          </li>
        ))}</ol>
      </details>
    </article>
  );
}

function DynamicFields({ fields, rules, ruleChanges }: {
  fields: Record<string, { value?: unknown; source?: string }>;
  rules: Record<string, { required: boolean; options: string[] }>;
  ruleChanges: { latestRuleVersionId: string; addedFields: string[] } | null;
}) {
  return (
    <div className="lg:col-span-2"><p className="text-xs font-medium">平台动态字段</p>
      {ruleChanges ? <p className="mt-2 rounded-xl border-l-4 border-[#d5a940] bg-[#fff8df] p-3 text-xs">规则已更新至 {ruleChanges.latestRuleVersionId}。新增字段：{ruleChanges.addedFields.join("、") || "字段约束或选项发生变化"}</p> : null}
      <div className="mt-2 grid gap-2 sm:grid-cols-2">{Object.entries(fields).map(([fieldId, field]) => (
        <label key={fieldId} className="rounded-xl bg-[#eef4f1] px-3 py-2 text-xs">{fieldId} <FieldSource value={field.source} />
          {rules[fieldId]?.options.length ? (
            <select name={`dynamic-${fieldId}`} defaultValue={String(field.value ?? "")} className={dynamicInputClass}>
              <option value="">请选择</option>{rules[fieldId]!.options.map((option) => <option key={option} value={option}>{option}</option>)}
            </select>
          ) : <input name={`dynamic-${fieldId}`} defaultValue={String(field.value ?? "")} className={dynamicInputClass} />}
        </label>
      ))}</div>
    </div>
  );
}

function SkuEditor({ skus }: { skus: NonNullable<PublishingWorkspaceData["drafts"][number]["content"]["skus"]> }) {
  return (
    <div className="lg:col-span-2"><p className="text-xs font-medium">SKU、售价与库存</p><div className="mt-2 space-y-2">
      {skus.map((sku, index) => (
        <div key={sku.sourceSkuId ?? index} className="grid gap-2 rounded-xl border border-[#d2dfdc] p-3 sm:grid-cols-[auto_1fr_1fr_1fr_1fr] sm:items-end">
          <label className="text-xs"><input name={`skuEnabled-${index}`} type="checkbox" defaultChecked={sku.enabled} className="mr-2" />启用</label>
          <SkuInput name={`skuStoreSku-${index}`} label="店铺 SKU" value={sku.storeSku} source={sku.storeSkuSource} />
          <SkuInput name={`skuName-${index}`} label="展示名称" value={sku.name ?? sku.storeSku} source={sku.nameSource} />
          <SkuInput name={`skuPrice-${index}`} label="销售价" value={sku.price?.amount} source={sku.priceSource} />
          <label className="text-xs">发布库存 <FieldSource value={sku.inventorySource} /><input name={`skuInventory-${index}`} type="number" min="0" step="1" defaultValue={sku.inventory ?? 0} className={skuInputClass} /></label>
        </div>
      ))}
      <details className="rounded-xl border border-dashed border-[#9db8b3] p-3"><summary className="cursor-pointer text-xs font-semibold text-[#075c59]">新增人工规格</summary>
        <div className="mt-2 grid gap-2 sm:grid-cols-4"><input name="newSkuStoreSku" placeholder="店铺 SKU" className={compactInputClass} /><input name="newSkuName" placeholder="展示名称" className={compactInputClass} /><input name="newSkuPrice" inputMode="decimal" placeholder="销售价" className={compactInputClass} /><input name="newSkuInventory" type="number" min="0" step="1" placeholder="库存" className={compactInputClass} /></div>
      </details>
    </div></div>
  );
}

function SkuInput({ name, label, value, source }: {
  name: string; label: string; value: string | undefined; source: string | undefined;
}) {
  return <label className="text-xs">{label} <FieldSource value={source} /><input name={name} defaultValue={value ?? ""} className={skuInputClass} /></label>;
}

function DecisionForm({ draftId, suggestionId, decision, label }: { draftId: string; suggestionId: string; decision: "accept" | "reject"; label: string }) {
  return <form action={`/api/publishing/drafts/${encodeURIComponent(draftId)}/ai-suggestions/${encodeURIComponent(suggestionId)}/${decision}`} method="post"><button className={decision === "accept" ? "rounded-full bg-[#16252b] px-3 py-2 text-xs font-semibold text-white" : "rounded-full border border-[#789b96] px-3 py-2 text-xs font-semibold"}>{label}</button></form>;
}

function FieldSource({ value }: { value: string | undefined }) {
  return <span className="ml-1 font-normal text-[#5e7773]">· {sourceLabel(value)}</span>;
}

const inputClass = "mt-3 block w-full rounded-xl border border-[#b8cfca] bg-white px-3 py-2.5 text-sm outline-none focus:border-[#0c7c78] focus:ring-2 focus:ring-[#0c7c78]/15";
const compactInputClass = "rounded-full border border-[#b8cfca] bg-white px-3 py-2 text-xs outline-none focus:border-[#0c7c78]";
const skuInputClass = "mt-1 block w-full rounded-lg border border-[#b8cfca] px-2 py-1.5";
const dynamicInputClass = "mt-1 block w-full border-b border-[#9db8b3] bg-transparent py-1 outline-none focus:border-[#0c7c78]";
