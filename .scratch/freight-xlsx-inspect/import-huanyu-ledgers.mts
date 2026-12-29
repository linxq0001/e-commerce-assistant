import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { openServiceDatabase } from "@commerce/service-runtime";
import { settlementServiceDefinition } from "../../services/settlement-service/src/definition.js";
import { parseForwarderLedgerRows, requireForwarderLedger } from "../../services/settlement-service/src/forwarder-ledger.js";
import {
  contentDigest,
  importForwarderReceipts,
  migrateSettlement,
} from "../../services/settlement-service/src/settlement-store.js";
import { readFirstWorksheetRows } from "../../services/settlement-service/src/xlsx.js";

const envText = readFileSync(new URL("../../.env", import.meta.url), "utf8");
for (const line of envText.split(/\r?\n/)) {
  const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
  if (!match) continue;
  let value = match[2] ?? "";
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1);
  }
  process.env[match[1]] = value;
}

const database = openServiceDatabase(
  settlementServiceDefinition,
  { dataDir: new URL("./data", import.meta.url).pathname },
  migrateSettlement,
);

try {
  const results = process.argv.slice(2).map((filePath) => {
    const fileName = basename(filePath);
    const bytes = readFileSync(filePath);
    const parsed = requireForwarderLedger(
      parseForwarderLedgerRows(readFirstWorksheetRows(bytes), fileName, new Date().getFullYear()),
    );
    const recorded = importForwarderReceipts(
      database,
      parsed.receipts,
      fileName,
      parsed.receivedLabel,
      contentDigest(bytes, `${parsed.forwarderCode}:${parsed.receivedLabel}`),
      new Date(),
    );
    const totalCny = parsed.receipts.reduce(
      (sum, receipt) => sum + receipt.intlFreightCny + receipt.lastMileCny
        + receipt.operationFeeCny + receipt.packingCny,
      0,
    );
    return {
      fileName,
      receivedLabel: parsed.receivedLabel,
      rowCount: parsed.receipts.length,
      idempotent: recorded.idempotent,
      totalCny: Math.round((totalCny + Number.EPSILON) * 10_000) / 10_000,
    };
  });
  console.log(JSON.stringify(results, null, 2));
} finally {
  database.close();
}
