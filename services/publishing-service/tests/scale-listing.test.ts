import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { openServiceDatabase } from "@commerce/service-runtime";
import { close, listen } from "../../../tests/support/http-service.js";
import { publishingServiceDefinition } from "../src/definition.js";
import { createPublishingService } from "../src/service.js";

const resources: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => Promise.all(resources.splice(0).map((item) => item.close())));

describe("publishing list scale", () => {
  test("keeps store-filtered draft and review lists bounded with ten thousand products", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "publishing-scale-"));
    const service = createPublishingService({ dataDir, token: "publishing-secret" });
    const baseUrl = await listen(service.server);
    resources.push({ close: async () => {
      await close(service.server);
      service.close();
      await rm(dataDir, { recursive: true, force: true });
    } });
    seedTenThousandDrafts(dataDir);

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

function seedTenThousandDrafts(dataDir: string): void {
  const database = openServiceDatabase(publishingServiceDefinition, { dataDir });
  const now = "2026-08-21T00:00:00.000Z";
  database.exec("BEGIN IMMEDIATE;");
  try {
    database.prepare(`
      INSERT INTO target_stores (store_id, name, platform, connection_status, created_at)
      VALUES ('store-scale', 'Scale store', 'aliexpress-global', 'connected', ?)
    `).run(now);
    database.prepare(`
      INSERT INTO platform_rule_versions (
        rule_version_id, store_id, category_id, parser_version,
        content_hash, rules_json, fetched_at
      ) VALUES ('rules-scale', 'store-scale', 'necklaces', 'fixture', ?, '{}', ?)
    `).run("0".repeat(64), now);
    const product = database.prepare(`
      INSERT INTO imported_products (
        imported_product_id, package_id, package_sha256, source_platform,
        source_product_id, schema_version, snapshot_json, assets_json,
        storage_directory, imported_at
      ) VALUES (?, ?, ?, '1688', ?, '1.0.0', '{}', '[]', ?, ?)
    `);
    const task = database.prepare(`
      INSERT INTO placement_tasks (
        task_id, imported_product_id, store_id, category_id,
        rule_version_id, status, created_at
      ) VALUES (?, ?, 'store-scale', 'necklaces', 'rules-scale', 'drafting', ?)
    `);
    const draft = database.prepare(`
      INSERT INTO publishing_drafts (
        draft_id, task_id, status, current_revision_id, created_at
      ) VALUES (?, ?, 'ready', ?, ?)
    `);
    const revision = database.prepare(`
      INSERT INTO draft_revisions (
        revision_id, draft_id, version, rule_version_id,
        content_hash, content_json, created_at
      ) VALUES (?, ?, 1, 'rules-scale', ?, '{"title":{"value":"x"},"skus":[]}', ?)
    `);
    const attempt = database.prepare(`
      INSERT INTO publication_attempts (
        attempt_id, draft_id, revision_id, store_id, idempotency_key,
        request_hash, submission_mode, status, created_at
      ) VALUES (?, ?, ?, 'store-scale', ?, ?, 'manual', 'platform_processing', ?)
    `);
    for (let index = 0; index < 10_000; index += 1) {
      const suffix = String(index).padStart(5, "0");
      const importedProductId = `product-${suffix}`;
      const taskId = `task-${suffix}`;
      const draftId = `draft-${suffix}`;
      const revisionId = `revision-${suffix}`;
      const hash = index.toString(16).padStart(64, "0");
      product.run(importedProductId, `package-${suffix}`, hash, `source-${suffix}`, `storage-${suffix}`, now);
      task.run(taskId, importedProductId, now);
      draft.run(draftId, taskId, revisionId, now);
      revision.run(revisionId, draftId, hash, now);
      attempt.run(`attempt-${suffix}`, draftId, revisionId, `publish-${suffix}`, hash, now);
    }
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  } finally {
    database.close();
  }
}

function request(baseUrl: string, path: string) {
  return fetch(`${baseUrl}${path}`, {
    headers: { authorization: "Bearer publishing-secret" },
  });
}
