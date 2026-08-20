import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import { addSqliteColumnIfMissing } from "../src/sqlite-schema.js";
import { redactSensitiveFields } from "../src/sensitive-fields.js";

describe("shared service helpers", () => {
  test("redacts sensitive keys without changing ordinary details", () => {
    expect(redactSensitiveFields({ token: "secret", reason: "timeout" })).toEqual({
      token: "[REDACTED]",
      reason: "timeout",
    });
  });

  test("adds a SQLite column only when it is missing", () => {
    const database = new DatabaseSync(":memory:");
    database.exec("CREATE TABLE records (id TEXT PRIMARY KEY) STRICT;");
    addSqliteColumnIfMissing(database, "records", "result", "TEXT NOT NULL DEFAULT 'ok'");
    addSqliteColumnIfMissing(database, "records", "result", "TEXT NOT NULL DEFAULT 'ok'");
    const columns = database.prepare("PRAGMA table_info(records)").all() as Array<{ name: string }>;
    expect(columns.map(({ name }) => name)).toEqual(["id", "result"]);
    database.close();
  });
});
