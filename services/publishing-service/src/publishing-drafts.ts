import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { PublishingRequestError } from "./target-store.js";
import { hashJson } from "./json-hash.js";
import {
  enforceSubmittedSkuLock,
  evaluateDraftStatus,
  prepareDraftContent,
} from "./publishing-draft-readiness.js";

export function getDraft(database: DatabaseSync, draftId: string) {
  const row = database.prepare(`
    SELECT d.draft_id AS draftId, d.status, t.store_id AS storeId,
      t.imported_product_id AS importedProductId, t.category_id AS categoryId,
      r.version, r.content_hash AS contentHash, r.content_json AS contentJson,
      r.rule_version_id AS ruleVersionId, r.created_at AS revisionCreatedAt
    FROM publishing_drafts d
    JOIN placement_tasks t ON t.task_id = d.task_id
    JOIN draft_revisions r ON r.revision_id = d.current_revision_id
    WHERE d.draft_id = ?
  `).get(draftId) as Record<string, unknown> | undefined;
  if (!row) throw new PublishingRequestError("not_found", "The publishing draft does not exist.", 404);
  return {
    draftId: row.draftId,
    storeId: row.storeId,
    importedProductId: row.importedProductId,
    categoryId: row.categoryId,
    status: row.status,
    revision: {
      version: row.version,
      contentHash: row.contentHash,
      ruleVersionId: row.ruleVersionId,
      createdAt: row.revisionCreatedAt,
      content: JSON.parse(row.contentJson as string),
    },
  };
}

export function listDrafts(
  database: DatabaseSync,
  filters: {
    storeId?: string | null;
    status?: string | null;
    categoryId?: string | null;
    issue?: string | null;
    limit?: number;
  },
) {
  const clauses: string[] = [];
  const values: Array<string | number> = [];
  if (filters.storeId) { clauses.push("t.store_id = ?"); values.push(filters.storeId); }
  if (filters.status) { clauses.push("d.status = ?"); values.push(filters.status); }
  if (filters.categoryId) { clauses.push("t.category_id = ?"); values.push(filters.categoryId); }
  if (filters.issue === "rule_changed") clauses.push(`r.rule_version_id <> (
    SELECT latest.rule_version_id FROM platform_rule_versions latest
    WHERE latest.store_id = t.store_id AND latest.category_id = t.category_id
    ORDER BY latest.fetched_at DESC, latest.rowid DESC LIMIT 1
  )`);
  if (filters.issue === "source_replaced") clauses.push("d.status = 'source_replaced'");
  if (filters.issue === "needs_input") clauses.push("d.status = 'needs_input'");
  const requestedLimit = filters.limit ?? 100;
  values.push(Number.isFinite(requestedLimit)
    ? Math.min(500, Math.max(1, requestedLimit))
    : 100);
  const rows = database.prepare(`
    SELECT d.draft_id AS draftId, d.status, t.store_id AS storeId,
      t.imported_product_id AS importedProductId, t.category_id AS categoryId,
      r.version, r.content_hash AS contentHash, r.content_json AS contentJson,
      r.rule_version_id AS currentRuleVersionId,
      suggestion.suggestion_id AS suggestionId,
      suggestion.suggestion_json AS suggestionJson,
      d.created_at AS createdAt
    FROM publishing_drafts d
    JOIN placement_tasks t ON t.task_id = d.task_id
    JOIN draft_revisions r ON r.revision_id = d.current_revision_id
    LEFT JOIN ai_suggestions suggestion ON suggestion.suggestion_id = (
      SELECT candidate.suggestion_id FROM ai_suggestions candidate
      WHERE candidate.draft_id = d.draft_id AND candidate.status = 'pending'
      ORDER BY candidate.created_at DESC, candidate.rowid DESC LIMIT 1
    )
    ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
    ORDER BY d.created_at DESC, d.rowid DESC LIMIT ?
  `).all(...values) as Array<Record<string, unknown>>;
  const revisionHistory = database.prepare(`
    SELECT version, content_hash AS contentHash, content_json AS contentJson,
      rule_version_id AS ruleVersionId, created_at AS createdAt
    FROM draft_revisions WHERE draft_id = ? ORDER BY version DESC LIMIT 10
  `);
  const latestRules = database.prepare(`
    SELECT rule_version_id AS ruleVersionId, rules_json AS rulesJson
    FROM platform_rule_versions WHERE store_id = ? AND category_id = ?
    ORDER BY fetched_at DESC, rowid DESC LIMIT 1
  `);
  return rows.map(({ contentJson, suggestionJson, suggestionId, ...row }) => ({
    ...row,
    ...enrichContentWithCurrentRules(
      JSON.parse(String(contentJson)) as Record<string, unknown>,
      latestRules.get(String(row.storeId), String(row.categoryId)) as
        | { ruleVersionId: string; rulesJson: string }
        | undefined,
      String(row.currentRuleVersionId),
    ),
    suggestions: suggestionId ? [{
      suggestionId,
      suggestion: JSON.parse(String(suggestionJson)),
    }] : [],
    revisions: (revisionHistory.all(String(row.draftId)) as Array<{
      version: number;
      contentHash: string;
      contentJson: string;
      ruleVersionId: string;
      createdAt: string;
    }>).map(({ contentJson: revisionContent, ...revision }) => ({
      ...revision,
      content: JSON.parse(revisionContent),
    })),
  }));
}

