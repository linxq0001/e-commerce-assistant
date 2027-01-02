import { Hono } from "hono";
import type { AppDatabase } from "../../../db/pool.js";
import type { SchemaDatabase } from "../../../db/schema-db.js";
import type {
  SelectionCollectionPort,
  SelectionPublishingPort,
  SelectionStorePort,
  SettlementFeedbackPort,
} from "../ports.js";
import { createAutoSelectionRoutes } from "./auto-selection.js";
import { createSelectionForwarderRoutes } from "./forwarders.js";
import { createRadarRoutes } from "./radar.js";
import { createSelectionProductRoutes } from "./selections.js";

export interface SelectionRoutesOptions {
  database: SchemaDatabase;
  appDb?: AppDatabase;
  collectionPort: SelectionCollectionPort;
  publishingPort?: SelectionPublishingPort;
  storePort?: SelectionStorePort;
  settlementFeedbackPort?: SettlementFeedbackPort;
  radarExecuteInline?: boolean;
  now?: () => Date;
}

export function createSelectionRoutes(options: SelectionRoutesOptions) {
  const now = options.now ?? (() => new Date());
  const autoSelectionRoutes = createAutoSelectionRoutes({
    database: options.database,
    collectionPort: options.collectionPort,
    ...(options.storePort ? { storePort: options.storePort } : {}),
    ...(options.settlementFeedbackPort ? { settlementFeedbackPort: options.settlementFeedbackPort } : {}),
    now,
  });
  return new Hono()
    .route("/", createSelectionForwarderRoutes({ database: options.database, now }))
    .route(
      "/",
      createSelectionProductRoutes({
        database: options.database,
        collectionPort: options.collectionPort,
        ...(options.publishingPort ? { publishingPort: options.publishingPort } : {}),
        now,
      }),
    )
    .route("/auto", autoSelectionRoutes)
    .route("/auto-selection", autoSelectionRoutes)
    .route(
      "/radar",
      createRadarRoutes({
        database: options.database,
        ...(options.appDb ? { appDb: options.appDb } : {}),
        collectionPort: options.collectionPort,
        ...(options.storePort ? { storePort: options.storePort } : {}),
        ...(options.settlementFeedbackPort
          ? { settlementFeedbackPort: options.settlementFeedbackPort }
          : {}),
        ...(options.radarExecuteInline !== undefined
          ? { radarExecuteInline: options.radarExecuteInline }
          : {}),
        now,
      }),
    );
}
