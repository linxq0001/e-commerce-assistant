import { StoreManagementWorkspace } from "@/components/store-management-workspace";
import { loadStoreManagementSnapshot } from "@/lib/store-management-data";

export const dynamic = "force-dynamic";

export default async function StoresPage({
  searchParams,
}: {
  searchParams?: Promise<{ success?: string; error?: string }>;
}) {
  const params = await (searchParams ?? Promise.resolve<{ success?: string; error?: string }>({}));
  const snapshot = await loadStoreManagementSnapshot();
  return (
    <StoreManagementWorkspace
      data={{ available: snapshot.available, stores: snapshot.stores }}
      publishingAvailable={snapshot.publishingAvailable}
      ziniao={snapshot.ziniao}
      {...(snapshot.browserSettings ? { browserSettings: snapshot.browserSettings } : {})}
      {...(params.success ? { success: params.success } : {})}
      {...(params.error ? { error: params.error } : {})}
    />
  );
}
