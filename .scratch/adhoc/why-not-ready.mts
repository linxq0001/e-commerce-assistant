// 查看店铺草稿的规则版本与当前候选规则，定位 ready/needs_input 判定依据。
// 用法：PUBLISHING_DATA_DIR=$PWD/data/publishing-service npx tsx .scratch/adhoc/why-not-ready.mts <draftId>
import { resolve } from "node:path";
import { openServiceDatabase } from "@commerce/service-runtime";
import { publishingServiceDefinition } from "../../services/publishing-service/src/definition.js";

const db = openServiceDatabase(publishingServiceDefinition, {
  dataDir: resolve(process.env.PUBLISHING_DATA_DIR ?? "data/publishing-service"),
});
const draftId = process.argv[2]!;
console.log("draft:", JSON.stringify(db.prepare(`
  SELECT d.status, t.rule_version_id AS taskRuleVersion, t.category_id AS categoryId, t.store_id AS storeId
  FROM publishing_drafts d JOIN placement_tasks t ON t.task_id = d.task_id WHERE d.draft_id = ?
`).get(draftId)));
console.log("candidate rules:", JSON.stringify(db.prepare(`
  SELECT rules.rule_version_id AS id, rules.parser_version AS parser, rules.fetched_at AS fetched,
    json_array_length(json_extract(rules.rules_json, '$.variantAxes')) AS axes
  FROM publishing_drafts d
  JOIN placement_tasks t ON t.task_id = d.task_id
  JOIN platform_rule_versions rules ON rules.store_id = t.store_id AND rules.category_id = t.category_id
  WHERE d.draft_id = ?
  ORDER BY rules.fetched_at DESC, rules.rowid DESC LIMIT 3
`).all(draftId)));
db.close();
