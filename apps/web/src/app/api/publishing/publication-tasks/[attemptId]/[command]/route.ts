import { publishingServiceFetch } from "@/lib/publishing-service-client";
import { publishingProxy, publishingServiceUnavailable } from "@/lib/publishing-route-response";

const commands = new Set(["pause", "resume", "cancel", "retry-upload", "dismiss"]);

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ attemptId: string; command: string }> },
) {
  const { attemptId, command } = await params;
  if (!commands.has(command)) {
    return Response.json({ code: "invalid_request", detail: "不支持的任务控制命令。" }, { status: 400 });
  }
  try {
    return await publishingProxy(await publishingServiceFetch(
      `/v1/publication-tasks/${encodeURIComponent(attemptId)}/${command}`,
      { method: "POST" },
    ));
  } catch {
    return publishingServiceUnavailable();
  }
}
