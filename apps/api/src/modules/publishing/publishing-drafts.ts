import { randomUUID } from "node:crypto";
import { type SchemaQueryable, type SchemaDatabase } from "../../db/schema-db.js";
import { PublishingRequestError } from "./target-store.js";
import { hashJson } from "./json-hash.js";
import {
  enforceSubmittedSkuLock,
  evaluateDraftIssues,
  evaluateDraftStatus,
  loadStoreSkuOwners,
  prepareDraftContent,
  type DraftContent,
  type RuleContent,
} from "./publishing-draft-readiness.js";
import { normalizePackageSnapshot } from "./package-field-defaults.js";

export async function getDraft(database: SchemaQueryable, draftId: string) {
  const row = await database.queryOne<Record<string, unknown>>(`
    SELECT d.draft_id AS "draftId", d.status, t.store_id AS "storeId",
      t.source_product_id AS "sourceProductId", t.category_id AS "categoryId",
      r.version, r.content_hash AS "contentHash", r.content_json AS "contentJson",
      r.rule_version_id AS "ruleVersionId", r.created_at AS "revisionCreatedAt"
    FROM publishing_drafts d
    JOIN placement_tasks t ON t.task_id = d.task_id
    JOIN draft_revisions r ON r.revision_id = d.current_revision_id
    WHERE d.draft_id = $1
  `, [draftId]);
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

export async function listDrafts(
  database: SchemaDatabase,
  filters: {
    storeId?: string | null;
    status?: string | null;
    categoryId?: string | null;
    issue?: string | null;
    limit?: number;
  },
) {
  const orderColumn = "ctid";
  const clauses: string[] = [];
  const values: Array<string | number> = [];
  if (filters.storeId) {
    values.push(filters.storeId);
    clauses.push(`t.store_id = $${values.length}`);
  }
  if (filters.status) {
    values.push(filters.status);
    clauses.push(`d.status = $${values.length}`);
  }
  if (filters.categoryId) {
    values.push(filters.categoryId);
    clauses.push(`t.category_id = $${values.length}`);
  }
  if (filters.issue === "rule_changed") clauses.push(`r.rule_version_id <> (
    SELECT latest.rule_version_id FROM platform_rule_versions latest
    WHERE latest.store_id = t.store_id AND latest.category_id = t.category_id
    ORDER BY latest.fetched_at DESC, latest.${orderColumn} DESC LIMIT 1
  )`);
  if (filters.issue === "needs_input") clauses.push("d.status = 'needs_input'");
  const requestedLimit = filters.limit ?? 100;
  values.push(Number.isFinite(requestedLimit)
    ? Math.min(500, Math.max(1, requestedLimit))
    : 100);
  const rows = await database.query<Record<string, unknown>>(`
    SELECT d.draft_id AS "draftId", d.status, t.store_id AS "storeId",
      t.source_product_id AS "sourceProductId", t.category_id AS "categoryId",
      r.version, r.content_hash AS "contentHash", r.content_json AS "contentJson",
      r.rule_version_id AS "currentRuleVersionId",
      suggestion.suggestion_id AS "suggestionId",
      suggestion.suggestion_json AS "suggestionJson",
      d.created_at AS "createdAt"
    FROM publishing_drafts d
    JOIN placement_tasks t ON t.task_id = d.task_id
    JOIN draft_revisions r ON r.revision_id = d.current_revision_id
    LEFT JOIN ai_suggestions suggestion ON suggestion.suggestion_id = (
      SELECT candidate.suggestion_id FROM ai_suggestions candidate
      WHERE candidate.draft_id = d.draft_id AND candidate.status = 'pending'
      ORDER BY candidate.created_at DESC, candidate.${orderColumn} DESC LIMIT 1
    )
    ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
    ORDER BY d.created_at DESC, d.${orderColumn} DESC LIMIT $${values.length}
  `, values);
  if (!rows.length) return [];

  const draftIds = rows.map((row) => String(row.draftId));
  const storeIds = [...new Set(rows.map((row) => String(row.storeId)))];
  const categoryIds = [...new Set(rows.map((row) => String(row.categoryId)))];
  const currentRuleVersionIds = [...new Set(rows.map((row) => String(row.currentRuleVersionId)))];

  const [latestRuleRows, currentRuleRows, revisionRows, ownersByStore] = await Promise.all([
    database.query<{ storeId: string; categoryId: string; ruleVersionId: string; rulesJson: string }>(`
      SELECT DISTINCT ON (store_id, category_id)
        store_id AS "storeId",
        category_id AS "categoryId",
        rule_version_id AS "ruleVersionId",
        rules_json AS "rulesJson"
      FROM platform_rule_versions
      WHERE store_id = ANY($1::text[]) AND category_id = ANY($2::text[])
      ORDER BY store_id, category_id, fetched_at DESC, rule_version_id DESC
    `, [storeIds, categoryIds]),
    database.query<{ ruleVersionId: string; rulesJson: string }>(`
      SELECT rule_version_id AS "ruleVersionId", rules_json AS "rulesJson"
      FROM platform_rule_versions
      WHERE rule_version_id = ANY($1::text[])
    `, [currentRuleVersionIds]),
    database.query<{
      draftId: string;
      version: number;
      contentHash: string;
      contentJson: string;
      ruleVersionId: string;
      createdAt: string;
    }>(`
      SELECT draft_id AS "draftId", version, content_hash AS "contentHash", content_json AS "contentJson",
        rule_version_id AS "ruleVersionId", created_at AS "createdAt"
      FROM (
        SELECT draft_id, version, content_hash, content_json, rule_version_id, created_at,
          ROW_NUMBER() OVER (PARTITION BY draft_id ORDER BY version DESC) AS rn
        FROM draft_revisions
        WHERE draft_id = ANY($1::text[])
      ) ranked
      WHERE rn <= 10
      ORDER BY draft_id, version DESC
    `, [draftIds]),
    loadStoreSkuOwners(database, storeIds),
  ]);

  const latestByStoreCategory = new Map<string, { ruleVersionId: string; rulesJson: string; parsed: RuleContent }>();
  for (const rule of latestRuleRows) {
    latestByStoreCategory.set(`${rule.storeId}\0${rule.categoryId}`, {
      ruleVersionId: rule.ruleVersionId,
      rulesJson: rule.rulesJson,
      parsed: JSON.parse(rule.rulesJson) as RuleContent,
    });
  }
  const currentRulesById = new Map(currentRuleRows.map((rule) => [rule.ruleVersionId, rule.rulesJson]));
  const revisionsByDraftId = new Map<string, Array<{
    version: number;
    contentHash: string;
    contentJson: string;
    ruleVersionId: string;
    createdAt: string;
  }>>();
  for (const { draftId, ...revision } of revisionRows) {
    const list = revisionsByDraftId.get(draftId);
    if (list) list.push(revision);
    else revisionsByDraftId.set(draftId, [revision]);
  }

  return Promise.all(rows.map(async ({ contentJson, suggestionJson, suggestionId, ...row }) => {
    const storeId = String(row.storeId);
    const categoryId = String(row.categoryId);
    const currentRuleVersionId = String(row.currentRuleVersionId);
    const latest = latestByStoreCategory.get(`${storeId}\0${categoryId}`);
    const currentRulesJson = currentRulesById.get(currentRuleVersionId);
    const enriched = enrichContentWithCurrentRules(
      JSON.parse(String(contentJson)) as Record<string, unknown>,
      latest,
      currentRuleVersionId,
      currentRulesJson,
    );
    const revisions = revisionsByDraftId.get(String(row.draftId)) ?? [];
    return {
      ...row,
      ...enriched,
      validationIssues: await evaluateDraftIssues(
        database,
        String(row.draftId),
        enriched.content as DraftContent,
        latest ? latest.parsed : {},
        { storeId, ownersByStore },
      ),
      suggestions: suggestionId ? [{
        suggestionId,
        suggestion: JSON.parse(String(suggestionJson)),
      }] : [],
      revisions: revisions.map(({ contentJson: revisionContent, ...revision }) => ({
        ...revision,
        content: JSON.parse(revisionContent),
      })),
    };
  }));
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

export async function listDraftRevisions(database: SchemaDatabase, draftId: string) {
  if (!await database.queryOne("SELECT 1 FROM publishing_drafts WHERE draft_id = $1", [draftId])) {
    throw new PublishingRequestError("not_found", "The publishing draft does not exist.", 404);
  }
  const rows = await database.query<{
    revisionId: string; version: number; ruleVersionId: string;
    contentHash: string; contentJson: string; createdAt: string;
  }>(`
    SELECT revision_id AS "revisionId", version, rule_version_id AS "ruleVersionId",
      content_hash AS "contentHash", content_json AS "contentJson", created_at AS "createdAt"
    FROM draft_revisions WHERE draft_id = $1 ORDER BY version DESC
  `, [draftId]);
  return rows.map(({ contentJson, ...revision }) => ({ ...revision, content: JSON.parse(contentJson) }));
}

export async function saveDraftRevision(
  database: SchemaDatabase,
  draftId: string,
  body: unknown,
  now: Date,
) {
  const current = await getDraft(database, draftId);
  const content = await prepareDraftContent(database, draftId, body);
  const packageSnapshot = normalizePackageSnapshot(
    content.package,
    (current.revision.content as { package?: unknown }).package,
  );
  if (packageSnapshot) content.package = packageSnapshot;
  await enforceSubmittedSkuLock(database, draftId, current.revision.content, content);
  return (await persistDraftRevision(database, draftId, current, content, now)).draft;
}

export async function saveStoreSnapshotRevision(
  database: SchemaDatabase,
  draftId: string,
  content: DraftContent,
  now: Date,
) {
  const current = await getDraft(database, draftId);
  await enforceSubmittedSkuLock(database, draftId, current.revision.content, content);
  return persistDraftRevision(database, draftId, current, structuredClone(content), now);
}

async function persistDraftRevision(
  database: SchemaDatabase,
  draftId: string,
  current: Awaited<ReturnType<typeof getDraft>>,
  content: DraftContent,
  now: Date,
) {
  const orderColumn = "ctid";
  const rules = await database.queryOne<{ ruleVersionId: string; rulesJson: string }>(`
    SELECT rules.rule_version_id AS "ruleVersionId", rules.rules_json AS "rulesJson"
    FROM publishing_drafts d
    JOIN placement_tasks t ON t.task_id = d.task_id
    JOIN platform_rule_versions rules
      ON rules.store_id = t.store_id AND rules.category_id = t.category_id
    WHERE d.draft_id = $1
    ORDER BY rules.fetched_at DESC, rules.${orderColumn} DESC LIMIT 1
  `, [draftId]);
  if (!rules) {
    throw new PublishingRequestError("not_found", "The platform rules for this draft do not exist.", 404);
  }
  const parsedRules = JSON.parse(rules.rulesJson) as Parameters<typeof evaluateDraftStatus>[3];
  const validationIssues = await evaluateDraftIssues(database, draftId, content, parsedRules);
  const status = validationIssues.length ? "needs_input" : "ready";
  const revisionId = randomUUID();
  await database.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`draft-revision:${draftId}`]);
    const latest = await tx.queryOne<{ maxVersion: number | string | null }>(
      "SELECT MAX(version) AS \"maxVersion\" FROM draft_revisions WHERE draft_id = $1",
      [draftId],
    );
    const version = Number(latest?.maxVersion ?? current.revision.version) + 1;
    await tx.execute(`
      INSERT INTO draft_revisions (
        revision_id, draft_id, version, rule_version_id,
        content_hash, content_json, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
    `, [
      revisionId, draftId, version, rules.ruleVersionId,
      hashJson(content), JSON.stringify(content), now.toISOString(),
    ]);
    await tx.execute(`
      UPDATE publishing_drafts SET current_revision_id = $1, status = $2 WHERE draft_id = $3
    `, [revisionId, status, draftId]);
    await tx.execute(`
      UPDATE placement_tasks SET rule_version_id = $1
      WHERE task_id = (SELECT task_id FROM publishing_drafts WHERE draft_id = $2)
    `, [rules.ruleVersionId, draftId]);
  });
  return { draft: await getDraft(database, draftId), validationIssues };
}

