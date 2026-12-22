import { NextResponse } from "next/server";
import {
  enqueueCloudQueueJob,
  isControlPlaneServiceSchema,
  isSupabaseControlPlaneConfigured,
  listCloudActiveWorkers,
  listCloudQueueJobs,
  readControlPlaneConfig,
} from "@/lib/cloud-control-plane";

export async function GET(request: Request) {
  const config = readControlPlaneConfig();
  if (!isSupabaseControlPlaneConfigured(config)) {
    return NextResponse.json(
      {
        code: "supabase_not_configured",
        detail: "请先配置 NEXT_PUBLIC_SUPABASE_URL 与 SUPABASE_SERVICE_ROLE_KEY。",
      },
      { status: 503 },
    );
  }

  const url = new URL(request.url);
  const service = (url.searchParams.get("service") ?? "collection").trim().toLowerCase();
  if (!isControlPlaneServiceSchema(service)) {
    return NextResponse.json(
      { code: "invalid_service", detail: `不支持的服务名：${service}` },
      { status: 400 },
    );
  }

  const status = url.searchParams.get("status")?.trim() || undefined;
  const limitParam = Number(url.searchParams.get("limit") ?? "50");
  const limit = Number.isFinite(limitParam) ? limitParam : 50;

  try {
    const [jobs, workers] = await Promise.all([
      listCloudQueueJobs(service, { ...(status ? { status } : {}), limit, config }),
      listCloudActiveWorkers(service, { config }),
    ]);
    return NextResponse.json({ service, jobs, workers });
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

export async function POST(request: Request) {
  const config = readControlPlaneConfig();
  if (!isSupabaseControlPlaneConfigured(config)) {
    return NextResponse.json(
      {
        code: "supabase_not_configured",
        detail: "请先配置 NEXT_PUBLIC_SUPABASE_URL 与 SUPABASE_SERVICE_ROLE_KEY。",
      },
      { status: 503 },
    );
  }

  let body: {
    service?: unknown;
    kind?: unknown;
    payload?: unknown;
    requiredCapabilities?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { code: "invalid_json", detail: "请求体必须是合法的 JSON。" },
      { status: 400 },
    );
  }

  const service = typeof body.service === "string" ? body.service.trim().toLowerCase() : "";
  if (!isControlPlaneServiceSchema(service)) {
    return NextResponse.json(
      { code: "invalid_service", detail: `不支持的服务名：${service || "(空)"}` },
      { status: 400 },
    );
  }
  const kind = typeof body.kind === "string" ? body.kind.trim() : "";
  if (!kind) {
    return NextResponse.json(
      { code: "invalid_kind", detail: "缺少任务类型 kind。" },
      { status: 400 },
    );
  }
  const payload =
    body.payload && typeof body.payload === "object" && !Array.isArray(body.payload)
      ? (body.payload as Record<string, unknown>)
      : {};
  const requiredCapabilities = Array.isArray(body.requiredCapabilities)
    ? body.requiredCapabilities.map(String)
    : [];

  try {
    const job = await enqueueCloudQueueJob(
      { service, kind, payload, requiredCapabilities },
      { config },
    );
    return NextResponse.json({ service, job }, { status: 201 });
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
