import "server-only";
import { loadServiceStatuses, type ServiceStatuses } from "./service-statuses";

export async function loadConfiguredServiceStatuses(): Promise<ServiceStatuses> {
  return loadServiceStatuses({
    collection: {
      baseUrl:
        process.env.COLLECTION_SERVICE_URL ?? "http://127.0.0.1:4101",
      token: process.env.COLLECTION_SERVICE_TOKEN ?? "",
    },
    selection: {
      baseUrl:
        process.env.SELECTION_SERVICE_URL ?? "http://127.0.0.1:4103",
      token: process.env.SELECTION_SERVICE_TOKEN ?? "",
    },
    publishing: {
      baseUrl:
        process.env.PUBLISHING_SERVICE_URL ?? "http://127.0.0.1:4102",
      token: process.env.PUBLISHING_SERVICE_TOKEN ?? "",
    },
  });
}
