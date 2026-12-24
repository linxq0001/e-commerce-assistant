export const defaultCn46StoreOrder = ["鞋05", "鞋04", "鞋03", "鞋02", "鞋01"] as const;

export interface MaintenanceStore {
  storeId: string;
  name: string;
  browserStoreName?: string;
  platform: string;
  browserProvider?: "cloak" | "ziniao";
  openApiReady?: boolean;
  connectionStatus?: string;
}

export interface OnlineProductSummary {
  spu: string;
  itemCode: string;
  title?: string;
}

export interface OnlineProductList {
  expectedCount: number;
  scannedAt: string;
  items: OnlineProductSummary[];
}

export interface PackageValue {
  weightGrams: number;
  dimensionsCm: { length: number; width: number; height: number };
  unit: "cm";
}

export interface WarehouseInventory {
  name: string;
  inventory: number;
}

export interface OnlineColorSnapshot {
  color: string;
  skc: string;
  status: "online" | "offline";
  sizePackages?: Array<{
    size: string;
    package?: Omit<Partial<PackageValue>, "dimensionsCm"> & {
      dimensionsCm?: Partial<PackageValue["dimensionsCm"]>;
    };
  }>;
  cn32?: {
    price?: string;
    package?: Omit<Partial<PackageValue>, "dimensionsCm"> & {
      dimensionsCm?: Partial<PackageValue["dimensionsCm"]>;
    };
    warehouses?: WarehouseInventory[];
  };
}

export interface OnlineProductSnapshot {
  spu: string;
  itemCode: string;
  productStatus: "online" | "reviewing" | "offline";
  sizes: string[];
  colors: OnlineColorSnapshot[];
}

export interface Cn46ColorPlan {
  color: string;
  skc: string;
  price: string;
  package: PackageValue;
  warehouse: { name: string; inventory: 1 };
}

export interface Cn46BackfillPlan {
  spu: string;
  itemCode: string;
  sourceSize: "CN32";
  targetSize: "CN46";
  colors: Cn46ColorPlan[];
}

export interface Cn46Verification {
  productStatus: "online" | "reviewing" | "offline";
  colors: Array<{
    color: string;
    skc?: string;
    price?: string;
    package?: Array<string | number | undefined>;
    warehouse?: { name: string; inventory?: string | number };
  }>;
}

export type MaintenanceSubmissionResult = (
  | { state: "succeeded" | "reviewing"; reason?: string }
  | { state: "failed" | "result_unknown"; reason: string }
) & { verification?: Cn46Verification };

export interface StoreMaintenanceGateway {
  listStores(): Promise<MaintenanceStore[]>;
  listOnlineProducts(storeId: string): Promise<OnlineProductList>;
  readOnlineProduct(storeId: string, product: OnlineProductSummary): Promise<OnlineProductSnapshot>;
  submitCn46Backfill(storeId: string, plan: Cn46BackfillPlan): Promise<MaintenanceSubmissionResult>;
}
