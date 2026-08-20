import { collectionServiceFetch } from "@/lib/collection-service-client";

export const runtime = "nodejs";

export async function GET() {
  const response = await collectionServiceFetch("/v1/backups");
  return new Response(response.body, {
    status: response.status,
    headers: {
      "content-type": response.headers.get("content-type") ?? "application/zip",
      "content-disposition": response.headers.get("content-disposition") ?? "attachment; filename=collection-backup.zip",
    },
  });
}
