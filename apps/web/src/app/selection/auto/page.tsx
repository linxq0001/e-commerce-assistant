import { AutoSelectionWorkspace } from "@/components/auto-selection-workspace";
import { loadAutoSelectionInitialData } from "@/lib/auto-selection-service-client";
import { loadForwarderDirectory } from "@/lib/product-selection-service-client";
import { loadManagedStores } from "@/lib/store-service-client";

export const dynamic = "force-dynamic";

export default async function AutoSelectionPage() {
  const [initialData, forwarders, storeData] = await Promise.all([
    loadAutoSelectionInitialData(),
    loadForwarderDirectory(),
    loadManagedStores(),
  ]);

  return (
    <AutoSelectionWorkspace
      initialData={initialData}
      forwarders={forwarders}
      stores={storeData.stores}
    />
  );
}
