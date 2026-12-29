import { ForwardersWorkspace } from "@/components/forwarders/forwarders-workspace";
import { loadForwarderDirectory } from "@/lib/product-selection-service-client";

export const dynamic = "force-dynamic";

export default async function ForwardersPage({
  searchParams,
}: {
  searchParams?: Promise<{ notice?: string; error?: string }>;
}) {
  const params = await (searchParams ?? Promise.resolve<{ notice?: string; error?: string }>({}));
  const directory = await loadForwarderDirectory();

  return (
    <ForwardersWorkspace
      directory={directory}
      {...(params.notice ? { notice: params.notice } : {})}
      {...(params.error ? { error: params.error } : {})}
    />
  );
}
