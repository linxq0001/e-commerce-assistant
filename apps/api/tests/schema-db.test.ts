import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createSchemaDatabase } from "../src/db/schema-db.js";
import { createIsolatedTestDatabase } from "./helpers/test-db.js";

describe("createSchemaDatabase", () => {
  let dbHandle: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;

  beforeAll(async () => {
    dbHandle = await createIsolatedTestDatabase("eca_schema_db_test");
  });

  afterAll(async () => {
    await dbHandle?.cleanup();
  });

  test("isolates identical table names across schemas on a single shared pool without leaking search_path", async () => {
    const maintenanceDb = createSchemaDatabase(dbHandle.ctx.pool, "maintenance");
    const settlementDb = createSchemaDatabase(dbHandle.ctx.pool, "settlement");

    await Promise.all([
      maintenanceDb.exec(`CREATE TABLE items (id TEXT PRIMARY KEY, source TEXT NOT NULL)`),
      settlementDb.exec(`CREATE TABLE items (id TEXT PRIMARY KEY, source TEXT NOT NULL)`),
    ]);

    await Promise.all([
      maintenanceDb.execute(`INSERT INTO items (id, source) VALUES ('1', 'maintenance')`),
      settlementDb.execute(`INSERT INTO items (id, source) VALUES ('1', 'settlement')`),
    ]);

    const [maintRows, settleRows] = await Promise.all([
      maintenanceDb.query<{ source: string }>(`SELECT source FROM items`),
      settlementDb.query<{ source: string }>(`SELECT source FROM items`),
    ]);

    expect(maintRows).toEqual([{ source: "maintenance" }]);
    expect(settleRows).toEqual([{ source: "settlement" }]);

    // Verify search_path on raw pool connections stays default ("$user", public)
    const pathRes = await dbHandle.ctx.pool.query<{ search_path: string }>(
      `SHOW search_path`,
    );
    expect(pathRes.rows[0]?.search_path).not.toContain("maintenance");
    expect(pathRes.rows[0]?.search_path).not.toContain("settlement");
  });
});
