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
  });

  test("reuses session-level search_path across single-statement queries and isolates transactions", async () => {
    const maintenanceDb = createSchemaDatabase(dbHandle.ctx.pool, "maintenance");
    const settlementDb = createSchemaDatabase(dbHandle.ctx.pool, "settlement");

    const queries: string[] = [];
    const origConnect = dbHandle.ctx.pool.connect.bind(dbHandle.ctx.pool);
    const connectSpy = async () => {
      const client = await origConnect();
      const origQuery = client.query.bind(client);
      const wrapped = ((...args: Parameters<typeof origQuery>) => {
        const text = typeof args[0] === "string" ? args[0] : (args[0] as { text?: string })?.text ?? "";
        queries.push(text.trim().split(/\s+/)[0]?.toUpperCase() ?? "");
        return origQuery(...args);
      }) as typeof client.query;
      client.query = wrapped;
      return client;
    };

    const singlePool = { connect: connectSpy } as unknown as typeof dbHandle.ctx.pool;
    const singleMaint = createSchemaDatabase(singlePool, "maintenance");
    await singleMaint.query(`SELECT 1`);
    await singleMaint.query(`SELECT 1`);
    // First query sets search_path once + SELECT; second query sends SELECT only (no BEGIN/SET LOCAL/COMMIT).
    expect(queries.filter((q) => q === "BEGIN").length).toBe(0);
    expect(queries.filter((q) => q === "COMMIT").length).toBe(0);

    // Transaction rollback must not throw or leak uncommitted writes.
    await expect(
      maintenanceDb.transaction(async (tx) => {
        await tx.execute(`INSERT INTO items (id, source) VALUES ('tx-rollback', 'maintenance')`);
        throw new Error("force rollback");
      }),
    ).rejects.toThrow("force rollback");

    const rolledBack = await maintenanceDb.queryOne(
      `SELECT id FROM items WHERE id = 'tx-rollback'`,
    );
    expect(rolledBack).toBeUndefined();

    // Settlement schema remains cleanly isolated after maintenance rollback.
    const settleRows = await settlementDb.query<{ source: string }>(`SELECT source FROM items`);
    expect(settleRows).toEqual([{ source: "settlement" }]);
  });
});
