// 把采集到的 1688 商品图片归档到按商品 ID 分组的目录，便于脱离服务直接浏览。
// 只复制、不移动：运行中的服务仍然引用 data/collection-service-v2 里的原文件。
// 默认只预览，加 --apply 才真正复制；可重复执行（目标已存在且大小一致时跳过）。
import { existsSync } from "node:fs";
import { copyFile, mkdir, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import pg from "pg";

const apply = process.argv.includes("--apply");
const targetArgument = process.argv.find((value) => value.startsWith("--target="));
const targetRoot = resolve(
  targetArgument?.slice("--target=".length)
  || process.env.PRODUCT_IMAGE_ARCHIVE_DIR
  || "/Users/xiaoqiang/Documents/images/product/1688",
);
const connectionString = process.env.COLLECTION_SERVICE_DATABASE_URL
  ?? process.env.COLLECTION_DATABASE_URL
  ?? "postgresql://commerce:commerce@127.0.0.1:5432/collection";
const dataDir = resolve(process.env.COLLECTION_DATA_DIR ?? "data/collection-service-v2");

interface ImageRow {
  productId: string;
  title: string;
  storagePath: string;
}

const client = new pg.Client({ connectionString });
await client.connect();
try {
  const { rows } = await client.query<ImageRow>(`
    SELECT sp.platform_product_id AS "productId", sp.title_text AS "title",
      r.storage_path AS "storagePath"
    FROM source_products sp
    JOIN collected_resources r ON r.source_product_id = sp.source_product_id
    WHERE sp.platform = '1688' AND r.kind = 'image'
    ORDER BY sp.platform_product_id, r.storage_path
  `);

  const perProduct = new Map<string, { title: string; total: number; copied: number; skipped: number }>();
  let copied = 0;
  let skipped = 0;
  let missing = 0;
  let copiedBytes = 0;

  for (const row of rows) {
    const counts = perProduct.get(row.productId) ?? { title: row.title, total: 0, copied: 0, skipped: 0 };
    counts.total += 1;
    perProduct.set(row.productId, counts);

    const source = join(dataDir, row.storagePath);
    if (!existsSync(source)) {
      missing += 1;
      continue;
    }
    // 源路径形状固定为 resources/<id>/skc/<颜色或 unassigned>/images/<sha>.<ext>。
    const color = row.storagePath.split("/")[3] ?? "unassigned";
    const productDirectory = join(targetRoot, safeSegment(row.productId));
    const target = join(productDirectory, safeSegment(color), basename(row.storagePath));
    const sourceSize = (await stat(source)).size;
    if (await hasSameSize(target, sourceSize)) {
      counts.skipped += 1;
      skipped += 1;
      continue;
    }
    if (apply) {
      await mkdir(join(productDirectory, safeSegment(color)), { recursive: true });
      await copyFile(source, target);
    }
    counts.copied += 1;
    copied += 1;
    copiedBytes += sourceSize;
  }

  if (apply) {
    await writeFile(join(targetRoot, "_归档说明.txt"), archiveNote(perProduct, copied, copiedBytes), "utf8");
  }

  console.log([
    `${apply ? "已复制" : "预览"}：来源 ${dataDir}`,
    `目标目录：${targetRoot}`,
    `商品 ${perProduct.size} 件，图片 ${rows.length} 张，待复制 ${copied} 张（${formatBytes(copiedBytes)}），已存在 ${skipped} 张，源文件缺失 ${missing} 张`,
    apply ? "重复执行会跳过已存在的同大小文件。" : "加 --apply 才会真正复制。",
  ].join("\n"));
} finally {
  await client.end();
}

async function hasSameSize(path: string, byteSize: number): Promise<boolean> {
  try {
    return (await stat(path)).size === byteSize;
  } catch {
    return false;
  }
}

/** 商品 ID 和颜色段都来自来源平台，落盘前统一归一化，避免出现意外的目录层级。 */
function safeSegment(value: string): string {
  const safe = value.trim().replaceAll(/[^a-zA-Z0-9._-]+/g, "_").replaceAll(/^_+|_+$/g, "");
  return safe || "unknown";
}

function formatBytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function archiveNote(
  perProduct: Map<string, { title: string; total: number; copied: number; skipped: number }>,
  copied: number,
  copiedBytes: number,
): string {
  const lines = [
    "1688 商品图片归档（按商品 ID 分组）",
    "================================",
    "",
    `生成时间：${new Date().toISOString()}`,
    `来源目录：${dataDir}（服务仍在用，未移动或删除）`,
    `本目录：${targetRoot}`,
    "目录结构：<商品ID>/<颜色或 unassigned>/<源文件名>",
    `本次复制 ${copied} 张 / ${formatBytes(copiedBytes)}；商品 ${perProduct.size} 件。`,
    "",
    "商品清单（商品 ID / 图片数 / 标题）：",
  ];
  for (const [productId, counts] of [...perProduct].sort(([left], [right]) => left.localeCompare(right))) {
    lines.push(`  ${productId}  ${String(counts.total).padStart(3)}  ${counts.title.replaceAll(/\s+/g, " ").trim()}`);
  }
  return `${lines.join("\n")}\n`;
}
