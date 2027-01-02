import { Hono } from "hono";
import { z } from "zod";
import type { SchemaDatabase } from "../../db/schema-db.js";
import { MaintenanceRequestError } from "./errors.js";
import { runBulkOperationJob } from "./operations-runner.js";
import {
  createBulkOperationJob,
  createRetryBulkOperationJob,
  getBulkOperationJob,
  listBulkOperationJobs,
} from "./store.js";
import type {
  MaintenanceCatalogPort,
  MaintenanceStorePort,
} from "./types.js";

export interface OperationsRoutesOptions {
  database: SchemaDatabase;
  storePort: MaintenanceStorePort;
  catalogPort?: MaintenanceCatalogPort;
  now?: () => Date;
}

const matchBodySchema = z.object({
  storeIds: z.array(z.string().min(1)).optional(),
  tokens: z.array(z.string().min(1)).max(1000),
});

const jobItemSchema = z.object({
  storeId: z.string().min(1),
  storeName: z.string().default(""),
  spu: z.string().default(""),
  skc: z.string().default(""),
  productCode: z.string().default(""),
  title: z.string().default(""),
  before: z.record(z.string(), z.unknown()).nullable().default(null),
  after: z.record(z.string(), z.unknown()).nullable().default(null),
  payload: z.record(z.string(), z.unknown()).default({}),
});

const createJobSchema = z.object({
  operationType: z.enum(["shelf_change", "update_inventory", "update_title", "update_price"]),
  summary: z.string().min(1).max(200),
  params: z.record(z.string(), z.unknown()).default({}),
  items: z.array(jobItemSchema).min(1).max(500),
});

function parseOptionalNumber(raw: string | undefined): number | undefined {
  if (!raw || !raw.trim()) return undefined;
  const num = Number(raw);
  return Number.isFinite(num) ? num : undefined;
}

function parseCsvList(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  return [...new Set(raw.split(",").map((part) => part.trim()).filter(Boolean))];
}

