import { type SchemaDatabase } from "../../db/schema-db.js";
import { historyForAttempts } from "./publication-history.js";
import { tasksForAttempts } from "./publication-tasks.js";

type Entry = {
  id: string; created: string; status: string; stage: string | null; store: string;
  product: string; archived: string | null; step: string | null; control: string;
  manual: number; enabled: number; ready: number;
};

function category(row: Entry) {
  if (["failed", "cancelled", "rejected"].includes(row.status) || row.stage === "rejected") return "ended";
  if (row.status === "published" && (!row.stage || row.stage === "listed")) return "done";
  if (row.status.startsWith("awaiting_") || row.status === "result_unknown" || row.control === "paused" ||
      (row.stage && (row.manual || !row.enabled || row.ready))) return "attention";
  return "active";
}

export function managementPage(rows: Entry[], query: URLSearchParams, now: Date) {
  const products = query.get("view") === "products";
  const rawLimit = Number(query.get("limit") ?? query.get("pageSize"));
  const pageSize = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(200, Math.floor(rawLimit)) : 20;
  const page = Math.max(1, Math.min(100000, Math.floor(Number(query.get("page"))) || 1));
  const range = query.get("range") || (products ? "daily" : "all");
  const tab = query.get("tab");
  const stage = query.get("stage");
  const result = query.get("result");
  const latest = new Set<string>();
  const succeeded = new Set<string>();
  const counts = { all: 0, ready_to_list: 0, attention: 0, active: 0, done: 0, ended: 0 };
  type Item = { id: string; attention: boolean; ready: boolean; bucket: ReturnType<typeof category> };
  const groups = new Map<string, Item[]>();
  // 按创建时间倒序，先确定最新尝试和后续成功，再筛选，避免旧失败重新变成待处理。
  for (const row of rows) {
    const key = JSON.stringify([row.product, row.store]);
    if (products && latest.has(key)) continue;
    latest.add(key);
    const bucket = category(row);
    if (bucket === "done") succeeded.add(key);
    const attention = !row.archived && (bucket === "attention" ||
      (bucket === "ended" && row.stage !== "rejected" && row.status !== "cancelled" && !succeeded.has(key)));
    const ready = !row.archived && row.ready === 1;
    const recent = Date.parse(row.created) >= now.getTime() - 86400000;
    if (range === "daily" && (row.archived || (!recent && !attention && bucket !== "active"))) continue;
    if (range === "day" && !recent || range === "archived" && !row.archived) continue;
    if (result && row.status !== result) continue;
    if (stage && ![row.stage, row.step, row.control, row.status].includes(stage)) continue;
    const unit = products ? row.product : row.id;
    const group = groups.get(unit) ?? [];
    group.push({ id: row.id, bucket, attention, ready });
    groups.set(unit, group);
  }
  const visible: Item[][] = [];
  for (const group of groups.values()) {
    counts.all++;
    for (const bucket of ["active", "done", "ended"] as const) {
      if (group.some(item => item.bucket === bucket)) counts[bucket]++;
    }
    if (group.some(item => item.attention)) counts.attention++;
    if (group.some(item => item.ready)) counts.ready_to_list++;
    const matches = group.filter(item => !tab || tab === "all" ||
      (tab === "ready_to_list" ? item.ready : tab === "attention" ? item.attention : item.bucket === tab));
    if (matches.length) visible.push(matches.sort((a, b) => Number(b.attention) - Number(a.attention)));
  }
  visible.sort((a, b) => Number(b[0]!.attention) - Number(a[0]!.attention));
  const items = visible.slice((page - 1) * pageSize, page * pageSize).flat();
  return { items, counts, page, pageSize, total: visible.length, hasMore: page * pageSize < visible.length };
}

export async function publicationManagement(database: SchemaDatabase, query: URLSearchParams, now: Date) {
  const values: string[] = [];
  const filters = ["a.history_removed_at IS NULL"];
  for (const [key, column] of [["storeId", "a.store_id"], ["platform", "s.platform"], ["productCode", "a.product_code"]] as const) {
    const value = query.get(key)?.trim();
    if (value) filters.push(column + " = $" + values.push(value));
  }
  const rows = await database.query<Entry>(`
    SELECT a.attempt_id AS id, a.created_at AS created, a.status, a.current_step AS step, a.control_state AS control,
      a.console_dismissed_at AS archived, f.stage, a.store_id AS store,
      CASE WHEN a.product_code IS NULL OR a.product_code = '' THEN 'draft:' || a.draft_id
        ELSE 'code:' || a.product_code END AS product,
      f.manual_required AS manual, settings.enabled,
      CASE WHEN f.stage IN ('ready_to_list', 'stock') AND f.can_list = 1 AND f.pending_action IS NULL THEN 1 ELSE 0 END AS ready
    FROM publication_attempts a JOIN target_stores s ON s.store_id = a.store_id
    LEFT JOIN first_listing_runs f ON f.attempt_id = a.attempt_id
    LEFT JOIN first_listing_stores settings ON settings.store_id = a.store_id
    WHERE ${filters.join(" AND ")} ORDER BY a.created_at DESC, a.attempt_id DESC`, values);
  const page = managementPage(rows, query, now);
  const ids = page.items.map(item => item.id);
  const focus = query.get("attemptId");
  const timeline = focus ? await database.query<{id: string; status: string; created: string; stage: string | null}>(`
    SELECT a.attempt_id AS id, a.status, a.created_at AS created, f.stage
    FROM publication_attempts a JOIN publication_attempts target ON target.attempt_id = $1
      AND a.store_id = target.store_id AND (a.attempt_id = $1 OR
        (a.product_code <> '' AND a.product_code = target.product_code))
    LEFT JOIN first_listing_runs f ON f.attempt_id = a.attempt_id
    WHERE a.history_removed_at IS NULL AND target.history_removed_at IS NULL
    ORDER BY a.created_at DESC, a.attempt_id DESC`, [focus]) : [];
  if (focus && timeline.length && !ids.includes(focus)) ids.push(focus);
  const tasks = await tasksForAttempts(database, ids, { eventAttemptIds: focus ? [focus] : [] });
  const history = await historyForAttempts(database, ids);
  const byId = new Map(history.map(item => [item.historyId, item]));
  const byTask = new Map(tasks.map(task => [task.attemptId, { ...task, history: byId.get(task.attemptId) }]));
  const items = page.items.flatMap(({ id, ...flags }) => {
    const task = byTask.get(id);
    return task ? [{ ...task, ...flags }] : [];
  });
  return { ...page, items, timeline, selected: focus ? byTask.get(focus) : undefined };
}
