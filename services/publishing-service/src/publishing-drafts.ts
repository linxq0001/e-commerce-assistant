import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { PublishingRequestError } from "./target-store.js";
import { hashJson } from "./json-hash.js";
import {
  enforceSubmittedSkuLock,
  evaluateDraftIssues,
  evaluateDraftStatus,
  prepareDraftContent,
  type DraftContent,
} from "./publishing-draft-readiness.js";
import { normalizePackageSnapshot } from "./package-field-defaults.js";

export function getDraft(database: DatabaseSync, draftId: string) {
  const row = database.prepare(`
    SELECT d.draft_id AS draftId, d.status, t.store_id AS storeId,
      t.source_product_id AS sourceProductId, t.category_id AS categoryId,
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
    sourceProductId: row.sourceProductId,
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
  if (filters.issue === "needs_input") clauses.push("d.status = 'needs_input'");
  const requestedLimit = filters.limit ?? 100;
  values.push(Number.isFinite(requestedLimit)
    ? Math.min(500, Math.max(1, requestedLimit))
    : 100);
  const rows = database.prepare(`
    SELECT d.draft_id AS draftId, d.status, t.store_id AS storeId,
      t.source_product_id AS sourceProductId, t.category_id AS categoryId,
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
  const rulesByVersion = database.prepare(`
    SELECT rules_json AS rulesJson FROM platform_rule_versions WHERE rule_version_id = ?
  `);
  return rows.map(({ contentJson, suggestionJson, suggestionId, ...row }) => {
    const latest = latestRules.get(String(row.storeId), String(row.categoryId)) as
      | { ruleVersionId: string; rulesJson: string }
      | undefined;
    const current = rulesByVersion.get(String(row.currentRuleVersionId)) as
      | { rulesJson: string }
      | undefined;
    const enriched = enrichContentWithCurrentRules(
      JSON.parse(String(contentJson)) as Record<string, unknown>,
      latest,
      String(row.currentRuleVersionId),
      current?.rulesJson,
    );
    return {
      ...row,
      ...enriched,
      validationIssues: evaluateDraftIssues(
        database,
        String(row.draftId),
        enriched.content as DraftContent,
        latest ? JSON.parse(latest.rulesJson) : {},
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
    };
  });
}

function enrichContentWithCurrentRules(
  content: Record<string, unknown>,
  latest: { ruleVersionId: string; rulesJson: string } | undefined,
  currentRuleVersionId: string,
  currentRulesJson?: string,
) {
  const fields = latest
    ? (JSON.parse(latest.rulesJson) as {
      fields?: Array<{
        id: string; label?: string; labelEn?: string; control?: string; required: boolean;
        requirement?: "required" | "recommended" | "optional";
        options?: string[]; optionLabels?: Record<string, string>;
        conditions?: Array<{ fieldId: string; equals: string }>;
        constraints?: Record<string, number | string>;
      }>;
    }).fields ?? []
    : [];
  const currentFieldIds = new Set(currentRulesJson
    ? ((JSON.parse(currentRulesJson) as { fields?: Array<{ id: string }> }).fields ?? []).map(({ id }) => id)
    : []);
  const addedFields = fields.filter(({ id }) => !currentFieldIds.has(id)).map(({ id }) => id);
  return {
    content,
    dynamicFieldRules: Object.fromEntries(fields.map((field) => [field.id, {
      required: field.required,
      requirement: field.requirement ?? (field.required ? "required" : "optional"),
      label: field.label ?? field.id,
      ...(field.labelEn ? { labelEn: field.labelEn } : {}),
      control: field.control ?? "text",
      options: field.options ?? [],
      optionLabels: field.optionLabels ?? {},
      conditions: field.conditions ?? [],
      constraints: field.constraints ?? {},
    }])),
    ruleChanges: latest && latest.ruleVersionId !== currentRuleVersionId
      ? { latestRuleVersionId: latest.ruleVersionId, addedFields }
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

export function saveDraftRevision(
  database: DatabaseSync,
  draftId: string,
  body: unknown,
  now: Date,
) {
  const current = getDraft(database, draftId);
  const content = prepareDraftContent(database, draftId, body);
  const packageSnapshot = normalizePackageSnapshot(
    content.package,
    (current.revision.content as { package?: unknown }).package,
  );
  if (packageSnapshot) content.package = packageSnapshot;
  enforceSubmittedSkuLock(database, draftId, current.revision.content, content);
  return persistDraftRevision(database, draftId, current, content, now);
}

export function saveStoreSnapshotRevision(
  database: DatabaseSync,
  draftId: string,
  content: DraftContent,
  now: Date,
) {
  const current = getDraft(database, draftId);
  enforceSubmittedSkuLock(database, draftId, current.revision.content, content);
  return persistDraftRevision(database, draftId, current, structuredClone(content), now);
}

function persistDraftRevision(
  database: DatabaseSync,
  draftId: string,
  current: ReturnType<typeof getDraft>,
  content: DraftContent,
  now: Date,
) {
  const rules = database.prepare(`
    SELECT rules.rule_version_id AS ruleVersionId, rules.rules_json AS rulesJson
    FROM publishing_drafts d
    JOIN placement_tasks t ON t.task_id = d.task_id
    JOIN platform_rule_versions rules
      ON rules.store_id = t.store_id AND rules.category_id = t.category_id
    WHERE d.draft_id = ?
    ORDER BY rules.fetched_at DESC, rules.rowid DESC LIMIT 1
  `).get(draftId) as { ruleVersionId: string; rulesJson: string };
  const parsedRules = JSON.parse(rules.rulesJson) as Parameters<typeof evaluateDraftStatus>[3];
  const status = evaluateDraftStatus(database, draftId, content, parsedRules);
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

/**
 * 规则版本或店铺配置变化后重新判定受影响草稿的就绪状态。
 * 草稿内容没变时不能一律标成 needs_input：在新规则下它可能仍然可发布，
 * 一律标成待补充会让商家反复补齐同一个字段，也会挡掉确认发布。
 */
export function refreshDraftStatuses(
  database: DatabaseSync,
  storeId: string,
  categoryId?: string,
): string[] {
  const drafts = database.prepare(`
    SELECT draft.draft_id AS draftId
    FROM publishing_drafts draft
    JOIN placement_tasks task ON task.task_id = draft.task_id
    WHERE task.store_id = ?${categoryId ? " AND task.category_id = ?" : ""}
  `).all(...(categoryId ? [storeId, categoryId] : [storeId])) as Array<{ draftId: string }>;
  const changed: string[] = [];
  for (const { draftId } of drafts) {
    const rules = latestDraftRuleJson(database, draftId);
    if (!rules) continue;
    const draft = getDraft(database, draftId);
    const status = evaluateDraftStatus(
      database, draftId, draft.revision.content, JSON.parse(rules),
    );
    if (status === draft.status) continue;
    database.prepare("UPDATE publishing_drafts SET status = ? WHERE draft_id = ?").run(status, draftId);
    changed.push(draftId);
  }
  return changed;
}

function latestDraftRuleJson(database: DatabaseSync, draftId: string): string | undefined {
  const row = database.prepare(`
    SELECT rules.rules_json AS rulesJson
    FROM publishing_drafts draft
    JOIN placement_tasks task ON task.task_id = draft.task_id
    JOIN platform_rule_versions rules
      ON rules.store_id = task.store_id AND rules.category_id = task.category_id
    WHERE draft.draft_id = ?
    ORDER BY rules.fetched_at DESC, rules.rowid DESC LIMIT 1
  `).get(draftId) as { rulesJson: string } | undefined;
  return row?.rulesJson;
}
