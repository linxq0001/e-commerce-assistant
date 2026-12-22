import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import {
  enqueueCloudQueueJob,
  listCloudQueueJobs,
  readControlPlaneConfig,
} from "@/lib/cloud-control-plane";
import {
  inferCollectionCapabilities,
  shouldUseCloudQueue,
} from "@/lib/cloud-business-dispatch";
import { collectionServiceFetch } from "@/lib/collection-service-client";
import { collectionActionRedirect } from "@/lib/collection-route-response";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 12));
  const config = readControlPlaneConfig();

  if (shouldUseCloudQueue(config)) {
    try {
      const jobs = await listCloudQueueJobs("collection", { limit, config });
      return NextResponse.json({ mode: "cloud_queue", jobs });
    } catch (error) {
      return NextResponse.json(
        {
          code: "supabase_queue_error",
          detail: error instanceof Error ? error.message : String(error),
        },
        { status: 502 },
      );
    }
  }

  const response = await collectionServiceFetch(`/v1/collection-batches?limit=${limit}`);
  return new Response(response.body, {
    status: response.status,
    headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
  });
}

export async function POST(request: Request) {
  const formData = await request.formData();
  const urls = String(formData.get("urls") ?? "").split(/\r?\n/).map((url) => url.trim()).filter(Boolean);
  const listUrl = String(formData.get("listUrl") ?? "").trim();
  const body = listUrl ? { listUrl } : { urls };
  const idempotencyKey = randomUUID();
  const config = readControlPlaneConfig();

  if (shouldUseCloudQueue(config)) {
    try {
      const requiredCapabilities = inferCollectionCapabilities(body);
      const job = await enqueueCloudQueueJob(
        {
          service: "collection",
          kind: "collection.create_batch",
          payload: { ...body, idempotencyKey },
          requiredCapabilities,
        },
        { config },
      );
      if (request.headers.get("accept")?.includes("application/json")) {
        return NextResponse.json(
          { queued: true, jobId: job.jobId, status: job.status, requiredCapabilities },
          { status: 202 },
        );
      }
      const target = new URL("/collection", request.url);
      target.searchParams.set("queuedJobId", job.jobId);
      return NextResponse.redirect(target, 303);
    } catch (error) {
      return NextResponse.json(
        {
          code: "supabase_enqueue_error",
          detail: error instanceof Error ? error.message : String(error),
        },
        { status: 502 },
      );
    }
  }

  const response = await collectionServiceFetch("/v1/collection-batches", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": idempotencyKey,
    },
    body: JSON.stringify(body),
  });
  return collectionActionRedirect(request.url, response);
}
