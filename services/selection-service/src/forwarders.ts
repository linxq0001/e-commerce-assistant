import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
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

export function migrateForwarders(database: DatabaseSync, now: Date): void {
  database.exec(`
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
    ) STRICT;
    CREATE TABLE IF NOT EXISTS selection_settings (
      settings_id TEXT PRIMARY KEY,
      primary_forwarder_id TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;
  `);
  const timestamp = now.toISOString();
  const existingCount = Number((database.prepare("SELECT COUNT(*) AS total FROM forwarders").get() as { total: number }).total);
  if (existingCount === 0) {
    // 迁移在 API 与 worker 启动时并行执行，因此用固定主键加 INSERT OR IGNORE 保证只建一条。
    database.prepare(`
      INSERT OR IGNORE INTO forwarders (
        forwarder_id, name, international_freight_cny_per_kg, packing_fee_cny,
        operation_fee_cny, last_mile_fee_cny, enabled, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(
      defaultForwarderId,
      defaultForwarderName,
      seedForwarderQuote.internationalFreightCnyPerKg,
      seedForwarderQuote.packingFeeCny,
      seedForwarderQuote.operationFeeCny,
      seedForwarderQuote.lastMileFeeCny,
      timestamp,
      timestamp,
    );
  }
  const settings = database.prepare(
    "SELECT primary_forwarder_id AS primaryForwarderId FROM selection_settings WHERE settings_id = 'default'",
  ).get();
  if (!settings) {
    const first = database.prepare(
      "SELECT forwarder_id AS forwarderId FROM forwarders ORDER BY created_at, forwarder_id LIMIT 1",
    ).get() as { forwarderId: string } | undefined;
    if (first) {
      database.prepare(`
        INSERT OR IGNORE INTO selection_settings (settings_id, primary_forwarder_id, updated_at)
        VALUES ('default', ?, ?)
      `).run(first.forwarderId, timestamp);
    }
  }
}

export function readForwarderDirectory(database: DatabaseSync): ForwarderDirectory {
  const primary = database.prepare(
    "SELECT primary_forwarder_id AS primaryForwarderId FROM selection_settings WHERE settings_id = 'default'",
  ).get() as { primaryForwarderId: string } | undefined;
  const primaryForwarderId = primary?.primaryForwarderId ?? null;
  const rows = database.prepare(`
    SELECT forwarder_id AS forwarderId, name, international_freight_cny_per_kg AS internationalFreightCnyPerKg,
      packing_fee_cny AS packingFeeCny, operation_fee_cny AS operationFeeCny,
      last_mile_fee_cny AS lastMileFeeCny, enabled, created_at AS createdAt, updated_at AS updatedAt
    FROM forwarders ORDER BY created_at, forwarder_id
  `).all() as Array<Omit<ForwarderRecord, "enabled" | "isPrimary"> & { enabled: number }>;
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

export function createForwarder(database: DatabaseSync, body: unknown, now: Date): ForwarderRecord {
  const values = forwarderBody(body);
  const name = requiredName(values.name);
  requireUniqueName(database, name, null);
  const forwarderId = randomUUID();
  const timestamp = now.toISOString();
  database.prepare(`
    INSERT INTO forwarders (
      forwarder_id, name, international_freight_cny_per_kg, packing_fee_cny,
      operation_fee_cny, last_mile_fee_cny, enabled, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
  `).run(
    forwarderId,
    name,
    positiveNumber(values.internationalFreightCnyPerKg, "international freight per kilogram"),
    nonNegativeNumber(values.packingFeeCny, "packing fee"),
    nonNegativeNumber(values.operationFeeCny, "operation fee"),
    nonNegativeNumber(values.lastMileFeeCny, "last mile fee"),
    timestamp,
    timestamp,
  );
  return readForwarderRecord(database, forwarderId)!;
}

export function updateForwarder(database: DatabaseSync, forwarderId: string, body: unknown, now: Date): ForwarderRecord {
  const existing = readForwarderRecord(database, forwarderId);
  if (!existing) throw new SelectionRequestError("not_found", "The forwarder does not exist.", 404);
  const values = forwarderBody(body);
  const name = Object.hasOwn(values, "name") ? requiredName(values.name) : existing.name;
  if (name !== existing.name) requireUniqueName(database, name, forwarderId);
  const enabled = Object.hasOwn(values, "enabled") ? booleanValue(values.enabled) : existing.enabled;
  if (!enabled && existing.isPrimary) {
    throw new SelectionRequestError("invalid_request", "The primary forwarder cannot be disabled.", 400);
  }
  database.prepare(`
    UPDATE forwarders
    SET name = ?, international_freight_cny_per_kg = ?, packing_fee_cny = ?,
      operation_fee_cny = ?, last_mile_fee_cny = ?, enabled = ?, updated_at = ?
    WHERE forwarder_id = ?
  `).run(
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
  );
  return readForwarderRecord(database, forwarderId)!;
}

export function setPrimaryForwarder(database: DatabaseSync, forwarderId: string, now: Date): { primaryForwarderId: string } {
  const forwarder = readForwarderRecord(database, forwarderId);
  if (!forwarder) throw new SelectionRequestError("not_found", "The forwarder does not exist.", 404);
  if (!forwarder.enabled) {
    throw new SelectionRequestError("invalid_request", "Choose an enabled forwarder as the primary forwarder.", 400);
  }
  const updated = database.prepare(
    "UPDATE selection_settings SET primary_forwarder_id = ?, updated_at = ? WHERE settings_id = 'default'",
  ).run(forwarderId, now.toISOString());
  if (!Number(updated.changes)) {
    database.prepare(
      "INSERT OR IGNORE INTO selection_settings (settings_id, primary_forwarder_id, updated_at) VALUES ('default', ?, ?)",
    ).run(forwarderId, now.toISOString());
  }
  return { primaryForwarderId: forwarderId };
}

export function readForwarderRecord(database: DatabaseSync, forwarderId: string): ForwarderRecord | undefined {
  return readForwarderDirectory(database).items.find((item) => item.forwarderId === forwarderId);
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

function requireUniqueName(database: DatabaseSync, name: string, exceptForwarderId: string | null): void {
  const conflict = database.prepare("SELECT forwarder_id AS forwarderId FROM forwarders WHERE name = ?").get(name) as
    { forwarderId: string } | undefined;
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
