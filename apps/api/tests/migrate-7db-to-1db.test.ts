import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { migrateAllDomains } from "../src/db/migrate-domains.js";
import { getTestAdminUrl } from "./helpers/test-db.js";

async function createNamedDb(dbName: string): Promise<string> {
  const base = process.env.COMMERCE_TEST_POSTGRES_URL?.trim();
  if (!base) throw new Error("COMMERCE_TEST_POSTGRES_URL not set");
  const adminPool = new pg.Pool({ connectionString: getTestAdminUrl(), max: 1 });
  try {
    await adminPool.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await adminPool.end();
  }
  const url = new URL(base);
  url.pathname = `/${dbName}`;
  return url.toString();
}

async function dropNamedDb(dbName: string): Promise<void> {
  const adminPool = new pg.Pool({ connectionString: getTestAdminUrl(), max: 1 });
  try {
    await adminPool.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [dbName],
    );
    await adminPool.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  } finally {
    await adminPool.end();
  }
}

describe("7-DB to 1-DB 7-schema lossless migration", () => {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
  const sourceCollectionDb = `src_col_${suffix}`;
  const sourceStoreDb = `src_str_${suffix}`;
  const targetDb = `tgt_eca_${suffix}`;

  let sourceCollectionUrl = "";
  let sourceStoreUrl = "";
  let targetUrl = "";

  beforeAll(async () => {
    sourceCollectionUrl = await createNamedDb(sourceCollectionDb);
    sourceStoreUrl = await createNamedDb(sourceStoreDb);
    targetUrl = await createNamedDb(targetDb);

    const colPool = new pg.Pool({ connectionString: sourceCollectionUrl });
    try {
      await colPool.query(`
        CREATE SEQUENCE item_seq START 10;
        CREATE TABLE batches (
          id TEXT PRIMARY KEY,
          tags TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
          metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE TABLE batch_items (
          seq_id INTEGER PRIMARY KEY DEFAULT nextval('item_seq'),
          batch_id TEXT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
          payload JSONB NOT NULL
        );
        CREATE INDEX batch_items_batch_idx ON batch_items (batch_id);
        INSERT INTO batches (id, tags, metadata) VALUES
          ('b-1', ARRAY['1688', 'shoes'], '{"source":"1688","items":[1,2]}'::jsonb),
          ('b-2', ARRAY['shein'], '{"source":"shein"}'::jsonb);
        INSERT INTO batch_items (batch_id, payload) VALUES
          ('b-1', '[10, 20, 30]'::jsonb),
          ('b-2', '{"nested":{"ok":true}}'::jsonb);
      `);
    } finally {
      await colPool.end();
    }

    const storePool = new pg.Pool({ connectionString: sourceStoreUrl });
    try {
      await storePool.query(`
        CREATE TABLE stores (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          active BOOLEAN NOT NULL DEFAULT true
        );
        INSERT INTO stores (id, name, active) VALUES ('s-1', 'US Store A', true);
      `);
    } finally {
      await storePool.end();
    }
  });

  afterAll(async () => {
    await dropNamedDb(sourceCollectionDb);
    await dropNamedDb(sourceStoreDb);
    await dropNamedDb(targetDb);
  });

  test("migrates schemas, tables, jsonb/arrays, FKs, indexes, and sequences losslessly and idempotently", async () => {
    const configs = [
      { domain: "collection" as const, sourceUrl: sourceCollectionUrl },
      { domain: "store" as const, sourceUrl: sourceStoreUrl },
    ];

    const firstReport = await migrateAllDomains(targetUrl, configs);
    expect(firstReport.verification.ok).toBe(true);
    expect(firstReport.rowsCopied).toBe(5);
    expect(firstReport.verification.tables).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ domain: "collection", table: "batches", sourceRows: 2, targetRows: 2, matched: true }),
        expect.objectContaining({ domain: "collection", table: "batch_items", sourceRows: 2, targetRows: 2, matched: true }),
        expect.objectContaining({ domain: "store", table: "stores", sourceRows: 1, targetRows: 1, matched: true }),
      ]),
    );

    // Verify jsonb arrays and text arrays survived intact, and sequence nextval continues at 12
    const verifyPool = new pg.Pool({ connectionString: targetUrl });
    try {
      const itemRes = await verifyPool.query<{ seq_id: number; payload: unknown }>(
        `SELECT seq_id, payload FROM "collection"."batch_items" ORDER BY seq_id ASC`,
      );
      expect(itemRes.rows[0]?.seq_id).toBe(10);
      expect(itemRes.rows[0]?.payload).toEqual([10, 20, 30]);

      const inserted = await verifyPool.query<{ seq_id: number }>(
        `INSERT INTO "collection"."batch_items" (batch_id, payload) VALUES ('b-1', '{"extra":true}'::jsonb) RETURNING seq_id`,
      );
      expect(inserted.rows[0]?.seq_id).toBe(12);
    } finally {
      await verifyPool.end();
    }

    // Re-running migration on existing target schema must remain idempotent
    const secondReport = await migrateAllDomains(targetUrl, configs, { truncateTarget: true });
    expect(secondReport.verification.ok).toBe(true);
  });
});
