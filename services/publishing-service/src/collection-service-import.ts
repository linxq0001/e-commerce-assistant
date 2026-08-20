import type { DatabaseSync } from "node:sqlite";
import { importSnapshotPackage } from "./snapshot-package-import.js";
import { PublishingRequestError } from "./target-store.js";

export interface CollectionServiceConnection {
  baseUrl: string;
  token: string;
}

export async function importCollectionSnapshot(
  database: DatabaseSync,
  dataDir: string,
  connection: CollectionServiceConnection | undefined,
  body: unknown,
  idempotencyKey: string,
) {
  if (!connection) {
    throw new PublishingRequestError(
      "collection_service_unavailable",
      "The collection service connection is not configured.",
      409,
    );
  }
  const snapshotId = (body as { snapshotId?: unknown })?.snapshotId;
  if (typeof snapshotId !== "string" || !snapshotId || snapshotId.includes("/")) {
    throw new PublishingRequestError("invalid_request", "Snapshot ID is required.", 400);
  }
  let response: Response;
  try {
    response = await fetch(
      `${connection.baseUrl.replace(/\/$/, "")}/v1/product-snapshots/${encodeURIComponent(snapshotId)}/snapshot-package`,
      { headers: { authorization: `Bearer ${connection.token}` } },
    );
  } catch {
    throw new PublishingRequestError(
      "collection_service_unavailable",
      "The configured collection service could not be reached.",
      409,
    );
  }
  if (!response.ok || !response.headers.get("content-type")?.startsWith("application/zip")) {
    throw new PublishingRequestError(
      "collection_snapshot_unavailable",
      "The configured collection service did not return a snapshot package.",
      409,
    );
  }
  return importSnapshotPackage(
    database,
    dataDir,
    new Uint8Array(await response.arrayBuffer()),
    idempotencyKey,
  );
}