function enrichContentWithCurrentRules(
  content: Record<string, unknown>,
  latest: { ruleVersionId: string; rulesJson: string } | undefined,
  currentRuleVersionId: string,
) {
  const fields = latest
    ? (JSON.parse(latest.rulesJson) as {
      fields?: Array<{ id: string; required: boolean; options?: string[] }>;
    }).fields ?? []
    : [];
  const dynamicFields = content.dynamicFields as
    | Record<string, { value?: unknown; source?: string }>
    | undefined;
  const missing = fields.filter(({ id }) => !dynamicFields?.[id]).map(({ id }) => id);
  content.dynamicFields = {
    ...Object.fromEntries(missing.map((id) => [id, { value: "", source: "platform_rule" }])),
    ...dynamicFields,
  };
  return {
    content,
    dynamicFieldRules: Object.fromEntries(fields.map((field) => [field.id, {
      required: field.required,
      options: field.options ?? [],
    }])),
    ruleChanges: latest && latest.ruleVersionId !== currentRuleVersionId
      ? { latestRuleVersionId: latest.ruleVersionId, addedFields: missing }
      : null,
  };
}

export function listDraftRevisions(database: DatabaseSync, draftId: string) {
  if (!database.prepare("SELECT 1 FROM publishing_drafts WHERE draft_id = ?").get(draftId)) {
    throw new PublishingRequestError("not_found", "The publishing draft does not exist.", 404);
  }
  return (database.prepare(`
    SELECT revision_id AS revisionId, version, rule_version_id AS ruleVersionId,
      content_hash AS contentHash, content_json AS contentJson, created_at AS createdAt
    FROM draft_revisions WHERE draft_id = ? ORDER BY version DESC
  `).all(draftId) as Array<{
    revisionId: string; version: number; ruleVersionId: string;
    contentHash: string; contentJson: string; createdAt: string;
  }>).map(({ contentJson, ...revision }) => ({ ...revision, content: JSON.parse(contentJson) }));
}

export function continueWithReplacedSource(database: DatabaseSync, draftId: string) {
  const result = database.prepare(`
    UPDATE publishing_drafts SET status = 'needs_input'
    WHERE draft_id = ? AND status = 'source_replaced'
  `).run(draftId);
  if (result.changes !== 1) {
    throw new PublishingRequestError(
      "draft_not_source_replaced",
      "Only a draft blocked by a replacement snapshot can continue with old data.",
      409,
    );
  }
  return getDraft(database, draftId);
}

export function saveDraftRevision(
  database: DatabaseSync,
  draftId: string,
  body: unknown,
  now: Date,
) {
  const current = getDraft(database, draftId);
  const content = prepareDraftContent(database, draftId, body);
  enforceSubmittedSkuLock(database, draftId, current.revision.content, content);
  const rules = database.prepare(`
    SELECT rules.rule_version_id AS ruleVersionId, rules.rules_json AS rulesJson
    FROM publishing_drafts d
    JOIN placement_tasks t ON t.task_id = d.task_id
    JOIN platform_rule_versions rules
      ON rules.store_id = t.store_id AND rules.category_id = t.category_id
    WHERE d.draft_id = ?
    ORDER BY rules.fetched_at DESC, rules.rowid DESC LIMIT 1
  `).get(draftId) as { ruleVersionId: string; rulesJson: string };
  const status = evaluateDraftStatus(database, draftId, content, JSON.parse(rules.rulesJson));
  const version = Number(current.revision.version) + 1;
  const revisionId = randomUUID();
  database.exec("BEGIN IMMEDIATE;");
  try {
    database.prepare(`
      INSERT INTO draft_revisions (
        revision_id, draft_id, version, rule_version_id,
        content_hash, content_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      revisionId, draftId, version, rules.ruleVersionId,
      hashJson(content), JSON.stringify(content), now.toISOString(),
    );
    database.prepare(`
      UPDATE publishing_drafts SET current_revision_id = ?, status = ? WHERE draft_id = ?
    `).run(revisionId, status, draftId);
    database.prepare(`
      UPDATE placement_tasks SET rule_version_id = ?
      WHERE task_id = (SELECT task_id FROM publishing_drafts WHERE draft_id = ?)
    `).run(rules.ruleVersionId, draftId);
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    throw error;
  }
  return getDraft(database, draftId);
}