/**
 * 规则版本或店铺配置变化后重新判定受影响草稿的就绪状态。
 * 草稿内容没变时不能一律标成 needs_input：在新规则下它可能仍然可发布，
 * 一律标成待补充会让商家反复补齐同一个字段，也会挡掉确认发布。
 */
export async function refreshDraftStatuses(
  database: SchemaDatabase,
  storeId: string,
  categoryId?: string,
): Promise<string[]> {
  const drafts = await database.query<{ draftId: string }>(`
    SELECT draft.draft_id AS "draftId"
    FROM publishing_drafts draft
    JOIN placement_tasks task ON task.task_id = draft.task_id
    WHERE task.store_id = $1${categoryId ? " AND task.category_id = $2" : ""}
  `, categoryId ? [storeId, categoryId] : [storeId]);
  const changed: string[] = [];
  for (const { draftId } of drafts) {
    const rules = await latestDraftRuleJson(database, draftId);
    if (!rules) continue;
    const draft = await getDraft(database, draftId);
    const status = await evaluateDraftStatus(
      database, draftId, draft.revision.content, JSON.parse(rules),
    );
    if (status === draft.status) continue;
    await database.execute(
      "UPDATE publishing_drafts SET status = $1 WHERE draft_id = $2",
      [status, draftId],
    );
    changed.push(draftId);
  }
  return changed;
}

async function latestDraftRuleJson(database: SchemaDatabase, draftId: string): Promise<string | undefined> {
  const orderColumn = "ctid";
  const row = await database.queryOne<{ rulesJson: string }>(`
    SELECT rules.rules_json AS "rulesJson"
    FROM publishing_drafts draft
    JOIN placement_tasks task ON task.task_id = draft.task_id
    JOIN platform_rule_versions rules
      ON rules.store_id = task.store_id AND rules.category_id = task.category_id
    WHERE draft.draft_id = $1
    ORDER BY rules.fetched_at DESC, rules.${orderColumn} DESC LIMIT 1
  `, [draftId]);
  return row?.rulesJson;
}
