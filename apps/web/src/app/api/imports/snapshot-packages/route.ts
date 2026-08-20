import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { publishingServiceFetch } from "@/lib/publishing-service-client";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const formData = await request.formData();
  const uploadedPackage = formData.get("snapshotPackage");
  if (!(uploadedPackage instanceof File) || uploadedPackage.size === 0) {
    return redirectToImportPage(request.url, { error: "请选择一个非空的 .zip 快照包。" });
  }

  const response = await publishingServiceFetch("/v1/imports/snapshot-packages", {
    method: "POST",
    headers: {
      "content-type": "application/zip",
      "idempotency-key": randomUUID(),
    },
    body: await uploadedPackage.arrayBuffer(),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => undefined) as { detail?: unknown } | undefined;
    const detail = typeof body?.detail === "string"
      ? body.detail
      : "发布服务暂时无法导入该快照包。";
    return redirectToImportPage(request.url, { error: detail });
  }

  const body = await response.json() as { importedProductId: string };
  return redirectToImportPage(request.url, {
    imported: "1",
    importedProductId: body.importedProductId,
  });
}

function redirectToImportPage(
  requestUrl: string,
  params: Record<string, string>,
): NextResponse {
  const url = new URL("/imports", requestUrl);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return NextResponse.redirect(url, 303);
}
