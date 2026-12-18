import { loadStoreManagementSnapshot } from "@/lib/store-management-data";

export const dynamic = "force-dynamic";

export async function GET() {
  const snapshot = await loadStoreManagementSnapshot();
  return Response.json(snapshot, {
    headers: { "cache-control": "no-store" },
  });
}
