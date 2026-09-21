// 复现「确认发布」弹窗的状态：按弹窗同一套判定（草稿 status === "ready"）检查每个预发布店铺。
// 用法：node .scratch/diagnose-publish/repro.mjs [platformProductId]
// 退出码 0 = 至少一个店铺可发布；1 = 全部不可发布（用户看到的症状）。
import { execSync } from "node:child_process";

const publishingPort = process.env.PUBLISHING_PORT ?? "4102";
const requestedProductId = process.argv[2] ?? "";

function readServiceToken(name) {
  const pid = execSync(`lsof -nP -iTCP:${publishingPort} -sTCP:LISTEN -t | head -1`).toString().trim();
  const environment = execSync(`ps eww -p ${pid}`).toString();
  const entry = environment.split(/\s+/).find((value) => value.startsWith(`${name}=`));
  if (!entry) throw new Error(`${name} is not set on the publishing service process`);
  return entry.slice(name.length + 1);
}

const token = readServiceToken("PUBLISHING_SERVICE_TOKEN");

async function get(path) {
  const response = await fetch(`http://127.0.0.1:${publishingPort}${path}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error(`${path} -> HTTP ${response.status}`);
  return await response.json();
}

const [productBody, placementBody, draftBody, storeBody] = await Promise.all([
  get("/v1/platform-products"),
  get("/v1/placement-tasks?limit=200"),
  get("/v1/drafts?limit=200"),
  get("/v1/target-stores"),
]);

const stores = new Map(storeBody.items.map((store) => [store.storeId, store]));
const drafts = new Map(draftBody.items.map((draft) => [draft.draftId, draft]));
const products = productBody.items.filter((product) =>
  requestedProductId ? product.platformProductId === requestedProductId : true);

let publishableProducts = 0;
for (const product of products) {
  const placements = placementBody.items.filter((task) => task.sourceProductId === product.sourceProductId);
  if (!placements.length) continue;
  const rows = placements.map((task) => {
    const draft = task.draftId ? drafts.get(task.draftId) : undefined;
    const store = stores.get(task.storeId);
    return {
      store: store?.name ?? task.storeId,
      storeConnection: store?.connectionStatus ?? "unknown",
      taskStatus: task.status,
      draftStatus: draft?.status ?? null,
      dialogLabel: draft?.status === "ready" ? "可发布" : draft ? `草稿待完善(${draft.status})` : "尚未生成店铺草稿",
    };
  });
  const ready = rows.filter((row) => row.dialogLabel === "可发布").length;
  if (ready > 0) publishableProducts += 1;
  console.log(`${product.platformProductId} ready=${ready}/${rows.length}`);
  for (const row of rows) console.log(`  - ${JSON.stringify(row)}`);
}

console.log(publishableProducts > 0 ? "RESULT: 有店铺可发布" : "RESULT: 全部不可发布");
process.exit(publishableProducts > 0 ? 0 : 1);
