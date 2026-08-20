import { publishingServiceFetch } from "@/lib/publishing-service-client";

export async function GET() {
  const response = await publishingServiceFetch("/v1/backups", { method: "POST" });
  return new Response(response.body, {
    status: response.status,
    headers: {
      "content-type": response.headers.get("content-type") ?? "application/zip",
      "content-disposition": response.headers.get("content-disposition") ??
        "attachment; filename=publishing-service-backup.zip",
    },
  });
}
