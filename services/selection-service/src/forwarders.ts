import { randomUUID } from "node:crypto";
import type { AsyncDatabaseQueryable, AsyncServiceDatabase } from "@commerce/service-runtime";
import { SelectionRequestError } from "./selection-errors.js";

/** 升级时自动建出的货代档案，存量选品记录默认跟随它。 */
export const defaultForwarderId = "forwarder-default";
export const defaultForwarderName = "默认货代";

export interface ForwarderQuote {
  /** 国际物流费，元/公斤。 */
  internationalFreightCnyPerKg: number;
  /** 打包费，元/票。 */
  packingFeeCny: number;
  /** 操作费，元/票。 */
  operationFeeCny: number;
  /** 尾程费，元/票。 */
  lastMileFeeCny: number;
}

export interface ForwarderRecord extends ForwarderQuote {
  forwarderId: string;
  name: string;
  enabled: boolean;
  isPrimary: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ForwarderDirectory {
  items: ForwarderRecord[];
  primaryForwarderId: string | null;
}

/**
 * 升级前的写死报价。操作费填 0，保证没有这一项的历史数字一分不变。
 */
export const seedForwarderQuote: ForwarderQuote = {
  internationalFreightCnyPerKg: 110,
  packingFeeCny: 5,
  operationFeeCny: 0,
  lastMileFeeCny: 42,
};

export async function migrateForwarders(database: AsyncServiceDatabase, now: Date): Promise<void> {
  await database.exec(`
    CREATE TABLE IF NOT EXISTS forwarders (
      forwarder_id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      international_freight_cny_per_kg REAL NOT NULL,
      packing_fee_cny REAL NOT NULL,
      operation_fee_cny REAL NOT NULL,
      last_mile_fee_cny REAL NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS selection_settings (
      settings_id TEXT PRIMARY KEY,
      primary_forwarder_id TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  const timestamp = now.toISOString();
  const existingRow = (await database.queryOne<{ total: number | string }>("SELECT COUNT(*) AS total FROM forwarders"))!;
  const existingCount = Number(existingRow.total);
  if (existingCount === 0) {
    // 迁移在 API 与 worker 启动时并行执行，因此用固定主键加 ON CONFLICT DO NOTHING 保证只建一条。
    await database.execute(
      `
        INSERT INTO forwarders (
          forwarder_id, name, international_freight_cny_per_kg, packing_fee_cny,
          operation_fee_cny, last_mile_fee_cny, enabled, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $8)
        ON CONFLICT(forwarder_id) DO NOTHING
      `,
      [
        defaultForwarderId,
        defaultForwarderName,
        seedForwarderQuote.internationalFreightCnyPerKg,
        seedForwarderQuote.packingFeeCny,
        seedForwarderQuote.operationFeeCny,
        seedForwarderQuote.lastMileFeeCny,
        timestamp,
        timestamp,
      ],
    );
  }
  const settings = await database.queryOne(
    `SELECT primary_forwarder_id AS "primaryForwarderId" FROM selection_settings WHERE settings_id = 'default'`,
  );
  if (!settings) {
    const first = await database.queryOne<{ forwarderId: string }>(
      `SELECT forwarder_id AS "forwarderId" FROM forwarders ORDER BY created_at, forwarder_id LIMIT 1`,
    );
    if (first) {
      await database.execute(
        `
          INSERT INTO selection_settings (settings_id, primary_forwarder_id, updated_at)
          VALUES ('default', $1, $2)
          ON CONFLICT(settings_id) DO NOTHING
        `,
        [first.forwarderId, timestamp],
      );
    }
  }
}

export async function readForwarderDirectory(database: AsyncDatabaseQueryable): Promise<ForwarderDirectory> {
  const primary = await database.queryOne<{ primaryForwarderId: string }>(
    `SELECT primary_forwarder_id AS "primaryForwarderId" FROM selection_settings WHERE settings_id = 'default'`,
  );
  const primaryForwarderId = primary?.primaryForwarderId ?? null;
  const rows = await database.query<Omit<ForwarderRecord, "enabled" | "isPrimary"> & Record<string, unknown> & { enabled: number }>(`
    SELECT forwarder_id AS "forwarderId", name, international_freight_cny_per_kg AS "internationalFreightCnyPerKg",
      packing_fee_cny AS "packingFeeCny", operation_fee_cny AS "operationFeeCny",
      last_mile_fee_cny AS "lastMileFeeCny", enabled, created_at AS "createdAt", updated_at AS "updatedAt"
    FROM forwarders ORDER BY created_at, forwarder_id
  `);
  return {
    primaryForwarderId,
    items: rows.map((row) => ({ ...row, enabled: Boolean(row.enabled), isPrimary: row.forwarderId === primaryForwarderId })),
  };
}

/** 生效货代：指定了就用指定那条（含已停用），否则用主货代。 */
export function resolveEffectiveForwarder(directory: ForwarderDirectory, forwarderId: string | null | undefined): ForwarderRecord | null {
  const wanted = forwarderId ?? directory.primaryForwarderId;
  return directory.items.find((item) => item.forwarderId === wanted)
    ?? directory.items.find((item) => item.isPrimary)
    ?? null;
}

export function enabledForwarders(directory: ForwarderDirectory): ForwarderRecord[] {
  return directory.items.filter((item) => item.enabled);
}

export async function createForwarder(database: AsyncDatabaseQueryable, body: unknown, now: Date): Promise<ForwarderRecord> {
  const values = forwarderBody(body);
  const name = requiredName(values.name);
  await requireUniqueName(database, name, null);
  const forwarderId = randomUUID();
  const timestamp = now.toISOString();
  await database.execute(
    `
      INSERT INTO forwarders (
        forwarder_id, name, international_freight_cny_per_kg, packing_fee_cny,
        operation_fee_cny, last_mile_fee_cny, enabled, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $8)
    `,
    [
      forwarderId,
      name,
      positiveNumber(values.internationalFreightCnyPerKg, "international freight per kilogram"),
      nonNegativeNumber(values.packingFeeCny, "packing fee"),
      nonNegativeNumber(values.operationFeeCny, "operation fee"),
      nonNegativeNumber(values.lastMileFeeCny, "last mile fee"),
      timestamp,
      timestamp,
    ],
  );
  return (await readForwarderRecord(database, forwarderId))!;
}

export async function updateForwarder(database: AsyncDatabaseQueryable, forwarderId: string, body: unknown, now: Date): Promise<ForwarderRecord> {
  const existing = await readForwarderRecord(database, forwarderId);
  if (!existing) throw new SelectionRequestError("not_found", "The forwarder does not exist.", 404);
  const values = forwarderBody(body);
  const name = Object.hasOwn(values, "name") ? requiredName(values.name) : existing.name;
  if (name !== existing.name) await requireUniqueName(database, name, forwarderId);
  const enabled = Object.hasOwn(values, "enabled") ? booleanValue(values.enabled) : existing.enabled;
  if (!enabled && existing.isPrimary) {
    throw new SelectionRequestError("invalid_request", "The primary forwarder cannot be disabled.", 400);
  }
  await database.execute(
    `
      UPDATE forwarders
      SET name = $1, international_freight_cny_per_kg = $2, packing_fee_cny = $3,
        operation_fee_cny = $4, last_mile_fee_cny = $5, enabled = $6, updated_at = $7
      WHERE forwarder_id = $8
    `,
    [
      name,
      Object.hasOwn(values, "internationalFreightCnyPerKg")
        ? positiveNumber(values.internationalFreightCnyPerKg, "international freight per kilogram")
        : existing.internationalFreightCnyPerKg,
      Object.hasOwn(values, "packingFeeCny") ? nonNegativeNumber(values.packingFeeCny, "packing fee") : existing.packingFeeCny,
      Object.hasOwn(values, "operationFeeCny") ? nonNegativeNumber(values.operationFeeCny, "operation fee") : existing.operationFeeCny,
      Object.hasOwn(values, "lastMileFeeCny") ? nonNegativeNumber(values.lastMileFeeCny, "last mile fee") : existing.lastMileFeeCny,
      enabled ? 1 : 0,
      now.toISOString(),
      forwarderId,
    ],
  );
  return (await readForwarderRecord(database, forwarderId))!;
}

export async function setPrimaryForwarder(database: AsyncDatabaseQueryable, forwarderId: string, now: Date): Promise<{ primaryForwarderId: string }> {
  const forwarder = await readForwarderRecord(database, forwarderId);
  if (!forwarder) throw new SelectionRequestError("not_found", "The forwarder does not exist.", 404);
  if (!forwarder.enabled) {
    throw new SelectionRequestError("invalid_request", "Choose an enabled forwarder as the primary forwarder.", 400);
  }
  const timestamp = now.toISOString();
  const updated = await database.execute(
    "UPDATE selection_settings SET primary_forwarder_id = $1, updated_at = $2 WHERE settings_id = 'default'",
    [forwarderId, timestamp],
  );
  if (!updated.rowCount) {
    await database.execute(
      `
        INSERT INTO selection_settings (settings_id, primary_forwarder_id, updated_at)
        VALUES ('default', $1, $2)
        ON CONFLICT(settings_id) DO NOTHING
      `,
      [forwarderId, timestamp],
    );
  }
  return { primaryForwarderId: forwarderId };
}

export async function readForwarderRecord(database: AsyncDatabaseQueryable, forwarderId: string): Promise<ForwarderRecord | undefined> {
  return (await readForwarderDirectory(database)).items.find((item) => item.forwarderId === forwarderId);
}

function forwarderBody(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new SelectionRequestError("invalid_request", "Provide forwarder quote values.", 400);
  }
  return body as Record<string, unknown>;
}

function requiredName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) throw new SelectionRequestError("invalid_request", "Provide a forwarder name.", 400);
  return name;
}

async function requireUniqueName(database: AsyncDatabaseQueryable, name: string, exceptForwarderId: string | null): Promise<void> {
  const conflict = await database.queryOne<{ forwarderId: string }>(
    `SELECT forwarder_id AS "forwarderId" FROM forwarders WHERE name = $1`,
    [name],
  );
  if (conflict && conflict.forwarderId !== exceptForwarderId) {
    throw new SelectionRequestError("conflict", "A forwarder with this name already exists.", 409);
  }
}

function booleanValue(value: unknown): boolean {
  if (typeof value !== "boolean") {
    throw new SelectionRequestError("invalid_request", "Provide the forwarder enabled state as true or false.", 400);
  }
  return value;
}

function positiveNumber(value: unknown, label: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new SelectionRequestError("invalid_request", `Provide a positive ${label}.`, 400);
  return parsed;
}

function nonNegativeNumber(value: unknown, label: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) throw new SelectionRequestError("invalid_request", `Provide a non-negative ${label}.`, 400);
  return parsed;
}
