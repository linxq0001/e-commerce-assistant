// 打印某个店铺草稿未通过的可发布校验项。
// 用法：npx tsx .scratch/adhoc/draft-issues.mts <storeDraftId>
import { resolve } from "node:path";
import { openServiceDatabase } from "@commerce/service-runtime";
import { publishingServiceDefinition } from "../../services/publishing-service/src/definition.js";
import { evaluateDraftIssues } from "../../services/publishing-service/src/publishing-draft-readiness.js";
import { getDraft } from "../../services/publishing-service/src/publishing-drafts.js";

const draftId = process.argv[2]!;
const dataDir = resolve(process.env.PUBLISHING_DATA_DIR ?? "data/publishing-service");
const database = openServiceDatabase(publishingServiceDefinition, { dataDir });

const rulesRow = database.prepare(`
  SELECT rules.rules_json AS rulesJson
  FROM publishing_drafts d
  JOIN placement_tasks t ON t.task_id = d.task_id
  JOIN platform_rule_versions rules
    ON rules.store_id = t.store_id AND rules.category_id = t.category_id
  WHERE d.draft_id = ?
  ORDER BY rules.fetched_at DESC, rules.rowid DESC LIMIT 1
`).get(draftId) as { rulesJson: string };

const draft = getDraft(database, draftId);
const issues = evaluateDraftIssues(database, draftId, draft.revision.content, JSON.parse(rulesRow.rulesJson));
console.log("issues:", JSON.stringify([...new Set(issues)], null, 2));
console.log("dynamicFieldKeys:", Object.keys(draft.revision.content.dynamicFields ?? {}).join(","));
database.close();
