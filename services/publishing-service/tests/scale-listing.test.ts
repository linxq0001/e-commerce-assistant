import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { openAsyncServiceDatabase } from "@commerce/service-runtime";
import { close, listen } from "../../../tests/support/http-service.js";
import { publishingServiceDefinition } from "../src/definition.js";
import { createPublishingService } from "../src/service.js";

const resources: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => Promise.all(resources.splice(0).map((item) => item.close())));

describe("publishing list scale", () => {
  test("keeps store-filtered draft and review lists bounded with ten thousand products", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "publishing-scale-"));
    const service = await createPublishingService({ dataDir, token: "publishing-secret" });
    const baseUrl = await listen(service.server);
    resources.push({ close: async () => {
      await close(service.server);
      await service.close();
      await rm(dataDir, { recursive: true, force: true });
    } });
    await seedTenThousandDrafts(dataDir);

    const startedAt = performance.now();
    const drafts = await request(baseUrl, "/v1/drafts?storeId=store-scale&status=ready&limit=100");
    const attempts = await request(
      baseUrl,
      "/v1/publication-attempts?storeId=store-scale&status=platform_processing&limit=100",
    );
    const elapsed = performance.now() - startedAt;

    expect(drafts.status).toBe(200);
    expect((await drafts.json() as { items: unknown[] }).items).toHaveLength(100);
    expect(attempts.status).toBe(200);
    expect((await attempts.json() as { items: unknown[] }).items).toHaveLength(100);
    expect(elapsed).toBeLessThan(2_000);
  });
});

async function seedTenThousandDrafts(dataDir: string): Promise<void> {
  const database = await openAsyncServiceDatabase(publishingServiceDefinition, { dataDir });
  const now = "2026-08-21T00:00:00.000Z";
  try {
    await database.transaction(async (tx) => {
      await tx.execute(`
        INSERT INTO target_stores (store_id, name, platform, connection_status, created_at)
        VALUES ('store-scale', 'Scale store', 'aliexpress-global', 'connected', $1)
      `, [now]);
      await tx.execute(`
        INSERT INTO platform_rule_versions (
          rule_version_id, store_id, category_id, parser_version,
          content_hash, rules_json, fetched_at
        ) VALUES ('rules-scale', 'store-scale', 'necklaces', 'fixture', $1, '{}', $2)
      `, ["0".repeat(64), now]);
      await tx.execute(`
        INSERT INTO placement_tasks (task_id, source_product_id, store_id, category_id, rule_version_id, status, created_at)
        SELECT 'task-' || lpad(g::text, 5, '0'), 'product-' || lpad(g::text, 5, '0'),
          'store-scale', 'necklaces', 'rules-scale', 'drafting', $1
        FROM generate_series(0, 9999) AS g
      `, [now]);
      await tx.execute(`
        INSERT INTO publishing_drafts (draft_id, task_id, status, current_revision_id, created_at)
        SELECT 'draft-' || lpad(g::text, 5, '0'), 'task-' || lpad(g::text, 5, '0'),
          'ready', 'revision-' || lpad(g::text, 5, '0'), $1
        FROM generate_series(0, 9999) AS g
      `, [now]);
      await tx.execute(`
        INSERT INTO draft_revisions (revision_id, draft_id, version, rule_version_id, content_hash, content_json, created_at)
        SELECT 'revision-' || lpad(g::text, 5, '0'), 'draft-' || lpad(g::text, 5, '0'),
          1, 'rules-scale', lpad(to_hex(g), 64, '0'), '{"title":{"value":"x"},"skus":[]}', $1
        FROM generate_series(0, 9999) AS g
      `, [now]);
      await tx.execute(`
        INSERT INTO publication_attempts (attempt_id, draft_id, revision_id, store_id, idempotency_key, request_hash, submission_mode, status, created_at)
        SELECT 'attempt-' || lpad(g::text, 5, '0'), 'draft-' || lpad(g::text, 5, '0'),
          'revision-' || lpad(g::text, 5, '0'), 'store-scale', 'publish-' || lpad(g::text, 5, '0'),
          lpad(to_hex(g), 64, '0'), 'manual', 'platform_processing', $1
        FROM generate_series(0, 9999) AS g
      `, [now]);
    });
  } finally {
    await database.close();
  }
}

function request(baseUrl: string, path: string) {
  return fetch(`${baseUrl}${path}`, {
    headers: { authorization: "Bearer publishing-secret" },
  });
}
