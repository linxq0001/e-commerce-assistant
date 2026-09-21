import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import pg from "pg";

const { Client } = pg;
const services = [
  {
    name: "collection",
    source: resolve(process.env.COLLECTION_DATA_DIR ?? "data/collection-service-v2", "collection-service.sqlite"),
    url: process.env.COLLECTION_SERVICE_DATABASE_URL ?? "postgresql://commerce:commerce@127.0.0.1:5432/collection",
  },
  {
    name: "selection",
    source: resolve(process.env.SELECTION_DATA_DIR ?? "data/selection-service", "selection-service.sqlite"),
    url: process.env.SELECTION_SERVICE_DATABASE_URL ?? "postgresql://commerce:commerce@127.0.0.1:5432/selection",
  },
  {
    name: "publishing",
    source: resolve(process.env.PUBLISHING_DATA_DIR ?? "data/publishing-service", "publishing-service.sqlite"),
    url: process.env.PUBLISHING_SERVICE_DATABASE_URL ?? "postgresql://commerce:commerce@127.0.0.1:5432/publishing",
  },
  {
    name: "store",
    source: resolve(process.env.STORE_DATA_DIR ?? "data/store-service", "store-service.sqlite"),
    url: process.env.STORE_SERVICE_DATABASE_URL ?? "postgresql://commerce:commerce@127.0.0.1:5432/store",
  },
];

for (const service of services) {
  if (!existsSync(service.source)) {
    console.info(JSON.stringify({ event: "sqlite_source_missing", service: service.name, source: service.source }));
    continue;
  }
  await migrateService(service);
}

async function migrateService(service) {
  const source = new DatabaseSync(service.source, { readOnly: true });
  const integrity = source.prepare("PRAGMA integrity_check").get();
  if (integrity?.integrity_check !== "ok") {
    source.close();
    throw new Error(`${service.name} SQLite integrity check failed: ${integrity?.integrity_check ?? "unknown"}`);
  }
  const target = new Client({ connectionString: service.url });
  await target.connect();
  try {
    const tables = source.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
        AND name NOT IN ('schema_migrations', 'worker_state')
      ORDER BY name
    `).all().map(({ name }) => name);
    const orderedTables = orderByDependencies(source, tables);
    const targetTables = new Set((await target.query(`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    `)).rows.map(({ table_name }) => table_name));
    const seededTables = new Set(service.name === "collection"
      ? ["collection_connections"]
      : service.name === "store" ? ["browser_settings"] : []);
    for (const table of orderedTables) {
      if (!targetTables.has(table)) throw new Error(`${service.name}: target table ${table} is missing; run schema migrations first.`);
      const count = Number((await target.query(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(table)}`)).rows[0].count);
      const seeded = seededTables.has(table);
      if (count > 0 && !seeded) {
        throw new Error(`${service.name}: target table ${table} is not empty; refusing to merge data.`);
      }
    }

    await target.query("BEGIN");
    try {
      let importedRows = 0;
      for (const table of orderedTables) {
        if (seededTables.has(table)) await target.query(`DELETE FROM ${quoteIdentifier(table)}`);
        const sourceColumns = source.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all().map(({ name }) => name);
        const targetColumns = new Set((await target.query(`
          SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = $1
        `, [table])).rows.map(({ column_name }) => column_name));
        const columns = sourceColumns.filter((column) => targetColumns.has(column));
        const rows = source.prepare(`SELECT * FROM ${quoteIdentifier(table)}`).all();
        for (const row of rows) {
          const placeholders = columns.map((_, index) => `$${index + 1}`).join(", ");
          await target.query(
            `INSERT INTO ${quoteIdentifier(table)} (${columns.map(quoteIdentifier).join(", ")}) VALUES (${placeholders})`,
            columns.map((column) => row[column]),
          );
        }
        const importedCount = Number((await target.query(
          `SELECT COUNT(*) AS count FROM ${quoteIdentifier(table)}`,
        )).rows[0].count);
        if (importedCount !== rows.length) {
          throw new Error(`${service.name}: row-count verification failed for ${table}.`);
        }
        importedRows += rows.length;
      }
      await target.query("COMMIT");
      console.info(JSON.stringify({ event: "sqlite_data_imported", service: service.name, tables: orderedTables.length, rows: importedRows }));
    } catch (error) {
      await target.query("ROLLBACK");
      throw error;
    }
  } finally {
    source.close();
    await target.end();
  }
}

function orderByDependencies(database, tables) {
  const tableSet = new Set(tables);
  const dependencies = new Map(tables.map((table) => [
    table,
    new Set(database.prepare(`PRAGMA foreign_key_list(${quoteIdentifier(table)})`).all()
      .map(({ table: parent }) => parent)
      .filter((parent) => tableSet.has(parent))),
  ]));
  const ordered = [];
  while (ordered.length < tables.length) {
    const ready = tables.filter((table) => !ordered.includes(table) &&
      [...dependencies.get(table)].every((parent) => ordered.includes(parent)));
    if (!ready.length) throw new Error("SQLite schema contains a circular foreign-key dependency.");
    ordered.push(...ready);
  }
  return ordered;
}

function quoteIdentifier(identifier) {
  return `"${String(identifier).replaceAll('"', '""')}"`;
}
