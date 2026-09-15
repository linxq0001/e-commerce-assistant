import { openServiceDatabase } from "@commerce/service-runtime";
import { publishingServiceDefinition } from "../../src/definition.js";
import { claimDuePublications } from "../../src/publication-lifecycle.js";

const [databaseUrl, owner, nowIso] = process.argv.slice(2);
if (!databaseUrl || !owner || !nowIso) throw new Error("databaseUrl, owner and now are required");

const database = openServiceDatabase(
  publishingServiceDefinition,
  { dataDir: ".", databaseUrl },
);
try {
  process.stdout.write(JSON.stringify(claimDuePublications(database, owner, new Date(nowIso), 2)));
} finally {
  database.close();
}
