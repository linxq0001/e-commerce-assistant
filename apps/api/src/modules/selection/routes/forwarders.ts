import { Hono, type Context } from "hono";
import type { SchemaDatabase } from "../../../db/schema-db.js";
import { SelectionRequestError } from "../errors.js";
import { setPrimaryForwarderAndSelections, updateForwarderAndSelections } from "../forwarder-changes.js";
import { createForwarder, readForwarderDirectory } from "../forwarders.js";

export interface SelectionForwardersRouteDeps {
  database: SchemaDatabase;
  now: () => Date;
}

async function readJsonBody(c: Context): Promise<unknown> {
  const rawText = (await c.req.text()).trim();
  if (!rawText) return {};
  try {
    return JSON.parse(rawText) as unknown;
  } catch {
    throw new SelectionRequestError("invalid_request", "Provide valid JSON.", 400);
  }
}

export function createSelectionForwarderRoutes(deps: SelectionForwardersRouteDeps) {
  return new Hono()
    .get("/forwarders", async (c) => {
      return c.json(await readForwarderDirectory(deps.database), 200);
    })
    .post("/forwarders", async (c) => {
      const created = await createForwarder(deps.database, await readJsonBody(c), deps.now());
      return c.json(created, 201);
    })
    .patch("/forwarders/:forwarderId", async (c) => {
      const updated = await updateForwarderAndSelections(
        deps.database,
        c.req.param("forwarderId"),
        await readJsonBody(c),
        deps.now(),
      );
      return c.json(updated, 200);
    })
    .put("/primary-forwarder", async (c) => {
      const body = await readJsonBody(c);
      const forwarderId =
        body && typeof body === "object" && !Array.isArray(body)
          ? String((body as { forwarderId?: unknown }).forwarderId ?? "").trim()
          : "";
      if (!forwarderId) {
        throw new SelectionRequestError("invalid_request", "Choose a forwarder to make primary.", 400);
      }
      return c.json(
        await setPrimaryForwarderAndSelections(deps.database, forwarderId, deps.now()),
        200,
      );
    });
}
