import { StoreManagementWorkspace } from "@/components/store-management-workspace";
import { loadBrowserSettings, loadManagedStores, loadZiniaoStores } from "@/lib/store-service-client";

export const dynamic = "force-dynamic";

export default async function StoresPage({
  searchParams,
}: {
  searchParams?: Promise<{ success?: string; error?: string }>;
} = {}) {
  const params = await (searchParams ?? Promise.resolve<{ success?: string; error?: string }>({}));
  const [data, browserSettings, ziniao] = await Promise.all([
    loadManagedStores(), loadBrowserSettings(), loadZiniaoStores(),
  ]);
  return <StoreManagementWorkspace
    data={data}
    ziniao={ziniao}
    {...(browserSettings ? { browserSettings } : {})}
    {...(params.success ? { success: params.success } : {})}
    {...(params.error ? { error: params.error } : {})}
  />;
}
