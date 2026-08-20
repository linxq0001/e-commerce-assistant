import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import {
  listCollectionOperations,
  migrateOperationLog,
  recordCollectionOperation,
} from "../src/operation-log.js";

describe("collection operation log", () => {
  test("stores service and result while redacting sensitive details", () => {
    const database = new DatabaseSync(":memory:");
    migrateOperationLog(database);
    recordCollectionOperation(database, "collection_failed", "collection_item", "item-1", {
      authorization: "Bearer secret",
      cookieValue: "session-secret",
      reason: "network",
    });

    expect(listCollectionOperations(database)).toEqual([expect.objectContaining({
      service: "collection",
      result: "failed",
      details: {
        authorization: "[REDACTED]",
        cookieValue: "[REDACTED]",
        reason: "network",
      },
    })]);
    database.close();
  });
});
