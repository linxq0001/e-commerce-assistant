import "server-only";
import { loadServiceStatuses, type ServiceStatuses } from "./service-statuses";

export async function loadConfiguredServiceStatuses(): Promise<ServiceStatuses> {
  return loadServiceStatuses({
    collection: {
      baseUrl: process.env.COLLECTION_SERVICE_URL ?? "http://127.0.0.1:4101",
      token: process.env.COLLECTION_SERVICE_TOKEN ?? "",
    },
    selection: {
      baseUrl: process.env.SELECTION_SERVICE_URL ?? "http://127.0.0.1:4103",
      token: process.env.SELECTION_SERVICE_TOKEN ?? "",
    },
    publishing: {
      baseUrl: process.env.PUBLISHING_SERVICE_URL ?? "http://127.0.0.1:4102",
      token: process.env.PUBLISHING_SERVICE_TOKEN ?? "",
    },
    store: {
      baseUrl: process.env.STORE_SERVICE_URL ?? "http://127.0.0.1:4104",
      token: process.env.STORE_SERVICE_TOKEN ?? "",
    },
    settlement: {
      baseUrl: process.env.SETTLEMENT_SERVICE_URL ?? "http://127.0.0.1:4105",
      token: process.env.SETTLEMENT_SERVICE_TOKEN ?? "",
    },
    maintenance: {
      baseUrl: process.env.MAINTENANCE_SERVICE_URL ?? "http://127.0.0.1:4106",
      token: process.env.MAINTENANCE_SERVICE_TOKEN ?? "",
    },
    logistics: {
      baseUrl: process.env.LOGISTICS_SERVICE_URL ?? "http://127.0.0.1:4107",
      token: process.env.LOGISTICS_SERVICE_TOKEN ?? "",
    },
  });
}
