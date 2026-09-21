import { importSettlementFile, type SettlementImportKind } from "@/lib/settlement-service-client";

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
  const result = await importSettlementFile(resolved, file.name, new Uint8Array(await file.arrayBuffer()));
  return Response.json(
    result.ok ? { notice: result.detail } : { error: result.detail },
    { status: result.ok ? 200 : 400 },
  );
}
