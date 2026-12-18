import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { migrateAsyncLocalService } from "@commerce/service-runtime";
import { storeServiceDefinition } from "./definition.js";
import {
  createSheinOpenApiClient,
  createSheinOpenApiConfigFromEnv,
} from "./shein-openapi.js";
import { migrateStoreRecoveries } from "./store-recovery.js";
import {
  getStoreOpenApiCredentials,
  listStores,
  migrateStores,
  saveStoreOpenApiCredentials,
} from "./stores.js";

const rootEnvPath = resolve("../../.env");
if (existsSync(rootEnvPath)) {
  process.loadEnvFile(rootEnvPath);
}

const dataDir = resolve(process.env.STORE_DATA_DIR ?? "../../data/store-service");
const [command, storeArg, arg2, arg3] = process.argv.slice(2);

if (!command || command === "--help" || command === "-h") {
  printUsage();
  process.exit(0);
}

const config = createSheinOpenApiConfigFromEnv();
if (!config && command !== "list") {
  console.error("缺少 SHEIN_OPENAPI_APP_ID 或 SHEIN_OPENAPI_APP_SECRET，请先检查根目录 .env。");
  process.exit(1);
}

const client = config ? createSheinOpenApiClient(config) : undefined;

await migrateAsyncLocalService(storeServiceDefinition, { dataDir }, async (database) => {
  await migrateStores(database);
  await migrateStoreRecoveries(database);

  const stores = await listStores(database) as unknown as Array<{
    storeId: string;
    name: string;
    platformStoreId: string;
    openApi: { openKeyId: string; environment: string; authorizedAt: string } | null;
  }>;

  if (command === "list") {
    for (const store of stores) {
      const openApi = store.openApi;
      console.log(
        `${store.platformStoreId} (${store.name}) -> ${openApi ? `已授权 [${openApi.environment}] openKeyId=${openApi.openKeyId}` : "未授权 OpenAPI"}`,
      );
    }
    return;
  }

  const target = stores.find(
    (item) => item.platformStoreId === storeArg || item.storeId === storeArg || item.name === storeArg,
  );
  if (!target) {
    console.error(`未找到店铺：${storeArg ?? "(空)"}。可用店铺：${stores.map((s) => String(s.platformStoreId)).join(", ")}`);
    process.exit(1);
  }

  if (command === "auth-url") {
    if (!arg2) {
      console.error("用法: npm --workspace @commerce/store-service run shein:openapi -- auth-url <GS店铺ID> <回调URL>");
      process.exit(1);
    }
    const authorizeUrl = client!.buildAuthorizeUrl({
      redirectUrl: arg2,
      state: `store:${target.storeId}`,
    });
    console.log(`店铺: ${String(target.name)} (${String(target.platformStoreId)})`);
    console.log(`环境: ${client!.env}`);
    console.log(`授权链接:\n${authorizeUrl}`);
    return;
  }

  if (command === "exchange") {
    if (!arg2) {
      console.error("用法: npm --workspace @commerce/store-service run shein:openapi -- exchange <GS店铺ID> <tempToken>");
      process.exit(1);
    }
    const exchanged = await client!.exchangeTempToken(arg2);
    const saved = await saveStoreOpenApiCredentials(database, target.storeId, {
      openKeyId: exchanged.openKeyId,
      secretKey: exchanged.secretKey,
      environment: client!.env,
    }, new Date());
    console.log(`授权凭证已保存: ${String(target.platformStoreId)} openKeyId=${saved.openKeyId} (${saved.environment})`);
    try {
      const info = await client!.queryStoreInfo({
        openKeyId: exchanged.openKeyId,
        secretKey: exchanged.secretKey,
      });
      console.log("query-store-info 校验成功:", JSON.stringify(info));
    } catch (error) {
      console.warn("凭证已保存，但 query-store-info 校验失败:", error instanceof Error ? error.message : error);
    }
    return;
  }

  if (command === "set-creds") {
    if (!arg2 || !arg3) {
      console.error("用法: npm --workspace @commerce/store-service run shein:openapi -- set-creds <GS店铺ID> <openKeyId> <secretKey>");
      process.exit(1);
    }
    const saved = await saveStoreOpenApiCredentials(database, target.storeId, {
      openKeyId: arg2,
      secretKey: arg3,
      environment: client!.env,
    }, new Date());
    console.log(`凭证已写入: ${String(target.platformStoreId)} openKeyId=${saved.openKeyId} (${saved.environment})`);
    const info = await client!.queryStoreInfo({ openKeyId: arg2, secretKey: arg3 });
    console.log("query-store-info 校验成功:", JSON.stringify(info));
    return;
  }

  if (command === "test-orders") {
    const credentials = await getStoreOpenApiCredentials(database, target.storeId);
    if (!credentials) {
      console.error(`店铺 ${String(target.platformStoreId)} 尚未授权 OpenAPI。`);
      process.exit(1);
    }
    const hours = Math.max(1, Number(arg2 ?? 48) || 48);
    const to = new Date();
    const from = new Date(to.getTime() - hours * 60 * 60 * 1_000);
    const page = await client!.readOrders(credentials, {
      from: from.toISOString(),
      to: to.toISOString(),
    });
    console.log(`拉取成功（最近 ${hours} 小时，首页）：共 ${page.items.length} 条商品行，nextCursor=${page.nextCursor ?? "无"}`);
    if (page.items[0]) {
      console.log("首条示例:", JSON.stringify(page.items[0], null, 2));
    }
    return;
  }

  if (command === "test-returns") {
    const credentials = await getStoreOpenApiCredentials(database, target.storeId);
    if (!credentials) {
      console.error(`店铺 ${target.platformStoreId} 尚未授权 OpenAPI。`);
      process.exit(1);
    }
    const hours = Math.max(1, Number(arg2 ?? 72) || 72);
    const to = new Date();
    const from = new Date(to.getTime() - hours * 60 * 60 * 1_000);
    const page = await client!.readReturns(credentials, {
      from: from.toISOString(),
      to: to.toISOString(),
    });
    console.log(`售后单拉取成功（最近 ${hours} 小时，首页）：共 ${page.items.length} 条售后单，nextCursor=${page.nextCursor ?? "无"}`);
    if (page.items[0]) {
      console.log("首条示例:", JSON.stringify(page.items[0], null, 2));
    }
    return;
  }

  if (command === "test-categories") {
    const credentials = await getStoreOpenApiCredentials(database, target.storeId);
    if (!credentials) {
      console.error(`店铺 ${target.platformStoreId} 尚未授权 OpenAPI。`);
      process.exit(1);
    }
    const catalog = await client!.readCategories(credentials);
    const leafCount = catalog.categories.filter((c) => c.leaf).length;
    console.log(`类目树拉取成功: 共 ${catalog.categories.length} 个节点（末级类目 ${leafCount} 个），source=${catalog.source}`);
    const sample = catalog.categories.find((c) => c.id === "8735") ?? catalog.categories.find((c) => c.leaf);
    if (sample) console.log("示例类目:", JSON.stringify(sample, null, 2));
    return;
  }

  if (command === "test-rules") {
    const credentials = await getStoreOpenApiCredentials(database, target.storeId);
    if (!credentials) {
      console.error(`店铺 ${target.platformStoreId} 尚未授权 OpenAPI。`);
      process.exit(1);
    }
    const categoryId = arg2 || "8735";
    const scope = arg3 === "catalog" ? "catalog" : "publication";
    const rules = await client!.readRules(credentials, { categoryId, scope });
    console.log(`属性模板拉取成功 (categoryId=${categoryId}, scope=${scope}): 字段 ${rules.fields.length} 个（必填 ${rules.fields.filter((f) => f.required).length} 个），销售属性轴 ${rules.variantAxes?.length ?? 0} 个`);
    console.log("销售属性轴:", (rules.variantAxes ?? []).map((a) => `${a.label}(${a.id}, role=${a.role}, options=${a.options.length})`).join(", "));
    return;
  }

  if (command === "test-products") {
    const credentials = await getStoreOpenApiCredentials(database, target.storeId);
    if (!credentials) {
      console.error(`店铺 ${target.platformStoreId} 尚未授权 OpenAPI。`);
      process.exit(1);
    }
    const list = await client!.listOnlineProducts(credentials);
    console.log(`在售商品拉取成功: expectedCount=${list.expectedCount}, 实际返回 ${list.items.length} 件`);
    if (list.items[0]) console.log("首条示例:", JSON.stringify(list.items[0], null, 2));
    return;
  }

  if (command === "test-product") {
    const credentials = await getStoreOpenApiCredentials(database, target.storeId);
    if (!credentials) {
      console.error(`店铺 ${target.platformStoreId} 尚未授权 OpenAPI。`);
      process.exit(1);
    }
    let spu = arg2;
    let itemCode = arg3;
    if (!spu || !itemCode) {
      const list = await client!.listOnlineProducts(credentials);
      const first = list.items[0];
      if (!first) {
        console.error("该店铺当前没有在售商品。");
        process.exit(1);
      }
      spu = first.spu;
      itemCode = first.itemCode;
    }
    const snapshot = await client!.readOnlineProduct(credentials, { spu, itemCode });
    console.log(`商品详情拉取成功: ${snapshot.spu} (${snapshot.itemCode}), status=${snapshot.productStatus}, 尺码=${snapshot.sizes.join(",")}, 颜色数=${snapshot.colors.length}`);
    if (snapshot.colors[0]) console.log("首个颜色:", JSON.stringify(snapshot.colors[0], null, 2));
    return;
  }

  if (command === "test-warehouses") {
    const credentials = await getStoreOpenApiCredentials(database, target.storeId);
    if (!credentials) {
      console.error(`店铺 ${target.platformStoreId} 尚未授权 OpenAPI。`);
      process.exit(1);
    }
    const warehouses = await client!.listWarehouses(credentials);
    console.log(`仓库列表拉取成功: 共 ${warehouses.length} 个仓库`);
    for (const wh of warehouses) {
      console.log(`  - ${wh.warehouseName} (${wh.warehouseCode}) [${wh.saleCountryList.join(",")}]`);
    }
    return;
  }

  if (command === "test-doc-state") {
    const credentials = await getStoreOpenApiCredentials(database, target.storeId);
    if (!credentials) {
      console.error(`店铺 ${target.platformStoreId} 尚未授权 OpenAPI。`);
      process.exit(1);
    }
    let spu = arg2;
    if (!spu) {
      const list = await client!.listOnlineProducts(credentials);
      spu = list.items[0]?.spu;
      if (!spu) {
        console.error("请提供 SPU 参数，或确保店铺存在可查询商品。");
        process.exit(1);
      }
    }
    const states = await client!.queryDocumentState(credentials, [spu]);
    console.log(`审核状态查询成功 (spu=${spu}): 共 ${states.length} 条记录`);
    console.log(JSON.stringify(states, null, 2));
    return;
  }

  if (command === "test-discuss") {
    const credentials = await getStoreOpenApiCredentials(database, target.storeId);
    if (!credentials) {
      console.error(`店铺 ${target.platformStoreId} 尚未授权 OpenAPI。`);
      process.exit(1);
    }
    const statusNum = arg2 ? Number(arg2) : undefined;
    const discussStatus = statusNum && [1, 2, 3, 4, 5, 6].includes(statusNum)
      ? statusNum as 1 | 2 | 3 | 4 | 5 | 6
      : undefined;
    const result = await client!.queryDiscussList(credentials, {
      pageNum: 1,
      pageSize: 50,
      ...(discussStatus ? { discussStatus } : {}),
    });
    console.log(`议价待办拉取成功: 总计 ${result.count} 条，本页 ${result.items.length} 条`);
    if (result.items[0]) {
      console.log("首条示例:", JSON.stringify(result.items[0], null, 2));
    }
    return;
  }

  if (command === "test-publish-standard") {
    const credentials = await getStoreOpenApiCredentials(database, target.storeId);
    if (!credentials) {
      console.error(`店铺 ${target.platformStoreId} 尚未授权 OpenAPI。`);
      process.exit(1);
    }
    const categoryId = arg2 || "8735";
    const standard = await client!.queryPublishFillInStandard(credentials, { categoryId });
    console.log(
      `发布标准拉取成功 (categoryId=${categoryId}): language=${standard.defaultLanguage ?? "-"}, currency=${standard.currency ?? "-"}, 字段标准 ${standard.fillInStandardList.length} 条, 图片配置 ${standard.pictureConfigList.length} 条`,
    );
    if (standard.fillInStandardList.length) {
      const requiredKeys = standard.fillInStandardList.filter((item) => item.required).map((item) => item.fieldKey);
      console.log("必填字段:", requiredKeys.join(", ") || "(无显式标记)");
    }
    return;
  }

  if (command === "call") {
    if (!arg2) {
      console.error("用法: npm --workspace @commerce/store-service run shein:openapi -- call <GS店铺ID> <apiPath> [jsonBody]");
      process.exit(1);
    }
    const credentials = await getStoreOpenApiCredentials(database, target.storeId);
    if (!credentials) {
      console.error(`店铺 ${target.platformStoreId} 尚未授权 OpenAPI。`);
      process.exit(1);
    }
    const body = arg3 ? JSON.parse(arg3) as Record<string, unknown> : {};
    const result = await client!.postBusinessApi(credentials, arg2, body);
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.error(`未知命令: ${command}`);
  printUsage();
  process.exit(1);
});

function printUsage(): void {
  console.log([
    "SHEIN OpenAPI 店铺授权与联调工具：",
    "  list                                          查看本地店铺及 OpenAPI 授权状态",
    "  auth-url <GS店铺ID> <回调URL>                  生成生产授权链接",
    "  exchange <GS店铺ID> <tempToken>                用 tempToken 换取并保存店铺凭证 + 验证连通",
    "  set-creds <GS店铺ID> <openKeyId> <secretKey>   直接写入凭证 + 验证连通",
    "  test-orders <GS店铺ID> [小时数=48]             实测拉取一页生产订单",
    "  test-returns <GS店铺ID> [小时数=72]            实测拉取一页生产退货/售后单",
    "  test-categories <GS店铺ID>                     实测拉取生产类目树",
    "  test-rules <GS店铺ID> [类目ID=8735] [scope]    实测拉取类目属性模板",
    "  test-products <GS店铺ID>                       实测拉取在售商品列表",
    "  test-product <GS店铺ID> [spu] [itemCode]       实测拉取单个在售商品详情与库存",
    "  test-warehouses <GS店铺ID>                     实测拉取商家仓库列表",
    "  test-doc-state <GS店铺ID> [spu]                实测查询商品审核状态（只读）",
    "  test-discuss <GS店铺ID> [status=1..6]          实测查询商品议价待办（只读）",
    "  test-publish-standard <GS店铺ID> [类目ID=8735] 实测查询商品发布填写标准（只读）",
  ].join("\n"));
}
