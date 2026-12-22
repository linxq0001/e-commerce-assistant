import { SelectionRadarWorkbench } from "@/components/selection-radar/selection-radar-workbench";
import { loadManagedStores } from "@/lib/store-service-client";

export const dynamic = "force-dynamic";

export default async function SelectionRadarPage() {
  const storeData = await loadManagedStores();
  return <SelectionRadarWorkbench stores={storeData.stores} />;
}
