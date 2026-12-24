import { publishingActionRedirect } from "@/lib/publishing-route-response";
import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { seeOtherRedirect } from "@/lib/route-redirect";
import { readRuleDrivenDynamicFields } from "@/lib/rule-driven-dynamic-field-form";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ draftId: string }> },
) {
  const { draftId } = await params;
  const form = await request.formData();
  let content: unknown;
  try {
    const directContent = form.get("content");
    content = JSON.parse(String(directContent ?? form.get("baseContent") ?? ""));
    if (!directContent) {
      const editable = content as {
        title?: unknown;
        description?: unknown;
        dynamicFields?: Record<string, { value?: unknown; source?: string; evidenceRef?: string }>;
        skus?: Array<Record<string, unknown>>;
        variantAxes?: Array<{
          platformAttributeId?: string;
          platformAttributeLabel?: string;
          values?: Array<{ platformValueId?: string; platformValueLabel?: string }>;
        }>;
      };
      const previousTitle = editable.title as { value?: unknown; source?: unknown } | undefined;
      const previousDescription = editable.description as { value?: unknown; source?: unknown } | undefined;
      const title = String(form.get("title") ?? "");
      const description = String(form.get("description") ?? "");
      editable.title = title === String(previousTitle?.value ?? "")
        ? previousTitle ?? { value: title, source: "manual" }
        : { value: title, source: "manual" };
      editable.description = description === String(previousDescription?.value ?? "")
        ? previousDescription ?? { value: description, source: "manual" }
        : { value: description, source: "manual" };
      editable.dynamicFields = readRuleDrivenDynamicFields(form, editable.dynamicFields);
      editable.variantAxes = (editable.variantAxes ?? []).map((axis, axisIndex) => ({
        ...axis,
        platformAttributeId: String(form.get(`variantAttributeId-${axisIndex}`) ?? axis.platformAttributeId ?? ""),
        platformAttributeLabel: String(form.get(`variantAttributeLabel-${axisIndex}`) ?? axis.platformAttributeLabel ?? ""),
        values: (axis.values ?? []).map((value, valueIndex) => ({
          ...value,
          platformValueId: String(form.get(`variantValueId-${axisIndex}-${valueIndex}`) ?? value.platformValueId ?? ""),
          platformValueLabel: String(form.get(`variantValueLabel-${axisIndex}-${valueIndex}`) ?? value.platformValueLabel ?? ""),
        })),
      }));
      editable.skus = (editable.skus ?? []).map((sku, index) => {
        const amount = String(form.get(`skuPrice-${index}`) ?? "");
        const storeSku = String(form.get(`skuStoreSku-${index}`) ?? sku.storeSku ?? "");
        const name = String(form.get(`skuName-${index}`) ?? sku.name ?? "");
        const inventory = Number(form.get(`skuInventory-${index}`) ?? 0);
        return {
          ...sku,
          storeSku,
          storeSkuSource: storeSku === String(sku.storeSku ?? "") ? sku.storeSkuSource : "manual",
          name,
          nameSource: name === String(sku.name ?? "") ? sku.nameSource : "manual",
          enabled: form.has(`skuEnabled-${index}`),
          inventory,
          inventorySource: inventory === Number(sku.inventory ?? 0) ? sku.inventorySource : "manual",
          price: amount ? { amount, confirmed: true } : null,
          priceSource: amount === String((sku.price as { amount?: unknown } | null)?.amount ?? "")
            ? sku.priceSource
            : "manual",
        };
      });
      const newStoreSku = String(form.get("newSkuStoreSku") ?? "").trim();
      if (newStoreSku) {
        const amount = String(form.get("newSkuPrice") ?? "");
        editable.skus.push({
          sourceSkuId: `manual:${newStoreSku}`,
          storeSku: newStoreSku,
          storeSkuSource: "manual",
          name: String(form.get("newSkuName") ?? ""),
          nameSource: "manual",
          source: "manual",
          enabled: true,
          inventory: Number(form.get("newSkuInventory") ?? 0),
          inventorySource: "manual",
          price: amount ? { amount, confirmed: true } : null,
          priceSource: "manual",
        });
      }
    }
  } catch {
    return seeOtherRedirect("/publishing?error=草稿内容格式无效");
  }
  const response = await publishingServiceFetch(
    `/v1/drafts/${encodeURIComponent(draftId)}/revisions`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(content),
    },
  );
  return publishingActionRedirect(request.url, response, "草稿修订已保存");
}
