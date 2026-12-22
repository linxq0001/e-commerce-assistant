import { NextResponse } from "next/server";
import {
  isControlPlaneServiceSchema,
  isSupabaseControlPlaneConfigured,
  readControlPlaneConfig,
  resumeCloudPausedJob,
} from "@/lib/cloud-control-plane";

export async function POST(
  request: Request,
  context: { params: Promise<{ jobId: string }> },
) {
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

  const { jobId } = await context.params;
  let service = "collection";
  try {
    const body = (await request.json().catch(() => ({}))) as { service?: unknown };
    if (typeof body.service === "string" && body.service.trim()) {
      service = body.service.trim().toLowerCase();
    }
  } catch {
    // default to collection
  }

  if (!isControlPlaneServiceSchema(service)) {
    return NextResponse.json(
      { code: "invalid_service", detail: `不支持的服务名：${service}` },
      { status: 400 },
    );
  }

  try {
    const resumed = await resumeCloudPausedJob(service, jobId, { config });
    if (!resumed) {
      return NextResponse.json(
        {
          code: "job_not_resumable",
          detail: `未找到处于 paused_auth 状态的任务：${jobId}`,
        },
        { status: 404 },
      );
    }
    return NextResponse.json({ service, job: resumed });
  } catch (error) {
    return NextResponse.json(
      {
        code: "supabase_resume_error",
        detail: error instanceof Error ? error.message : String(error),
      },
      { status: 502 },
    );
  }
}
