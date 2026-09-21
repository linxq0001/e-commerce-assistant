import { describe, expect, test } from "vitest";
import { normalizeSql } from "../src/service-database.js";

describe("SQLite to PostgreSQL statement translation", () => {
  // PostgreSQL 的 JOIN 必须有 ON/USING，SQLite 允许 `JOIN json_each(...)` 直接跟 WHERE。
  test("rewrites a condition-less json_each join into a cross join", () => {
    const translated = normalizeSql(`
      SELECT 1 FROM publishing_drafts other_draft
      JOIN placement_tasks other_task ON other_task.task_id = other_draft.task_id
      JOIN json_each(revision.content_json, '$.skus') sku
      WHERE other_task.store_id = ?
    `, true);

    expect(translated).toContain(
      "CROSS JOIN jsonb_array_elements((revision.content_json::jsonb) -> 'skus') AS sku(value)",
    );
    expect(translated).not.toContain("JOIN json_each");
    expect(translated).toContain("WHERE other_task.store_id = $1");
  });

  test("keeps a from-clause json_each alias working without a join keyword", () => {
    const translated = normalizeSql(
      "SELECT 1 FROM json_each(quality_issues_json) issue WHERE issue.value = ?", true,
    );

    expect(translated).toBe(
      "SELECT 1 FROM jsonb_array_elements(quality_issues_json::jsonb) AS issue(value)"
      + " WHERE issue.value = $1",
    );
  });

  test("translates the other SQLite-only constructs the services rely on", () => {
    expect(normalizeSql("CREATE TABLE records (value TEXT NOT NULL) STRICT;"))
      .toBe("CREATE TABLE records (value TEXT NOT NULL)");
    expect(normalizeSql("BEGIN IMMEDIATE;")).toBe("BEGIN");
    expect(normalizeSql("SELECT rowid FROM records")).toBe("SELECT ctid FROM records");
    expect(normalizeSql("SELECT value FROM records WHERE rowid = ? ORDER BY rowid", true))
      .toBe("SELECT value FROM records WHERE ctid = $1 ORDER BY ctid");
  });
});
