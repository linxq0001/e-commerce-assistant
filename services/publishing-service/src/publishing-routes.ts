import type { LocalServiceExtension } from "@commerce/service-runtime";
import { migrateSnapshotImports } from "./snapshot-package-import.js";
import { migrateTargetStores } from "./target-store.js";
import { migratePublishingWorkflow } from "./publishing-migrations.js";
import { migratePublicationLifecycle } from "./publication-lifecycle.js";
import { migratePublishingAi } from "./publishing-ai.js";
import { migratePublishingOperationLog } from "./publishing-operation-log.js";
import { extendPublishingOpenApi } from "./publishing-openapi.js";
import { handlePublishingAdmin } from "./publishing-admin-http.js";
import { handlePublishingDrafts } from "./publishing-draft-http.js";
import { handlePublishingImports } from "./publishing-import-http.js";
import { handlePublications } from "./publication-http.js";
import type { PublishingRouteDependencies } from "./publishing-http.js";

const routeHandlers = [
  handlePublishingImports,
  handlePublishingAdmin,
  handlePublishingDrafts,
  handlePublications,
];

export function createPublishingServiceExtension(
  dependencies: PublishingRouteDependencies,
): LocalServiceExtension {
  return {
    migrateDatabase: (database) => {
      migrateSnapshotImports(database);
      migrateTargetStores(database);
      migratePublishingWorkflow(database);
      migratePublicationLifecycle(database);
      migratePublishingAi(database);
      migratePublishingOperationLog(database);
    },
    extendOpenApi: extendPublishingOpenApi,
    handleRequest: async (request, response, database) => {
      const context = {
        request,
        response,
        database,
        dependencies,
        url: new URL(request.url ?? "/", "http://publishing-service.local"),
      };
      for (const handler of routeHandlers) {
        if (await handler(context)) return true;
      }
      return false;
    },
  };
}
