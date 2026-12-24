import { StoreManagementWorkspace } from "@/components/store-management-workspace";
import { loadStoreManagementData } from "@/lib/store-management-data";
import { loadZiniaoStores } from "@/lib/store-service-client";

export const dynamic = "force-dynamic";

export default async function StoresPage({
  searchParams,
}: {
  searchParams?: Promise<{ success?: string; error?: string }>;
}) {
  const ziniaoRequest = loadZiniaoStores();
  const [params, snapshot] = await Promise.all([
    searchParams ?? Promise.resolve<{ success?: string; error?: string }>({}),
    loadStoreManagementData(),
  ]);
  return (
    <StoreManagementWorkspace
      data={{ available: snapshot.available, stores: snapshot.stores }}
      publishingAvailable={snapshot.publishingAvailable}
      ziniaoRequest={ziniaoRequest}
      {...(snapshot.browserSettings ? { browserSettings: snapshot.browserSettings } : {})}
      {...(params.success ? { success: params.success } : {})}
      {...(params.error ? { error: params.error } : {})}
    />
  );
}
