import { openAsyncServiceDatabase } from "@commerce/service-runtime";
import { publishingServiceDefinition } from "../../src/definition.js";
import { claimDuePublications } from "../../src/publication-lifecycle.js";

const [databaseUrl, owner, nowIso] = process.argv.slice(2);
if (!databaseUrl || !owner || !nowIso) throw new Error("databaseUrl, owner and now are required");

const database = await openAsyncServiceDatabase(
  publishingServiceDefinition,
  { dataDir: ".", databaseUrl },
);
try {
  process.stdout.write(JSON.stringify(await claimDuePublications(database, owner, new Date(nowIso), 2)));
} finally {
  await database.close();
}
