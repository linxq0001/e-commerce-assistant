export { createLocalService } from "./http-service.js";
export { sendJson, sendProblem } from "./http-service.js";
export {
  parseServicePort,
  runHttpServiceProcess,
  runWorkerProcess,
} from "./process.js";
export { migrateLocalService, openServiceDatabase } from "./service-database.js";
export { inspectImage } from "./image-metadata.js";
export { inspectVideo } from "./video-metadata.js";
export { productMediaDir } from "./media-directory.js";
export { redactSensitiveFields } from "./sensitive-fields.js";
export { addSqliteColumnIfMissing } from "./sqlite-schema.js";
export { createLocalWorker } from "./worker-runtime.js";
export type {
  LocalService,
  LocalServiceDefinition,
  LocalServiceExtension,
  LocalServiceOptions,
  LocalWorker,
  LocalWorkerOptions,
  ServiceProcessOptions,
} from "./types.js";
