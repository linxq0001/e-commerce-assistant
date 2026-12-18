import { importSettlementFile, type SettlementImportKind } from "@/lib/settlement-service-client";
import { loadManagedStores } from "@/lib/store-service-client";

export const runtime = "nodejs";

const kinds: Record<string, SettlementImportKind> = {
  "official-orders": "official-orders",
  "forwarder-ledger": "forwarder-ledger",
};

export async function POST(request: Request, context: { params: Promise<{ kind: string }> }) {
  const { kind } = await context.params;
  const resolved = kinds[kind];
  if (!resolved) return Response.json({ error: "未知的导入类型。" }, { status: 404 });

  const formData = await request.formData();
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return Response.json({ error: "请选择要导入的文件。" }, { status: 400 });
  }
  let store: { storeId: string; storeName: string } | undefined;
  if (resolved === "official-orders") {
    const storeId = String(formData.get("storeId") ?? "").trim();
    if (!storeId) return Response.json({ error: "请选择官方订单所属店铺。" }, { status: 400 });
    const directory = await loadManagedStores();
    if (!directory.available) {
      return Response.json({ error: "店铺服务暂时不可用，无法确认官方订单归属。" }, { status: 503 });
    }
    const selected = directory.stores.find((item) => item.storeId === storeId && item.platform === "shein-us-marketplace");
    if (!selected) return Response.json({ error: "所选 SHEIN 店铺不存在。" }, { status: 400 });
    store = { storeId: selected.storeId, storeName: selected.name };
  }
  const result = await importSettlementFile(
    resolved,
    file.name,
    new Uint8Array(await file.arrayBuffer()),
    store,
  );
  return Response.json(
    result.ok ? { notice: result.detail } : { error: result.detail },
    { status: result.ok ? 200 : 400 },
  );
}
