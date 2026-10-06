import {
  maintenanceProxy,
  maintenanceServiceFetch,
  maintenanceServiceUnavailable,
} from "@/lib/maintenance-service-client";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ taskId: string }> },
) {
  const { taskId } = await params;
  try {
    return maintenanceProxy(await maintenanceServiceFetch(
      `/v1/cn46-backfills/${encodeURIComponent(taskId)}`,
    ));
  } catch {
    return maintenanceServiceUnavailable();
  }
}
