import { createLocalService, type LocalService, type LocalServiceOptions } from "@commerce/service-runtime";
import { maintenanceServiceDefinition } from "./definition.js";
import { createMaintenanceServiceExtension } from "./maintenance-routes.js";
import { createStoreMaintenanceGateway, type StoreServiceConnection } from "./store-service-client.js";
import type { StoreMaintenanceGateway } from "./maintenance-types.js";

export interface MaintenanceServiceOptions extends LocalServiceOptions {
  storeGateway: StoreMaintenanceGateway | StoreServiceConnection;
  now?: () => Date;
}

export { type StoreMaintenanceGateway } from "./maintenance-types.js";

export function createMaintenanceService(options: MaintenanceServiceOptions): LocalService {
  const gateway = "listOnlineProducts" in options.storeGateway
    ? options.storeGateway
    : createStoreMaintenanceGateway(options.storeGateway);
  return createLocalService(
    maintenanceServiceDefinition,
    options,
    createMaintenanceServiceExtension({ gateway, now: options.now ?? (() => new Date()) }),
  );
}
