import { openAsyncServiceDatabase } from "@commerce/service-runtime";
import { describe, expect, test } from "vitest";
import {
  listCollectionOperations,
  migrateOperationLog,
  recordCollectionOperation,
} from "../src/operation-log.js";

describe("collection operation log", () => {
  test("stores service and result while redacting sensitive details", async () => {
    const database = await openAsyncServiceDatabase(
      { serviceName: "collection-op-log-test", apiTitle: "Op Log" },
      { dataDir: "/tmp/collection-op-log-test" },
    );
    await migrateOperationLog(database);
    await recordCollectionOperation(database, "collection_failed", "collection_item", "item-1", {
      authorization: "Bearer secret",
      cookieValue: "session-secret",
      reason: "network",
    });

    expect(await listCollectionOperations(database)).toEqual([expect.objectContaining({
      service: "collection",
      result: "failed",
      details: {
        authorization: "[REDACTED]",
        cookieValue: "[REDACTED]",
        reason: "network",
      },
    })]);
    await database.close();
  });
});
