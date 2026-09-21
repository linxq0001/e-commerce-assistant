// 用已保存的 1688 详情页证据回填逐 SKU 的「商品件重尺」参数。
// 早期采集只写了商品级包装参数，逐 SKU 参数必须重新解析证据 HTML 才能补出来。
// 默认只预览，加 --apply 才写库；可重复执行。
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import pg from "pg";
import { rebuild1688PackageParameters } from "../services/collection-service/src/source-adapters.js";

const apply = process.argv.includes("--apply");
const connectionString = process.env.COLLECTION_SERVICE_DATABASE_URL
  ?? process.env.COLLECTION_DATABASE_URL
  ?? "postgresql://commerce:commerce@127.0.0.1:5432/collection";
const dataDir = resolve(process.env.COLLECTION_DATA_DIR ?? "data/collection-service-v2");

interface SourceProductRow {
  id: string;
  axesJson: string;
  skusJson: string;
  packageJson: string | null;
  evidencePath: string | null;
}

interface StoredSku {
  package?: unknown;
}

const client = new pg.Client({ connectionString });
await client.connect();
try {
  const { rows } = await client.query<SourceProductRow>(`
    SELECT sp.source_product_id AS "id", sp.variant_axes_json AS "axesJson",
      sp.skus_json AS "skusJson", sp.package_json AS "packageJson",
      (SELECT ev.storage_path FROM collected_evidence ev
        WHERE ev.source_product_id = sp.source_product_id AND ev.kind = 'html'
        ORDER BY ev.evidence_id LIMIT 1) AS "evidencePath"
    FROM source_products sp
    WHERE sp.platform = '1688'
    ORDER BY sp.collected_at
  `);

  let missingEvidence = 0;
  let withoutPackInfo = 0;
  let unusablePackInfo = 0;
  let productsWithSkuPackages = 0;
  let skuRowsWithPackages = 0;
  let productLevelPackages = 0;
  const updates: Array<{ id: string; skusJson: string; packageJson: string | null }> = [];

  for (const row of rows) {
    const evidencePath = row.evidencePath;
    if (!evidencePath || !existsSync(join(dataDir, evidencePath))) {
      missingEvidence += 1;
      continue;
    }
    const rebuilt = rebuild1688PackageParameters({
      html: readFileSync(join(dataDir, evidencePath), "utf8"),
      axes: JSON.parse(row.axesJson),
      skus: JSON.parse(row.skusJson),
    });
    if (!rebuilt) {
      withoutPackInfo += 1;
      continue;
    }
    const skuPackages = rebuilt.skus.filter((sku) => sku.package).length;
    // 证据里有件重尺，但既没对齐到任何已存 SKU，也凑不出商品级参数时无事可做。
    if (!skuPackages && !rebuilt.package) {
      unusablePackInfo += 1;
      continue;
    }
    if (skuPackages) {
      productsWithSkuPackages += 1;
      skuRowsWithPackages += skuPackages;
    }

    const currentSkus = JSON.parse(row.skusJson) as StoredSku[];
    const currentPackage = row.packageJson ? JSON.parse(row.packageJson) : null;
    const skusJson = JSON.stringify(rebuilt.skus);
    const packageJson = rebuilt.package ? JSON.stringify(rebuilt.package) : row.packageJson;
    const changed = rebuilt.skus.some((sku, index) =>
      JSON.stringify(sku.package) !== JSON.stringify(currentSkus[index]?.package)) ||
      packageJson !== (currentPackage ? JSON.stringify(currentPackage) : null);
    if (!changed) continue;
    if (rebuilt.package) productLevelPackages += 1;
    updates.push({ id: row.id, skusJson, packageJson });
  }

  if (apply) {
    for (const update of updates) {
      await client.query(
        `UPDATE source_products SET skus_json = $1, package_json = $2, updated_at = $3
         WHERE source_product_id = $4`,
        [update.skusJson, update.packageJson, new Date().toISOString(), update.id],
      );
    }
  }

  console.log(
    `${apply ? "已更新" : "将更新"} ${updates.length} 条商品（共 ${rows.length} 条 1688 商品）`,
  );
  console.log(
    `  逐 SKU 参数：${productsWithSkuPackages} 条商品、${skuRowsWithPackages} 个 SKU 行`,
  );
  console.log(`  商品级参数：${productLevelPackages} 条`);
  console.log(
    `  跳过：证据文件缺失 ${missingEvidence} 条、证据里没有件重尺 ${withoutPackInfo} 条、` +
      `件重尺对不上 ${unusablePackInfo} 条、已是最新 ` +
      `${rows.length - missingEvidence - withoutPackInfo - unusablePackInfo - updates.length} 条`,
  );
  if (!apply && updates.length) console.log("这只是预览。确认后加 --apply 写库。");
} finally {
  await client.end();
}
