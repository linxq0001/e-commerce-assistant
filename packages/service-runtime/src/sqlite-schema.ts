import type { DatabaseSync } from "node:sqlite";

export function addSqliteColumnIfMissing(
  database: DatabaseSync,
  table: string,
  column: string,
  definition: string,
): void {
  const exists = (database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
    .some(({ name }) => name === column);
  if (!exists) database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
