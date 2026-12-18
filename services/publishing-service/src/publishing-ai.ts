import { randomUUID } from "node:crypto";
import type { AsyncServiceDatabase } from "@commerce/service-runtime";
import { getDraft, saveDraftRevision } from "./publishing-drafts.js";
import { PublishingRequestError } from "./target-store.js";

export interface PublishingAiBoundary {
  generate(input: {
    fields: Array<"title" | "description">;
    sourceTitle: string;
    currentTitle: string;
    currentDescription: string;
    targetRules: { requiredFieldIds: string[] };
  }): Promise<{ title?: string; description?: string }>;
}

export async function migratePublishingAi(database: AsyncServiceDatabase): Promise<void> {
  await database.exec(`
    CREATE TABLE IF NOT EXISTS ai_suggestions (
      suggestion_id TEXT PRIMARY KEY,
      draft_id TEXT NOT NULL REFERENCES publishing_drafts(draft_id),
      base_revision_version INTEGER NOT NULL,
      suggestion_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL
    );
  `);
}

export async function listAiSuggestions(database: AsyncServiceDatabase, draftId: string) {
  if (!await database.queryOne("SELECT 1 FROM publishing_drafts WHERE draft_id = $1", [draftId])) {
    throw new PublishingRequestError("not_found", "The publishing draft does not exist.", 404);
  }
  const orderColumn = "ctid";
  const rows = await database.query<{
    suggestionId: string;
    baseRevisionVersion: number;
    suggestionJson: string;
    status: string;
    createdAt: string;
  }>(`
    SELECT suggestion_id AS "suggestionId", base_revision_version AS "baseRevisionVersion",
      suggestion_json AS "suggestionJson", status, created_at AS "createdAt"
    FROM ai_suggestions WHERE draft_id = $1
    ORDER BY created_at DESC, ${orderColumn} DESC
  `, [draftId]);
  return rows.map(({ suggestionJson, ...row }) => ({
    ...row,
    suggestion: JSON.parse(suggestionJson) as { title?: string; description?: string },
  }));
}

export async function createAiSuggestion(
  database: AsyncServiceDatabase,
  ai: PublishingAiBoundary | undefined,
  draftId: string,
  body: unknown,
  now: Date,
) {
  if (!ai) {
    throw new PublishingRequestError("ai_unavailable", "AI suggestions are not configured.", 409);
  }
  const fields = (body as { fields?: unknown })?.fields;
  if (!Array.isArray(fields) || fields.length === 0 ||
    fields.some((field) => field !== "title" && field !== "description")) {
    throw new PublishingRequestError("invalid_request", "Choose title or description fields.", 400);
  }
  const draft = await getDraft(database, draftId);
  const content = draft.revision.content as DraftContent;
  const ruleRow = await database.queryOne<{ rulesJson: string }>(`
    SELECT rules_json AS "rulesJson" FROM platform_rule_versions WHERE rule_version_id = $1
  `, [String(draft.revision.ruleVersionId)]);
  if (!ruleRow) {
    throw new PublishingRequestError("not_found", "The platform rule version does not exist.", 404);
  }
  const ruleSet = JSON.parse(ruleRow.rulesJson) as {
    fields?: Array<{ id: string; required: boolean }>;
  };
  let generated: { title?: string; description?: string };
  try {
    generated = await ai.generate({
      fields: [...new Set(fields)] as Array<"title" | "description">,
      sourceTitle: String(content.sourceTitle ?? ""),
      currentTitle: String(content.title?.value ?? ""),
      currentDescription: String(content.description?.value ?? ""),
      targetRules: {
        requiredFieldIds: (ruleSet.fields ?? []).filter(({ required }) => required).map(({ id }) => id),
      },
    });
  } catch {
    throw new PublishingRequestError(
      "ai_generation_failed",
      "The suggestion could not be generated; the draft was not changed.",
      409,
    );
  }
  const suggestion = {
    ...(fields.includes("title") && typeof generated.title === "string"
      ? { title: generated.title.trim() } : {}),
    ...(fields.includes("description") && typeof generated.description === "string"
      ? { description: generated.description.trim() } : {}),
  };
  if (!Object.keys(suggestion).length) {
    throw new PublishingRequestError("ai_generation_failed", "AI returned no usable suggestion.", 409);
  }
  const evidenceText = [
    content.sourceTitle,
    content.title?.value,
    content.description?.value,
  ].map((value) => String(value ?? "")).join(" ");
  if (Object.values(suggestion).some((value) =>
    containsUnsupportedComplianceClaim(value) || introducesUnsupportedFacts(value, evidenceText))) {
    throw new PublishingRequestError(
      "ai_unsupported_compliance_claim",
      "The suggestion included an unsupported compliance fact and was discarded.",
      409,
    );
  }
  const suggestionId = randomUUID();
  const baseRevisionVersion = Number(draft.revision.version);
  await database.execute(`
    INSERT INTO ai_suggestions (
      suggestion_id, draft_id, base_revision_version, suggestion_json, created_at
    ) VALUES ($1, $2, $3, $4, $5)
  `, [suggestionId, draftId, baseRevisionVersion, JSON.stringify(suggestion), now.toISOString()]);
  return { suggestionId, draftId, baseRevisionVersion, suggestion };
}

