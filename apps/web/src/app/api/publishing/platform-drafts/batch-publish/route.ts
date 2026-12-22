import { NextResponse } from "next/server";
import {
  enqueueCloudQueueJob,
  readControlPlaneConfig,
} from "@/lib/cloud-control-plane";
import { shouldUseCloudQueue } from "@/lib/cloud-business-dispatch";
import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingProxy, publishingServiceUnavailable } from "@/lib/publishing-route-response";

export async function POST(request: Request) {
  const idempotencyKey = request.headers.get("idempotency-key");
  if (!idempotencyKey) {
    return Response.json(
      { code: "idempotency_key_required", detail: "批量发布缺少幂等标识。" },
      { status: 400 },
    );
  }

  const rawBody = await request.text();
  const config = readControlPlaneConfig();
  if (shouldUseCloudQueue(config)) {
    let parsedBody: unknown = {};
    if (rawBody.trim()) {
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        return NextResponse.json(
          { code: "invalid_json", detail: "批量发布请求体必须是合法 JSON。" },
          { status: 400 },
        );
      }
    }
    try {
      const job = await enqueueCloudQueueJob(
        {
          service: "publishing",
          kind: "publishing.batch_publish",
          payload: { idempotencyKey, body: parsedBody },
          requiredCapabilities: ["shein"],
        },
        { config },
      );
      return NextResponse.json(
        {
          queued: true,
          jobId: job.jobId,
          idempotencyKey,
          status: job.status,
          requiredCapabilities: job.requiredCapabilities,
        },
        { status: 202 },
      );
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

  try {
    return await publishingProxy(await publishingServiceFetch("/v1/platform-drafts/batch-publish", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
      body: rawBody,
    }));
  } catch {
    return publishingServiceUnavailable();
  }
}
