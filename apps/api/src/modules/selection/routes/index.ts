import { Hono } from "hono";
import type { SchemaDatabase } from "../../../db/schema-db.js";
import type { SelectionCollectionPort, SelectionPublishingPort } from "../ports.js";
import { createSelectionForwarderRoutes } from "./forwarders.js";
import { createSelectionProductRoutes } from "./selections.js";

export interface SelectionRoutesOptions {
  database: SchemaDatabase;
  collectionPort: SelectionCollectionPort;
  publishingPort?: SelectionPublishingPort;
  now?: () => Date;
}

export function createSelectionRoutes(options: SelectionRoutesOptions) {
  const now = options.now ?? (() => new Date());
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
    );
}
