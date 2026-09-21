// 把已采集 1688 商品的来源类目换成页面官方类目（leafCategoryName），
// 并按官方类目重算标准类目——不再用标题、卖家自填的「产品类别」推断。
// 默认只预览，加 --apply 才写库；可重复执行。
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import pg from "pg";
import { inferStandardCategory } from "../services/collection-service/src/standard-categories.js";

const apply = process.argv.includes("--apply");
const connectionString = process.env.COLLECTION_DATABASE_URL
  ?? "postgresql://commerce:commerce@127.0.0.1:5432/collection";
const dataDir = resolve(process.env.COLLECTION_DATA_DIR ?? "data/collection-service-v2");

const client = new pg.Client({ connectionString });
await client.connect();
try {
  const { rows } = await client.query(`
    SELECT sp.source_product_id AS id, sp.source_category_json AS category_json,
      sp.standard_category_id AS standard_category_id,
      (SELECT ev.storage_path FROM collected_evidence ev
        WHERE ev.source_product_id = sp.source_product_id AND ev.kind = 'html' LIMIT 1) AS evidence_path
    FROM source_products sp
    WHERE sp.platform = '1688'
    ORDER BY sp.collected_at
  `);
  let categoryUpdates = 0;
  let standardUpdates = 0;
  const categorySamples: string[] = [];
  const unmapped = new Map<string, number>();
  for (const row of rows) {
    const evidencePath: string | undefined = row.evidence_path;
    const official = evidencePath && existsSync(join(dataDir, evidencePath))
      ? /"leafCategoryName"\s*:\s*"([^"]+)"/.exec(readFileSync(join(dataDir, evidencePath), "utf8"))?.[1]?.trim()
      : undefined;
    if (!official) continue;

    const currentName = row.category_json ? JSON.parse(row.category_json).name : "";
    const categoryChanged = currentName !== official;
    const standardCategoryId = inferStandardCategory({ categoryName: official, categoryPath: [official] }) ?? null;
    const standardChanged = (row.standard_category_id ?? null) !== standardCategoryId;
    if (!standardCategoryId) unmapped.set(official, (unmapped.get(official) ?? 0) + 1);
    if (!categoryChanged && !standardChanged) continue;

    if (categoryChanged) {
      categoryUpdates += 1;
      if (categorySamples.length < 10) categorySamples.push(`${currentName || "(空)"} -> ${official}`);
    }
    if (standardChanged) standardUpdates += 1;
    if (apply) {
      await client.query(
        `UPDATE source_products SET source_category_json = $1, standard_category_id = $2, updated_at = $3
         WHERE source_product_id = $4`,
        [JSON.stringify({ name: official, path: [official] }), standardCategoryId, new Date().toISOString(), row.id],
      );
    }
  }
  console.log(`${apply ? "已更新" : "将更新"} ${categoryUpdates} 条来源类目、${standardUpdates} 条标准类目（共 ${rows.length} 条 1688 商品）`);
  categorySamples.forEach((line) => console.log("  ", line));
  if (unmapped.size) {
    console.log("官方类目里还认不出的（标准类目留空）：");
    for (const [name, count] of [...unmapped].sort((a, b) => b[1] - a[1])) console.log(`   ${name} × ${count}`);
  }
  if (!apply) console.log("这只是预览。确认后加 --apply 写库。");
} finally {
  await client.end();
}
