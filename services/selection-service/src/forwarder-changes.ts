import type { AsyncDatabaseQueryable, AsyncServiceDatabase } from "@commerce/service-runtime";
import { setPrimaryForwarder, updateForwarder } from "./forwarders.js";
import { recalculateStoredSelections } from "./product-selection.js";

async function changeForwarder<T>(
  database: AsyncServiceDatabase,
  change: (tx: AsyncDatabaseQueryable) => Promise<T>,
): Promise<T> {
  return await database.transaction(async (tx) => {
    const result = await change(tx);
    await recalculateStoredSelections(tx);
    return result;
  });
}

export async function updateForwarderAndSelections(
  database: AsyncServiceDatabase,
  forwarderId: string,
  body: unknown,
  now: Date,
) {
  return await changeForwarder(database, (tx) => updateForwarder(tx, forwarderId, body, now));
}

export async function setPrimaryForwarderAndSelections(
  database: AsyncServiceDatabase,
  forwarderId: string,
  now: Date,
) {
  return await changeForwarder(database, (tx) => setPrimaryForwarder(tx, forwarderId, now));
}
