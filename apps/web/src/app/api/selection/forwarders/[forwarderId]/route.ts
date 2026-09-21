import { selectionServiceFetch } from "@/lib/selection-service-client";
import { forwarderActionRedirect, forwarderFormValues } from "@/lib/selection-route-response";

export const runtime = "nodejs";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ forwarderId: string }> },
) {
  const { forwarderId } = await params;
  const formData = await request.formData();
  const enabledPresent = formData.has("enabledPresent");
  const response = await selectionServiceFetch(
    `/v1/forwarders/${encodeURIComponent(forwarderId)}`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...forwarderFormValues(formData),
        ...(enabledPresent ? { enabled: formData.get("enabled") !== null } : {}),
      }),
    },
  );
  return forwarderActionRedirect(request.url, response, "货代报价已更新。");
}