export async function acceptAiSuggestion(
  database: AsyncServiceDatabase,
  draftId: string,
  suggestionId: string,
  now: Date,
) {
  const row = await database.queryOne<{
    suggestionJson: string; baseRevisionVersion: number; status: string;
  }>(`
    SELECT suggestion_json AS "suggestionJson",
      base_revision_version AS "baseRevisionVersion", status
    FROM ai_suggestions WHERE suggestion_id = $1 AND draft_id = $2
  `, [suggestionId, draftId]);
  if (!row) throw new PublishingRequestError("not_found", "The AI suggestion does not exist.", 404);
  if (row.status !== "pending") {
    throw new PublishingRequestError("suggestion_already_decided", "The suggestion was already decided.", 409);
  }
  const draft = await getDraft(database, draftId);
  if (Number(draft.revision.version) !== row.baseRevisionVersion) {
    throw new PublishingRequestError(
      "ai_suggestion_stale",
      "The draft changed after this suggestion was generated.",
      409,
    );
  }
  const content = structuredClone(draft.revision.content) as DraftContent;
  const suggestion = JSON.parse(row.suggestionJson) as { title?: string; description?: string };
  if (suggestion.title) content.title = { value: suggestion.title, source: "ai_suggestion" };
  if (suggestion.description) {
    content.description = { value: suggestion.description, source: "ai_suggestion" };
  }
  const updated = await saveDraftRevision(database, draftId, content, now);
  await database.execute(
    "UPDATE ai_suggestions SET status = 'accepted' WHERE suggestion_id = $1",
    [suggestionId],
  );
  return updated;
}

export async function rejectAiSuggestion(
  database: AsyncServiceDatabase,
  draftId: string,
  suggestionId: string,
) {
  const result = await database.execute(`
    UPDATE ai_suggestions SET status = 'rejected'
    WHERE suggestion_id = $1 AND draft_id = $2 AND status = 'pending'
  `, [suggestionId, draftId]);
  if (result.rowCount !== 1) {
    throw new PublishingRequestError(
      "suggestion_not_pending",
      "The AI suggestion does not exist or was already decided.",
      409,
    );
  }
  return { suggestionId, draftId, status: "rejected" as const };
}

interface DraftContent {
  sourceTitle?: string;
  title?: { value?: string; source?: string };
  description?: { value?: string; source?: string };
  [key: string]: unknown;
}

function containsUnsupportedComplianceClaim(value: string): boolean {
  return /\b(material|made (?:of|from)|certified|certification|brand(?:ed)?|country of origin|originates? from|responsible person|ean|upc|\d{1,2}k gold|gold[- ]?plated|gold|silver|brass|bronze|copper|titanium|steel|alloy|leather|cotton|polyester|nylon|silk|wool|linen|acrylic|resin|plastic|glass|crystal|diamond|pearl|gemstone|nickel|lead[- ]?free)\b/i
    .test(value);
}

function introducesUnsupportedFacts(value: string, evidenceText: string): boolean {
  const evidence = new Set(words(evidenceText));
  const safeMarketingWords = new Set([
    "a", "an", "and", "the", "for", "with", "to", "your", "of",
    "add", "beautiful", "bold", "chic", "classic", "collection", "design",
    "elegant", "everyday", "fashion", "gift", "look", "modern", "occasion",
    "polished", "statement", "style", "stylish", "timeless", "touch", "versatile", "wear",
  ]);
  return words(value).some((word) => !evidence.has(word) && !safeMarketingWords.has(word));
}

function words(value: string): string[] {
  return value.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}
