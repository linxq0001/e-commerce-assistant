import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";
import type { SchemaDatabase, SchemaQueryable } from "../../db/schema-db.js";
import type { ShoeTarget, ShoeScope } from "../selection/shoe-publishing.js";
import { hashJson } from "./json-hash.js";
import type { PlatformProductContent as Content } from "./platform-products.js";
import { PublishingRequestError } from "./target-store.js";

type Row = {
  id: string;
  store: string;
  selection: string;
  revision: string;
  version: number;
  content: Content;
  overrides: string[];
  copy: string | null;
  parent: string | null;
};
const columns = `SELECT p.platform_product_id AS id,shoe_store_id AS store,shoe_selection_id AS selection,
p.current_revision_id AS revision,r.version,r.content_json::jsonb AS content,shoe_overrides AS overrides,
p.copy_generation_json AS copy,shoe_parent_revision AS parent
FROM platform_products p JOIN platform_product_revisions r ON r.revision_id=p.current_revision_id`;
const locked = () =>
  new PublishingRequestError("shoe_draft_locked", "该草稿已提交、结果待核或版本已变化，请刷新核对", 409);

export async function cloneShoeDraft(
  db: SchemaDatabase,
  scope: ShoeScope,
  source: string,
  platform: string,
  now: Date,
) {
  return db.transaction(async (tx) => {
    const base = await tx.queryOne<Row>(
      columns + ` WHERE shoe_selection_id=$1 AND shoe_store_id='' AND p.source_product_id=$2 FOR UPDATE OF p`,
      [scope.selectionId, source],
    );
    if (!base) throw locked();
    const existing = await tx.queryOne<{ id: string }>(
      "SELECT platform_product_id AS id FROM platform_products WHERE shoe_selection_id=$1 AND shoe_store_id=$2",
      [scope.selectionId, scope.storeId],
    );
    const id = existing?.id ?? randomUUID();
    if (!existing) {
      const revision = randomUUID();
      await tx.execute(
        `INSERT INTO platform_products(platform_product_id,source_product_id,platform,current_revision_id,created_at,
        shoe_selection_id,shoe_store_id,shoe_parent_revision,copy_generation_json) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          id,
          source,
          platform,
          revision,
          now.toISOString(),
          scope.selectionId,
          scope.storeId,
          base.revision,
          base.copy,
        ],
      );
      await insertRevision(tx, id, revision, 1, base.content, now);
    }
    return {
      items: [{ sourceProductId: source, platform, platformProductId: id, draftId: id, existing: !!existing }],
    };
  });
}

async function insertRevision(
  tx: SchemaQueryable,
  id: string,
  revision: string,
  version: number,
  content: Content,
  now: Date,
) {
  await tx.execute(
    `INSERT INTO platform_product_revisions(revision_id,platform_product_id,version,content_hash,content_json,created_at)
    VALUES ($1,$2,$3,$4,$5,$6)`,
    [revision, id, version, hashJson(content), JSON.stringify(content), now.toISOString()],
  );
}

const fields = ["title", "description", "searchKeywords", "categoryId", "media"] as const;
function changes(a: Content, b: Content) {
  const keys: string[] = fields.filter((k) => !same(a[k], b[k]));
  for (const k of new Set([...Object.keys(a.dynamicFields), ...Object.keys(b.dynamicFields)]))
    if (!same(a.dynamicFields[k]?.value, b.dynamicFields[k]?.value)) keys.push("attr:" + k);
  for (const sku of a.skus)
    if (b.skus.find((s) => s.sourceSkuId === sku.sourceSkuId)?.enabled !== sku.enabled)
      keys.push("sku:" + sku.sourceSkuId);
  if (
    !same(a.firstListingPadResourceIds ?? [], b.firstListingPadResourceIds ?? []) ||
    !same(a.generatedSkcMedia, b.generatedSkcMedia)
  )
    keys.push("media");
  return keys;
}

// Only carry enabled variants. SKU codes, prices, inventory and the store's platform mappings stay local.
function inherit(local: Content, base: Content, overrides: Set<string>) {
  const result = { ...local, dynamicFields: { ...local.dynamicFields } };
  for (const k of fields)
    if (!overrides.has(k)) {
      if (base[k] === undefined) delete result[k];
      else Object.assign(result, { [k]: base[k] });
    }
  for (const key of [
    "mediaClassification",
    "generatedSkcMedia",
    "firstListingPadResourceIds",
    "categoryResolution",
    "visualStyleTags",
  ] as const) {
    if (overrides.has(key === "categoryResolution" ? "categoryId" : "media")) continue;
    if (base[key] === undefined) delete result[key];
    else Object.assign(result, { [key]: base[key] });
  }
  for (const key of new Set([...Object.keys(base.dynamicFields), ...Object.keys(local.dynamicFields)])) {
    if (overrides.has("attr:" + key)) continue;
    const value = base.dynamicFields[key];
    if (value) result.dynamicFields[key] = value;
    else delete result.dynamicFields[key];
  }
  result.skus = local.skus.map((s) => {
    const common = base.skus.find((v) => v.sourceSkuId === s.sourceSkuId);
    return common && !overrides.has("sku:" + s.sourceSkuId) ? { ...s, enabled: common.enabled } : s;
  });
  return result;
}

export async function saveShoeContent(
  db: SchemaDatabase,
  selection: string,
  now: Date,
  edit?: { id: string; revision: string; content: Content; follow: string[]; copy?: string },
) {
  return db.transaction(async (tx) => {
    const selected = await tx.queryOne<{ flow: { kind: string; stores: ShoeTarget[] } }>(
      `
      SELECT publishing_result_json::jsonb AS flow FROM selection.product_selections
      WHERE selection_id=$1 FOR UPDATE`,
      [selection],
    );
    if (selected?.flow?.kind !== "shoe-us-v1") throw locked();
    const rows = await tx.query<Row>(
      columns + " WHERE shoe_selection_id=$1 ORDER BY shoe_store_id FOR UPDATE OF p",
      [selection],
    );
    const base = rows.find((r) => !r.store);
    const editor = rows.find((r) => r.id === edit?.id);
    if (!base || (edit && editor?.revision !== edit.revision)) throw locked();
    const report: string[] = [];
    async function write(
      row: Row,
      content: Content,
      keys: Set<string>,
      parent: string | null,
      copy: string | null,
    ) {
      const changed = !same(row.content, content) || row.copy !== copy;
      if (changed) {
        row.revision = randomUUID();
        await insertRevision(tx, row.id, row.revision, row.version + 1, content, now);
      }
      if (changed || row.parent !== parent || !same([...keys], row.overrides))
        await tx.execute(
          `UPDATE platform_products SET current_revision_id=$1,shoe_overrides=$2,
          shoe_parent_revision=$3,copy_generation_json=$4 WHERE platform_product_id=$5`,
          [row.revision, JSON.stringify([...keys]), parent, copy, row.id],
        );
      row.content = content;
      row.copy = copy;
      return changed;
    }
    if (edit && editor === base)
      await write(
        base,
        inherit(
          {
            ...base.content,
            ...(edit.content.copyGeneration ? { copyGeneration: edit.content.copyGeneration } : {}),
          },
          edit.content,
          new Set(),
        ),
        new Set(),
        null,
        edit.copy ?? base.copy,
      );
    let invalidate = false;
    for (const store of selected.flow.stores) {
      const row = rows.find((r) => r.store === store.storeId && r.id === store.draftId);
      if (edit && editor !== base && editor !== row) continue;
      if (
        !row ||
        !["draft", "ready"].includes(store.status) ||
        (await tx.queryOne(
          `SELECT 1 FROM publication_attempts a
        JOIN publishing_drafts d ON d.draft_id=a.draft_id JOIN placement_tasks t ON t.task_id=d.task_id
        WHERE t.platform_product_id=$1 LIMIT 1`,
          [row.id],
        ))
      ) {
        if (edit && editor === row) throw locked();
        const reasons: Record<string, string> = {
          published: "已发布",
          submitted: "发布中",
          unknown: "结果待核",
          rejected: "已驳回",
        };
        report.push(store.storeId + " 跳过 " + (row ? (reasons[store.status] ?? "已有提交记录") : "建稿后继承"));
        continue;
      }
      const keys = new Set(row.overrides);
      const local = edit && editor === row ? edit.content : row.content;
      if (edit && editor === row) {
        for (const k of changes(row.content, local)) keys.add(k);
        for (const k of edit.follow) keys.delete(k);
      }
      const content = inherit(local, base.content, keys);
      const copy =
        keys.has("title") || keys.has("description")
          ? ((editor === row ? edit?.copy : undefined) ?? row.copy)
          : base.copy;
      if (copy) content.copyGeneration = JSON.parse(copy);
      const changed = await write(row, content, keys, base.revision, copy);
      if (changed) {
        store.status = "draft";
        delete store.revisionId;
        store.detail = "内容变更，请重新预检";
        invalidate = true;
      }
      report.push(
        store.storeId + (changed ? " 已更新" : " 无变化") + (keys.size ? " · 保留 " + [...keys].join("、") : ""),
      );
    }
    if (invalidate)
      await tx.execute("UPDATE selection.product_selections SET publishing_result_json=$1 WHERE selection_id=$2", [
        JSON.stringify(selected.flow),
        selection,
      ]);
    return report;
  });
}

// AI and media workers revise only the common draft. Catch up after restart without touching submitted stores.
export async function syncGeneratedShoes(db: SchemaDatabase, now: Date) {
  const rows = await db.query<{ id: string }>(`SELECT DISTINCT p.shoe_selection_id AS id FROM platform_products p
    JOIN platform_products base ON base.shoe_selection_id=p.shoe_selection_id AND base.shoe_store_id=''
    JOIN selection.product_selections s ON s.selection_id=p.shoe_selection_id
    WHERE p.shoe_store_id<>'' AND (p.shoe_parent_revision IS DISTINCT FROM base.current_revision_id
      OR (p.copy_generation_json IS DISTINCT FROM base.copy_generation_json AND NOT (p.shoe_overrides ?| array['title','description'])))
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(s.publishing_result_json::jsonb->'stores') item
      WHERE item->>'draftId'=p.platform_product_id AND item->>'status' IN ('draft','ready')) LIMIT 20`);
  for (const r of rows) await saveShoeContent(db, r.id, now);
}
