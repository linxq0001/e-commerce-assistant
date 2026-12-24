import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  normalizeServiceSchemaName,
  resolvePostgresConnectionConfig,
} from "../src/database-config.js";

const collectionDef = {
  serviceName: "collection-service",
  apiTitle: "Collection Service API",
};

describe("resolvePostgresConnectionConfig", () => {
  test("normalizes microservice names into schema identifiers", () => {
    expect(normalizeServiceSchemaName("collection-service")).toBe("collection");
    expect(normalizeServiceSchemaName("store-service")).toBe("store");
    expect(normalizeServiceSchemaName("my-custom-worker")).toBe("my_custom_worker");
  });

  test("prefers DIRECT_URL over DATABASE_URL in migrate mode and enables service schema isolation", () => {
    const env: NodeJS.ProcessEnv = {
      DATABASE_URL:
        "postgresql://postgres.ref:secret@aws-0-us-west-1.pooler.supabase.com:6543/postgres?pgbouncer=true&sslmode=require",
      DIRECT_URL:
        "postgresql://postgres:secret@db.ref.supabase.co:5432/postgres?sslmode=require",
    };

    const migrateCfg = resolvePostgresConnectionConfig(
      collectionDef,
      { dataDir: "/tmp/collection" },
      env,
      "migrate",
    );
    expect(migrateCfg.sourceEnv).toBe("DIRECT_URL");
    expect(migrateCfg.isTransactionPooler).toBe(false);
    expect(migrateCfg.isSharedDatabaseUrl).toBe(true);
    expect(migrateCfg.schema).toBe("collection");
    expect(migrateCfg.ssl).toEqual({ rejectUnauthorized: false });
    expect(migrateCfg.sanitizedConnectionString).not.toContain("sslmode=require");

    const runtimeCfg = resolvePostgresConnectionConfig(
      collectionDef,
      { dataDir: "/tmp/collection" },
      env,
      "runtime",
    );
    expect(runtimeCfg.sourceEnv).toBe("DATABASE_URL");
    expect(runtimeCfg.isTransactionPooler).toBe(true);
    expect(runtimeCfg.isSessionPooler).toBe(false);
    expect(runtimeCfg.isSharedDatabaseUrl).toBe(true);
    expect(runtimeCfg.schema).toBe("collection");
    expect(runtimeCfg.ssl).toEqual({ rejectUnauthorized: false });
    expect(runtimeCfg.sanitizedConnectionString).not.toContain("pgbouncer=true");
  });

  test("recognizes the Supabase session pooler without treating a local connection as one", () => {
    const options = { dataDir: "/tmp/collection" };
    const DATABASE_URL = "postgresql://postgres.ref:secret@aws-0-us-west-1.pooler.supabase.com:5432/postgres";
    const cfg = resolvePostgresConnectionConfig(collectionDef, options, { DATABASE_URL });
    expect(cfg.isSessionPooler).toBe(true);
    expect(cfg.isTransactionPooler).toBe(false);
    expect(cfg.schema).toBe("collection");
    expect(resolvePostgresConnectionConfig(collectionDef, options, {
      DATABASE_URL: "postgresql://commerce:commerce@127.0.0.1:5432/collection",
    }).isSessionPooler).toBe(false);
  });

  test("preserves per-service *_DATABASE_URL behavior without forced schema isolation", () => {
    const env: NodeJS.ProcessEnv = {
      COLLECTION_SERVICE_DATABASE_URL:
        "postgresql://commerce:commerce@127.0.0.1:5432/collection",
    };

    const cfg = resolvePostgresConnectionConfig(
      collectionDef,
      { dataDir: "/tmp/collection" },
      env,
      "runtime",
    );
    expect(cfg.sourceEnv).toBe("COLLECTION_SERVICE_DATABASE_URL");
    expect(cfg.isTransactionPooler).toBe(false);
    expect(cfg.isSharedDatabaseUrl).toBe(false);
    expect(cfg.schema).toBeUndefined();
    expect(cfg.ssl).toBeUndefined();
  });

  test("respects explicit sslmode=verify-full and custom schema override", () => {
    const env: NodeJS.ProcessEnv = {
      DATABASE_URL:
        "postgresql://postgres:secret@db.ref.supabase.co:5432/postgres?sslmode=verify-full",
      COLLECTION_SERVICE_DATABASE_SCHEMA: "custom_collection",
    };

    const cfg = resolvePostgresConnectionConfig(
      collectionDef,
      { dataDir: "/tmp/collection" },
      env,
      "runtime",
    );
    expect(cfg.schema).toBe("custom_collection");
    expect(cfg.ssl).toEqual({ rejectUnauthorized: true });
    expect(cfg.sanitizedConnectionString).not.toContain("sslmode=verify-full");
  });

  test("loads CA certificate from PGSSLROOTCERT or sslrootcert for verify-ca", () => {
    const dir = mkdtempSync(join(tmpdir(), "pg-ca-test-"));
    const certPath = join(dir, "ca.crt");
    const pem = "-----BEGIN CERTIFICATE-----\nMIIFakeCert\n-----END CERTIFICATE-----\n";
    writeFileSync(certPath, pem, "utf8");
    try {
      const envCfg = resolvePostgresConnectionConfig(
        collectionDef,
        { dataDir: "/tmp/collection" },
        {
          COLLECTION_SERVICE_DATABASE_URL:
            "postgresql://commerce:commerce@43.133.218.253:15432/collection?sslmode=verify-ca",
          PGSSLROOTCERT: certPath,
        },
        "runtime",
      );
      expect(envCfg.ssl).toMatchObject({ rejectUnauthorized: true, ca: pem });
      expect(typeof envCfg.ssl?.checkServerIdentity).toBe("function");
      expect(envCfg.sanitizedConnectionString).not.toContain("sslmode=");

      const urlCfg = resolvePostgresConnectionConfig(
        collectionDef,
        { dataDir: "/tmp/collection" },
        {
          COLLECTION_SERVICE_DATABASE_URL:
            `postgresql://commerce:commerce@43.133.218.253:15432/collection?sslmode=verify-ca&sslrootcert=${encodeURIComponent(certPath)}`,
        },
        "runtime",
      );
      expect(urlCfg.ssl).toMatchObject({ rejectUnauthorized: true, ca: pem });
      expect(typeof urlCfg.ssl?.checkServerIdentity).toBe("function");
      expect(urlCfg.sanitizedConnectionString).not.toContain("sslrootcert=");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects invalid schema identifier characters", () => {
    const env: NodeJS.ProcessEnv = {
      DATABASE_URL: "postgresql://postgres:secret@127.0.0.1:5432/postgres",
      COLLECTION_SERVICE_DATABASE_SCHEMA: "bad-schema;drop",
    };

    expect(() =>
      resolvePostgresConnectionConfig(
        collectionDef,
        { dataDir: "/tmp/collection" },
        env,
        "runtime",
      ),
    ).toThrow("Invalid PostgreSQL schema identifier");
  });
});
