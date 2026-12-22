import { existsSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";

const rootDir = resolve(import.meta.dirname, "..");
const envFile = resolve(rootDir, ".env");

if (existsSync(envFile) && typeof process.loadEnvFile === "function") {
  process.loadEnvFile(envFile);
}

const directUrl = process.env.DIRECT_URL?.trim();
const poolerUrl = process.env.DATABASE_URL?.trim();

if (!directUrl) {
  console.error("Missing DIRECT_URL in .env or environment (Supabase 5432 direct connection).");
  process.exit(1);
}
if (!poolerUrl) {
  console.error("Missing DATABASE_URL in .env or environment (Supabase 6543 Transaction Pooler).");
  process.exit(1);
}

const schemas = [
  "collection",
  "selection",
  "publishing",
  "store",
  "settlement",
  "maintenance",
  "logistics",
];

function stripPoolerParams(raw) {
  const url = new URL(raw);
  url.searchParams.delete("pgbouncer");
  const sslMode = url.searchParams.get("sslmode")?.trim().toLowerCase();
  if (sslMode === "require" || sslMode === "prefer" || sslMode === "no-verify") {
    url.searchParams.delete("sslmode");
  }
  return url.toString();
}

async function verifyDirect() {
  const pool = new pg.Pool({
    connectionString: stripPoolerParams(directUrl),
    ssl: { rejectUnauthorized: false },
    max: 1,
  });
  try {
    const version = await pool.query("SELECT current_database() AS db, current_user AS usr");
    console.info("1. DIRECT_URL (5432) connected:", version.rows[0]);

    const schemaRows = await pool.query(
      "SELECT schema_name FROM information_schema.schemata WHERE schema_name = ANY($1::text[]) ORDER BY schema_name",
      [schemas],
    );
    const found = schemaRows.rows.map((row) => row.schema_name);
    const missing = schemas.filter((s) => !found.includes(s));
    console.info("   Schemas present:", found.join(", ") || "(none)");
    if (missing.length > 0) {
      console.warn("   Missing schemas (run `npm run migrate:all` first):", missing.join(", "));
    }

    for (const schema of found) {
      const tables = await pool.query(
        "SELECT count(*)::int AS cnt FROM information_schema.tables WHERE table_schema = $1",
        [schema],
      );
      console.info(`   - ${schema}: ${tables.rows[0]?.cnt ?? 0} tables`);
    }
  } finally {
    await pool.end();
  }
}

async function verifyPooler() {
  const pool = new pg.Pool({
    connectionString: stripPoolerParams(poolerUrl),
    ssl: { rejectUnauthorized: false },
    max: 2,
  });
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query('SET LOCAL search_path TO "collection", public');
      const check = await client.query(
        "SELECT current_schema() AS schema, count(*)::int AS jobs FROM persisted_jobs",
      );
      await client.query("COMMIT");
      console.info("2. DATABASE_URL (6543 Pooler) verified:", check.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

await verifyDirect();
await verifyPooler();
console.info("\nSupabase direct + pooler verification succeeded.");
