import fs from "node:fs/promises";
import pg from "pg";

const envText = await fs.readFile("/Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/.env", "utf8");
const env = Object.fromEntries(
  envText.split(/\r?\n/).flatMap((line) => {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (!match) return [];
    let value = match[2] ?? "";
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    return [[match[1], value]];
  }),
);

async function query(connectionString, sql) {
  if (!connectionString) throw new Error("Required database URL is not configured.");
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query("BEGIN READ ONLY");
    const result = await client.query(sql);
    await client.query("COMMIT");
    return result.rows;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}

const settlement = await query(env.SETTLEMENT_SERVICE_DATABASE_URL, `
  SELECT
    (SELECT COUNT(*)::int FROM forwarder_receipts) AS receipt_count,
    (SELECT COUNT(*)::int FROM settlement_imports WHERE kind = 'forwarder_ledger') AS import_count,
    (SELECT MIN(received_on) FROM forwarder_receipts) AS first_received_on,
    (SELECT MAX(received_on) FROM forwarder_receipts) AS last_received_on,
    (SELECT COALESCE(json_agg(item ORDER BY item.forwarder_name), '[]'::json)
       FROM (SELECT forwarder_name, COUNT(*)::int AS rows
             FROM forwarder_receipts GROUP BY forwarder_name) item) AS forwarders
`);

const receiptSample = await query(env.SETTLEMENT_SERVICE_DATABASE_URL, `
  SELECT receipt_id, received_on, internal_order_id, online_order_number, tracking_number,
    forwarder_name, intl_freight_cny, last_mile_cny, operation_fee_cny, packing_cny,
    last_mile_freight_cny, weight_kg
  FROM forwarder_receipts
  ORDER BY received_on, file_name, source_row, receipt_id
  LIMIT 5
`);

const selectionForwarders = await query(env.SELECTION_SERVICE_DATABASE_URL, `
  SELECT forwarder_id, name, international_freight_cny_per_kg, packing_fee_cny,
    operation_fee_cny, last_mile_fee_cny, enabled,
    forwarder_id = (SELECT primary_forwarder_id FROM selection_settings WHERE settings_id = 'default') AS is_primary
  FROM forwarders
  ORDER BY created_at, forwarder_id
`);

console.log(JSON.stringify({ settlement: settlement[0], receiptSample, selectionForwarders }, null, 2));
