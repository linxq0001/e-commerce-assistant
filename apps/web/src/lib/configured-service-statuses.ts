import "server-only";
import { readApiBaseUrl, readControlPlaneToken } from "./service-client";
import { loadServiceStatuses, type ServiceStatuses } from "./service-statuses";

export async function loadConfiguredServiceStatuses(): Promise<ServiceStatuses> {
  const endpoint = {
    baseUrl: readApiBaseUrl(),
    token: readControlPlaneToken(),
  };
  return loadServiceStatuses({
    collection: endpoint,
    selection: endpoint,
    publishing: endpoint,
    store: endpoint,
    settlement: endpoint,
    maintenance: endpoint,
    logistics: endpoint,
  });
}
