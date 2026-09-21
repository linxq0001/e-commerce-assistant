import { createHash, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { PublishingRequestError } from "./target-store.js";
import { hashJson } from "./json-hash.js";
import {
  collectedProductCode,
  readCollectedProduct,
  type CollectedProduct,
  type CollectionServiceConnection,
} from "./collection-service-import.js";
import { packageFieldDefault, resolvePackage } from "./package-field-defaults.js";
import {
  mapSourceParameters,
  type SourceParameterFieldRule,
} from "./source-parameter-mapping.js";

interface ClaimTarget {
  sourceProductId: string;
  storeId: string;
  categoryId?: string;
}

// 新草稿直接带上可发布的默认售价与库存，商家按实际采购价和备货再调整。
const defaultSkuPrice = "99";
const defaultSkuInventory = 0;

export function listPlacementTasks(database: DatabaseSync, limit = 100) {
  return database.prepare(`
    SELECT task.task_id AS taskId, task.source_product_id AS sourceProductId,
      task.store_id AS storeId, task.category_id AS categoryId, task.status,
      draft.draft_id AS draftId, task.created_at AS createdAt
    FROM placement_tasks task
    LEFT JOIN publishing_drafts draft ON draft.task_id = task.task_id
    ORDER BY task.created_at DESC, task.rowid DESC LIMIT ?
  `).all(Number.isFinite(limit) ? Math.min(500, Math.max(1, limit)) : 100);
}

export async function claimCollectedProducts(
  database: DatabaseSync,
  body: unknown,
  idempotencyKey: string,
  now: Date,
  dataDir: string,
  collectionService: CollectionServiceConnection | undefined,
) {
  const targets = (body as { targets?: unknown })?.targets;
  if (!Array.isArray(targets) || targets.length === 0 || targets.length > 1_000) {
    throw new PublishingRequestError("invalid_request", "Provide claim targets.", 400);
  }
  const parsed = targets.map(parseTarget);
  const requestHash = hashJson(parsed);
  const replay = database.prepare(`
    SELECT request_hash AS requestHash, response_json AS responseJson
    FROM claim_idempotency WHERE idempotency_key = ?
  `).get(idempotencyKey) as { requestHash: string; responseJson: string } | undefined;
  if (replay) {
    if (replay.requestHash !== requestHash) {
      throw new PublishingRequestError("idempotency_key_reused", "The idempotency key was reused.", 409);
    }
    return { ...JSON.parse(replay.responseJson), idempotent: true };
  }
  const products = new Map<string, CollectedProduct>();
  const productErrors = new Map<string, PublishingRequestError>();
  await Promise.all([...new Set(parsed.map((target) => target.sourceProductId))].map(async (sourceProductId) => {
    try {
      products.set(sourceProductId, await readCollectedProduct(collectionService, sourceProductId));
    } catch (error) {
      productErrors.set(sourceProductId, error instanceof PublishingRequestError
        ? error
        : new PublishingRequestError(
            "collection_service_unavailable",
            "The collected product could not be read from the collection service.",
            409,
          ));
    }
  }));
  const createdDirectories: string[] = [];
  database.exec("BEGIN IMMEDIATE;");
  try {
    const items = parsed.map((target, index) => {
      const productError = productErrors.get(target.sourceProductId);
      if (productError) {
        return {
          ok: false as const,
          sourceProductId: target.sourceProductId,
          storeId: target.storeId,
          code: productError.code,
          detail: productError.message,
        };
      }
      return claimTarget(
        database,
        target,
        products.get(target.sourceProductId)!,
        index,
        now,
        dataDir,
        createdDirectories,
      );
    });
    const response = { items };
    database.prepare(`
      INSERT INTO claim_idempotency (idempotency_key, request_hash, response_json)
      VALUES (?, ?, ?)
    `).run(idempotencyKey, requestHash, JSON.stringify(response));
    database.exec("COMMIT;");
    return { ...response, idempotent: false };
  } catch (error) {
    database.exec("ROLLBACK;");
    cleanupDirectories(createdDirectories);
    throw error;
  }
}

function claimTarget(
  database: DatabaseSync,
  target: ClaimTarget,
  product: CollectedProduct,
  index: number,
  now: Date,
  dataDir: string,
  createdDirectories: string[],
) {
  const savepoint = `claim_target_${index}`;
  const targetDirectories: string[] = [];
  database.exec(`SAVEPOINT ${savepoint};`);
  try {
    const result = claimOne(
      database, target, product, now, dataDir, targetDirectories,
    );
    database.exec(`RELEASE ${savepoint};`);
    createdDirectories.push(...targetDirectories);
    return { ok: true as const, ...result };
  } catch (error) {
    database.exec(`ROLLBACK TO ${savepoint}; RELEASE ${savepoint};`);
    cleanupDirectories(targetDirectories);
    if (!(error instanceof PublishingRequestError)) throw error;
    return {
      ok: false as const,
      sourceProductId: target.sourceProductId,
      storeId: target.storeId,
      code: error.code,
      detail: error.message,
    };
  }
}

export async function confirmPlacementTaskCategory(
  database: DatabaseSync,
  taskId: string,
  body: unknown,
  now: Date,
  dataDir: string,
  collectionService: CollectionServiceConnection | undefined,
) {
  const categoryId = (body as { categoryId?: unknown })?.categoryId;
  if (typeof categoryId !== "string" || !categoryId) {
    throw new PublishingRequestError("invalid_request", "Category ID is required.", 400);
  }
  const task = database.prepare(
    "SELECT source_product_id AS sourceProductId FROM placement_tasks WHERE task_id = ?",
  ).get(taskId) as { sourceProductId: string } | undefined;
  if (!task) throw new PublishingRequestError("not_found", "The placement task does not exist.", 404);
  const product = await readCollectedProduct(collectionService, task.sourceProductId);
  const createdDirectories: string[] = [];
  database.exec("BEGIN IMMEDIATE;");
  try {
    const result = completePlacementTask(
      database, taskId, categoryId, now, dataDir,
      createdDirectories, product,
    );
    database.exec("COMMIT;");
    return result;
  } catch (error) {
    database.exec("ROLLBACK;");
    cleanupDirectories(createdDirectories);
    throw error;
  }
}

function claimOne(
  database: DatabaseSync,
  target: ClaimTarget,
  product: CollectedProduct,
  now: Date,
  dataDir: string,
  createdDirectories: string[],
) {
  const existing = database.prepare(`
    SELECT t.task_id AS taskId, t.status, d.draft_id AS draftId
    FROM placement_tasks t LEFT JOIN publishing_drafts d ON d.task_id = t.task_id
    WHERE t.source_product_id = ? AND t.store_id = ?
  `).get(target.sourceProductId, target.storeId) as
    | { taskId: string; status: string; draftId: string | null }
    | undefined;
  if (existing) {
    const reusedCategory = target.categoryId
      ? undefined
      : reusableCategory(database, product.standardCategoryId, target.storeId);
    const categoryId = target.categoryId ?? reusedCategory;
    if (!existing.draftId && categoryId) {
      return {
        ...completePlacementTask(
          database, existing.taskId, categoryId, now,
          dataDir, createdDirectories, product,
        ),
        categoryReused: Boolean(reusedCategory),
        existing: true,
      };
    }
    return { ...existing, sourceProductId: target.sourceProductId, existing: true };
  }
  const store = database.prepare(`
    SELECT connection_status AS connectionStatus FROM target_stores WHERE store_id = ?
  `).get(target.storeId) as { connectionStatus: string } | undefined;
  if (!store) throw new PublishingRequestError("not_found", "The target store does not exist.", 404);
  const reusedCategory = target.categoryId
    ? undefined
    : reusableCategory(database, product.standardCategoryId, target.storeId);
  const categoryId = target.categoryId ?? reusedCategory;
  const taskId = randomUUID();
  if (store.connectionStatus !== "connected") {
    database.prepare(`
      INSERT INTO placement_tasks (
        task_id, source_product_id, store_id, category_id, status, created_at
      ) VALUES (?, ?, ?, ?, 'awaiting_connection', ?)
    `).run(taskId, target.sourceProductId, target.storeId, categoryId ?? null, now.toISOString());
    return { taskId, sourceProductId: target.sourceProductId, status: "awaiting_connection", draftId: null, existing: false };
  }
  database.prepare(`
    INSERT INTO placement_tasks (
      task_id, source_product_id, store_id, category_id, status, created_at
    ) VALUES (?, ?, ?, ?, 'awaiting_category', ?)
  `).run(taskId, target.sourceProductId, target.storeId, categoryId ?? null, now.toISOString());
  if (!categoryId) {
    return { taskId, sourceProductId: target.sourceProductId, status: "awaiting_category", draftId: null, existing: false };
  }
  return {
    ...completePlacementTask(
      database, taskId, categoryId, now, dataDir,
      createdDirectories, product,
    ),
    categoryReused: Boolean(reusedCategory),
    existing: false,
  };
}

function completePlacementTask(
  database: DatabaseSync,
  taskId: string,
  categoryId: string,
  now: Date,
  dataDir: string,
  createdDirectories: string[],
  product: CollectedProduct,
) {
  const task = database.prepare(`
    SELECT t.source_product_id AS sourceProductId, t.store_id AS storeId,
      s.connection_status AS connectionStatus, s.defaults_json AS defaultsJson,
      d.draft_id AS draftId
    FROM placement_tasks t
    JOIN target_stores s ON s.store_id = t.store_id
    LEFT JOIN publishing_drafts d ON d.task_id = t.task_id
    WHERE t.task_id = ?
  `).get(taskId) as PlacementTaskContext | undefined;
  if (!task) throw new PublishingRequestError("not_found", "The placement task does not exist.", 404);
  if (task.draftId) return { taskId, sourceProductId: task.sourceProductId, status: "drafting", draftId: task.draftId };
  if (task.connectionStatus !== "connected") {
    throw new PublishingRequestError("store_connection_required", "Reconnect this store first.", 409);
  }
  const rule = database.prepare(`
    SELECT rule_version_id AS ruleVersionId, rules_json AS rulesJson
    FROM platform_rule_versions WHERE store_id = ? AND category_id = ?
    ORDER BY fetched_at DESC, rowid DESC LIMIT 1
  `).get(task.storeId, categoryId) as { ruleVersionId: string; rulesJson: string } | undefined;
  if (!rule) throw new PublishingRequestError("platform_rules_required", "Read current store rules first.", 409);
  const draftId = randomUUID();
  const revisionId = randomUUID();
  const defaults = JSON.parse(task.defaultsJson) as Record<string, unknown>;
  const ruleSet = JSON.parse(rule.rulesJson) as {
    fields?: SourceParameterFieldRule[];
    variantAxes?: Array<{ id: string; label: string; options: Array<{ id: string; label: string }> }>;
  };
  const fields = ruleSet.fields ?? [];
  const sourceMappedFields = mapSourceParameters(product, fields);
  const dynamicFieldEntries: Array<[
    string,
    { value: unknown; source: string; evidenceRef?: string },
  ]> = [];
  for (const field of fields) {
    if (field.id === "brand") {
      dynamicFieldEntries.push([field.id, { value: "no-brand", source: "platform_rule" }]);
      continue;
    }
    const packageDefault = packageFieldDefault(product, field);
    if (packageDefault) {
      dynamicFieldEntries.push([field.id, packageDefault]);
      continue;
    }
    const sourceValue = sourceMappedFields[field.id];
    if (sourceValue) dynamicFieldEntries.push([field.id, sourceValue]);
  }
  const content = {
    title: { value: "", source: "collected_product" },
    description: { value: "", source: "collected_product" },
    sourceTitle: product.title.text,
    // 采集商品的货号，SHEIN 表单的「货号」直接用它，不需要人工填。
    productCode: { value: collectedProductCode(product), source: "collected_product" },
    dynamicFields: Object.fromEntries(dynamicFieldEntries),
    variantAxes: deriveVariantAxes(product, ruleSet.variantAxes ?? []),
    skus: product.variants.skus.map((sku) => ({
      sourceSkuId: sku.sourceSkuId,
      selections: sku.selections ?? [],
      storeSku: stableStoreSku(task.storeId, task.sourceProductId, sku.sourceSkuId),
      storeSkuSource: "generated",
      name: "",
      nameSource: "collected_product",
      enabled: sku.enabled,
      inventory: defaultSkuInventory,
      inventorySource: "generated",
      price: { amount: defaultSkuPrice, confirmed: true },
      priceSource: "generated",
    })),
    defaults,
    defaultSources: Object.fromEntries(Object.keys(defaults).map((key) => [key, "store_default"])),
    // SHEIN 的包装信息按每个 SKU 填同一组数值：重量必填，采集缺失时用默认件重尺。
    package: resolvePackage(product),
    media: deriveStoreMedia(product),
  };
  database.prepare(`
    UPDATE placement_tasks SET category_id = ?, rule_version_id = ?, status = 'drafting'
    WHERE task_id = ?
  `).run(categoryId, rule.ruleVersionId, taskId);
  if (product.standardCategoryId) {
    database.prepare(`
      INSERT INTO store_category_mappings (
        store_id, standard_category_id, category_id, updated_at
      ) VALUES (?, ?, ?, ?)
      ON CONFLICT(store_id, standard_category_id) DO UPDATE SET
        category_id = excluded.category_id, updated_at = excluded.updated_at
    `).run(task.storeId, product.standardCategoryId, categoryId, now.toISOString());
  }
  database.prepare(`
    INSERT INTO publishing_drafts (draft_id, task_id, status, current_revision_id, created_at)
    VALUES (?, ?, 'needs_input', ?, ?)
  `).run(draftId, taskId, revisionId, now.toISOString());
  const insertMedia = database.prepare(`
    INSERT INTO store_media (
      store_media_id, draft_id, store_id, source_asset_ref,
      storage_path, width, height, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const media of content.media) {
    insertMedia.run(
      randomUUID(), draftId, task.storeId, media.sourceAssetRef,
      media.assetRef, media.width, media.height, now.toISOString(),
    );
  }
  database.prepare(`
    INSERT INTO draft_revisions (
      revision_id, draft_id, version, rule_version_id,
      content_hash, content_json, created_at
    ) VALUES (?, ?, 1, ?, ?, ?, ?)
  `).run(
    revisionId, draftId, rule.ruleVersionId,
    hashJson(content), JSON.stringify(content), now.toISOString(),
  );
  return { taskId, sourceProductId: task.sourceProductId, status: "drafting", draftId };
}

export function deriveVariantAxes(
  product: CollectedProduct,
  platformAxes: Array<{
    id: string;
    label: string;
    role?: "main" | "other";
    options: Array<{ id: string; label: string; groupLabel?: string }>;
  }>,
) {
  return product.variants.axes.map((axis) => {
    const platformAxis = platformAxes.find((candidate) =>
      variantAxisNamesMatch(candidate.id, axis)
      || variantAxisNamesMatch(candidate.label, axis));
    const role = platformAxis?.role === "main" ? "main" : "other";
    return {
      axisCode: axis.code,
      sourceName: axis.name ?? axis.code,
      platformAttributeId: platformAxis?.id ?? "",
      platformAttributeLabel: platformAxis?.label ?? "",
      values: axis.values.map((value) => {
        const platformValue = platformAxis
          ? matchPlatformVariantValue(platformAxis.options, value, role)
          : undefined;
        // 平台的主规格（颜色）允许自定义值：没有同名枚举时按来源颜色填写自定义值。
        const custom = !platformValue && platformAxis && role === "main";
        return {
          valueId: value.valueId,
          sourceLabel: value.label,
          platformValueId: platformValue?.id ?? "",
          platformValueLabel: platformValue?.label ?? (custom ? value.label : ""),
          ...(custom ? { platformValueSource: "custom" as const } : {}),
        };
      }),
    };
  });
}

/**
 * 规格值映射：先按值 ID 或显示名精确匹配；纯数字鞋码再按商家确认的规则落到 SHEIN 的
 * 「中国码」。主规格（颜色）在平台允许自定义，所以匹配不到枚举时按自定义值提交；
 * 其他规格轴没有枚举匹配就保持未映射，不能把自由文本伪装成平台尺码。
 */
function matchPlatformVariantValue(
  options: Array<{ id: string; label: string; groupLabel?: string }>,
  value: { valueId: string; label: string },
  role: "main" | "other",
): { id: string; label: string } | undefined {
  const exact = options.find((candidate) =>
    normalizedVariantName(candidate.id) === normalizedVariantName(value.valueId)
    || normalizedVariantName(candidate.label) === normalizedVariantName(value.label));
  if (exact) return exact;
  if (role === "main") return undefined;
  if (!/^\d{2,3}$/.test(value.label.trim())) return undefined;
  const chinese = options.filter((candidate) =>
    /中国码/.test(candidate.groupLabel ?? "")
    && normalizedVariantName(candidate.label) === normalizedVariantName(`CN${value.label.trim()}`));
  return chinese.find((candidate) => /单码/.test(candidate.groupLabel ?? "")) ?? chinese[0];
}

// 来源平台与 SHEIN 用不同的词指同一个规格轴：1688 说“尺码”，SHEIN 说“尺寸”。
// 只在这组已知同义词内匹配；匹配不到时保持未映射，交给商家在发布草稿里确认。
const variantAxisNameSynonyms: string[][] = [
  ["颜色", "颜色分类", "色", "color", "colour"],
  ["尺码", "尺寸", "码数", "鞋码", "size", "size fit"],
];

function variantAxisNamesMatch(
  platformName: string,
  axis: { code: string; name?: string },
): boolean {
  const normalized = normalizedVariantName(platformName);
  if (!normalized) return false;
  const sourceNames = [axis.code, axis.name ?? ""].map(normalizedVariantName).filter(Boolean);
  if (sourceNames.includes(normalized)) return true;
  return variantAxisNameSynonyms.some((synonyms) => {
    const group = synonyms.map(normalizedVariantName);
    return group.includes(normalized) && sourceNames.some((name) => group.includes(name));
  });
}

function normalizedVariantName(value: string): string {
  return value.trim().toLowerCase().replaceAll(/[^a-z0-9\u4e00-\u9fff]/g, "");
}

function deriveStoreMedia(product: CollectedProduct) {
  return product.resources
    .filter((resource) => resource.kind === "image")
    .map((resource) => ({
      assetRef: resource.localPath,
      sourceAssetRef: resource.resourceRef,
      sourceResourceId: resource.resourceId,
      sourceRole: resource.role,
      width: resource.width ?? 0,
      height: resource.height ?? 0,
      ...(resource.role === "sku" && resource.skcId ? { colorValueId: resource.skcId } : {}),
    }));
}

interface PlacementTaskContext {
  sourceProductId: string;
  storeId: string;
  connectionStatus: string;
  defaultsJson: string;
  draftId: string | null;
}

function reusableCategory(
  database: DatabaseSync,
  standardCategoryId: string | undefined,
  storeId: string,
): string | undefined {
  if (!standardCategoryId) return undefined;
  const row = database.prepare(`
    SELECT mapping.category_id AS categoryId
    FROM store_category_mappings mapping
    WHERE mapping.store_id = ? AND mapping.standard_category_id = ?
      AND EXISTS (
        SELECT 1 FROM platform_rule_versions rules
        WHERE rules.store_id = mapping.store_id
          AND rules.category_id = mapping.category_id
      )
  `).get(storeId, standardCategoryId) as { categoryId: string } | undefined;
  return row?.categoryId;
}

function parseTarget(value: unknown): ClaimTarget {
  const target = value as Partial<ClaimTarget>;
  if (typeof target?.sourceProductId !== "string" || typeof target.storeId !== "string") {
    throw new PublishingRequestError("invalid_request", "Every claim target needs product and store IDs.", 400);
  }
  return {
    sourceProductId: target.sourceProductId,
    storeId: target.storeId,
    ...(typeof target.categoryId === "string" ? { categoryId: target.categoryId } : {}),
  };
}

function stableStoreSku(storeId: string, productId: string, sourceSkuId: string): string {
  return `SKU-${createHash("sha256")
    .update(`${storeId}:${productId}:${sourceSkuId}`)
    .digest("hex").slice(0, 16).toUpperCase()}`;
}

function cleanupDirectories(directories: string[]): void {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
}