export function createOperationsRoutes(options: OperationsRoutesOptions) {
  const { database, storePort, catalogPort } = options;
  const now = options.now ?? (() => new Date());
  const activeJobs = new Set<string>();

  const requireCatalog = () => {
    if (!catalogPort) {
      throw new MaintenanceRequestError("catalog_unavailable", "商品目录服务未配置。", 503);
    }
    return catalogPort;
  };

  const scheduleJob = (jobId: string) => {
    if (activeJobs.has(jobId)) return;
    activeJobs.add(jobId);
    queueMicrotask(
      () =>
        void runBulkOperationJob({
          database,
          jobId,
          storePort,
          ...(catalogPort ? { catalogPort } : {}),
          now,
        })
          .catch(() => undefined)
          .finally(() => activeJobs.delete(jobId)),
    );
  };

  return new Hono()
    .get("/products", async (c) => {
      const catalog = requireCatalog();
      const storeIds = parseCsvList(c.req.query("storeIds"));
      const rawShelf = c.req.query("shelfStatus");
      const shelfStatus =
        rawShelf === "all" || rawShelf === "offline" || rawShelf === "online" ? rawShelf : "online";
      const rawStock = c.req.query("stockFilter");
      const stockFilter =
        rawStock === "out_of_stock" || rawStock === "has_stockout_size" ? rawStock : "all";
      const q = c.req.query("q")?.trim() || undefined;
      const minPrice = parseOptionalNumber(c.req.query("minPrice"));
      const maxPrice = parseOptionalNumber(c.req.query("maxPrice"));
      const minInventory = parseOptionalNumber(c.req.query("minInventory"));
      const maxInventory = parseOptionalNumber(c.req.query("maxInventory"));
      const page = parseOptionalNumber(c.req.query("page")) ?? 1;
      const pageSize = parseOptionalNumber(c.req.query("pageSize")) ?? 50;

      const [stores, result] = await Promise.all([
        storePort.listStores(),
        catalog.queryProducts({
          ...(storeIds.length > 0 ? { storeIds } : {}),
          shelfStatus,
          ...(q ? { q } : {}),
          ...(minPrice !== undefined ? { minPrice } : {}),
          ...(maxPrice !== undefined ? { maxPrice } : {}),
          ...(minInventory !== undefined ? { minInventory } : {}),
          ...(maxInventory !== undefined ? { maxInventory } : {}),
          stockFilter,
          page,
          pageSize,
        }),
      ]);

      const statByStore = new Map(result.storeStats.map((stat) => [stat.storeId, stat]));
      const storeOptions = stores
        .filter((store) => store.platform === "shein-us-marketplace")
        .map((store) => {
          const stat = statByStore.get(store.storeId);
          return {
            storeId: store.storeId,
            storeName: store.name,
            openApiReady: Boolean(store.openApiReady),
            connectionStatus: store.connectionStatus ?? "",
            onlineCount: stat?.onlineCount ?? 0,
            offlineCount: stat?.offlineCount ?? 0,
            totalCount: stat?.totalCount ?? 0,
            lastSyncedAt: stat?.lastSyncedAt ?? null,
          };
        });

      return c.json(
        {
          items: result.items,
          total: result.total,
          page: result.page,
          pageSize: result.pageSize,
          stores: storeOptions,
        },
        200,
      );
    })
    .post("/products/match", async (c) => {
      const catalog = requireCatalog();
      const rawBody = await c.req.json().catch(() => null);
      const parsed = matchBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw new MaintenanceRequestError("invalid_request", "批量匹配参数格式不正确。", 400);
      }
      const matched = await catalog.matchProductsByCodes({
        ...(parsed.data.storeIds?.length ? { storeIds: parsed.data.storeIds } : {}),
        tokens: parsed.data.tokens,
      });
      return c.json(matched, 200);
    })
    .get("/warehouses", async (c) => {
      const storeIds = parseCsvList(c.req.query("storeIds"));
      if (storeIds.length === 0) {
        return c.json({ stores: [] }, 200);
      }
      const results = await Promise.all(
        storeIds.map(async (storeId) => {
          if (!storePort.listWarehouses) {
            return { storeId, warehouses: [], error: "未配置仓库查询接口。" };
          }
          try {
            const warehouses = await storePort.listWarehouses(storeId);
            return { storeId, warehouses, error: null };
          } catch (error) {
            return {
              storeId,
              warehouses: [],
              error: error instanceof Error ? error.message : "读取仓库失败。",
            };
          }
        }),
      );
      return c.json({ stores: results }, 200);
    })
    .get("/jobs", async (c) => {
      const limit = parseOptionalNumber(c.req.query("limit")) ?? 30;
      const items = await listBulkOperationJobs(database, limit);
      return c.json({ items }, 200);
    })
    .get("/jobs/:jobId", async (c) => {
      const job = await getBulkOperationJob(database, c.req.param("jobId"), true);
      if (!job) {
        throw new MaintenanceRequestError("job_not_found", "找不到批量操作任务。", 404);
      }
      return c.json({ job }, 200);
    })
    .post("/jobs", async (c) => {
      const rawBody = await c.req.json().catch(() => null);
      const parsed = createJobSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw new MaintenanceRequestError("invalid_request", "批量操作参数格式不正确。", 400);
      }
      const { operationType, summary, params } = parsed.data;
      let items = parsed.data.items;

      if (operationType === "update_title") {
        const seenSpu = new Set<string>();
        items = items.filter((item) => {
          const key = `${item.storeId}::${item.spu}`;
          if (!item.spu || seenSpu.has(key)) return false;
          seenSpu.add(key);
          return true;
        });
        if (items.length === 0) {
          throw new MaintenanceRequestError("invalid_request", "没有可提交的有效 SPU 标题修改项。", 400);
        }
      }

      const storeIds = [...new Set(items.map((item) => item.storeId))];
      const availableStores = await storePort.listStores();
      const storeMap = new Map(availableStores.map((store) => [store.storeId, store]));
      for (const storeId of storeIds) {
        const store = storeMap.get(storeId);
        if (!store) {
          throw new MaintenanceRequestError("store_not_found", `找不到店铺 ${storeId}。`, 404);
        }
        if (!store.openApiReady) {
          throw new MaintenanceRequestError(
            "shein_openapi_authorization_required",
            `店铺「${store.name}」尚未完成 SHEIN OpenAPI 授权。`,
            409,
          );
        }
      }

      const job = await createBulkOperationJob(
        database,
        {
          operationType,
          storeIds,
          summary,
          params,
          items,
        },
        now(),
      );
      scheduleJob(job.jobId);
      return c.json({ job }, 202);
    })
    .post("/jobs/:jobId/retry-failed", async (c) => {
      const parentJobId = c.req.param("jobId");
      const retryJob = await createRetryBulkOperationJob(database, parentJobId, now());
      if (!retryJob) {
        throw new MaintenanceRequestError("no_failed_items", "该任务不存在或没有可重试的失败项。", 409);
      }
      scheduleJob(retryJob.jobId);
      return c.json({ job: retryJob }, 202);
    });
}
