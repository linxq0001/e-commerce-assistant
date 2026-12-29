# e-commerce-assistant 架构重构开发指南（Phase 3 – Phase 5）

> 本文档面向接手后续开发的 AI 工程师（Gemini）或研发人员，描述在完成云端模块化单体 `apps/api` 迁移后，如何继续推进 **Phase 3（单进程本地出站代理 `apps/local-agent`）**、**Phase 4（纯前端升级 `apps/web`）** 与 **Phase 5（生产割接与旧架构下线）**。
>
> - **当前基准分支**：`refactor/modular-monolith`
> - **当前基准提交**：`22afec3`
> - **关联 ADR**：
>   - `docs/adr/0024-consolidate-into-modular-monolith-and-local-agent.md`
>   - `docs/adr/0025-remove-jewelry-category-support.md`

---

## 1. 当前基线与强制约束

### 1.1 已完成进展（Phase 0 – Phase 2）

| 阶段 | 提交 | 内容摘要 |
| --- | --- | --- |
| Phase 0 | `bcf4cab` | 落盘 ADR-0024 / ADR-0025、`CONTEXT.md`、`AGENTS.md` |
| Phase 1 | `459ccd1` | 建立 `packages/contracts/`、`apps/api/` 基础框架、`platform` Schema 队列、`scripts/migrate-7db-to-1db.mts` |
| Phase 2A | `a1cfc76` | 迁移 `maintenance` 与 `settlement` 至 `apps/api/src/modules/` |
| Phase 2B | `95233d7` | 迁移 `collection`（移除 `jewelry` 类目规则） |
| Phase 2C | `9ecccd4` | 迁移 `store`（含 SHEIN OpenAPI、紫鸟绑定、浏览器任务入队、进程内 `maintenance`/`settlement` Port） |
| Phase 2D-1 | `c3e7405` | 迁移 `logistics`（妙手 OpenAPI、Excel 导入、`shopmell` 浏览器任务入队） |
| Phase 2D-2A | `9a6c8cd` | 迁移核心 `selection` 模块与进程内 `collection`/`settlement` Port |
| Phase 2D-2B | `1692d36` | 迁移 `selection` 自动选品与雷达（`auto-selection-*`、`radar/**`），5 个抓取/浏览器雷达命令默认入队 `platform.jobs` |
| Phase 2D-3A | `b4ed6db` | 合入 `@commerce/publishing-contracts` 至 `@commerce/contracts`，迁移 52 个非浏览器 `publishing` 领域模块，移除 4 条 `adult-fashion-jewelry.*` 规则 |
| Phase 2D-3B | `22afec3` | 迁移 `publishing` Hono 路由，实现进程内 `createInProcessSelectionPublishingPort` 消除模块间 HTTP 互调，接入 `publishing.batch.publish` 队列 |

### 1.2 当前已验证指标（Commit `22afec3`）

- `@commerce/contracts` 与 `@commerce/api` 的 `typecheck` 均退出码 `0`
- `npx eslint packages/contracts apps/api` 退出码 `0`
- 本机 Docker PostgreSQL 18 集成测试：**15 个测试文件 / 34 个测试用例全部通过**
- `npm run build --workspace @commerce/api` 构建成功
- `apps/api/src/modules/` 中**零** `playwright-core`、`cloakbrowser`、`@commerce/service-runtime`、`@commerce/publishing-contracts`、`http-db-rpc` 或 `jewelry` 残留

### 1.3 硬性技术约束（不得违反）

1. **单实例 PostgreSQL 18 架构**：固定使用单库下的 7 个领域 Schema（`collection`、`selection`、`publishing`、`store`、`settlement`、`maintenance`、`logistics`）与 `platform` Schema（`jobs`、`workers`、`media`）。**严禁**引入 SQLite、`http-db-rpc` 或 Supabase 遗留逻辑。
2. **严格的 TypeScript 编译配置**：所有 workspace 继承 `tsconfig.base.json`：
   - `strict: true`
   - `noUncheckedIndexedAccess: true`
   - `exactOptionalPropertyTypes: true`（可选属性请使用条件展开 `...(x !== undefined ? { x } : {})`）
   - `verbatimModuleSyntax: true`
   - `module: "NodeNext"` / `moduleResolution: "NodeNext"`（相对导入必须保留 `.js` 后缀）
   - 禁止使用 `any` 或 `@ts-ignore`
3. **保留业务范围**：保留 `1688`、`aliexpress`、`shein`（US `women_shoes` 与 `women_apparel`）、SHEIN OpenAPI、紫鸟 `ziniao`、CloakBrowser `cloak`、妙手/ShopMell `shopmell`、以及 `selection`/`radar`/`logistics`/`settlement`/`maintenance`。
4. **移除类目范围**：彻底移除成人时尚饰品（`adult-fashion-jewelry` / `jewelry`），不得在 `apps/local-agent` 或 `apps/web` 中重新引入或保留饰品规则/选项。
5. **代码质量与组件体积**：禁止重复逻辑；单文件职责单一；前端 UI 拆分后的单组件文件严格控制在 **≤ 400 行**。

### 1.4 常用验证命令（本机测试库）

```bash
# 类型检查 & Lint
npm run typecheck --workspace @commerce/contracts
npm run typecheck --workspace @commerce/api
npx eslint packages/contracts apps/api

# 运行 apps/api 集成测试（直连本机 PG18 commerce_test 库）
COMMERCE_TEST_POSTGRES_URL=postgresql://commerce:commerce@127.0.0.1:5432/commerce_test npx vitest run apps/api/tests

# 构建云端 API 产物
npm run build --workspace @commerce/api
```

---

## 2. Phase 3：单进程本地出站代理（`apps/local-agent/`）

### 2.1 目标

用单一 Mac 本地常驻出站进程 `apps/local-agent` 替代旧架构中的 5 个本地 worker（`collection-service`、`selection-service`、`store-service`、`publishing-service`、`logistics-service`），仅通过标准 **HTTPS Worker API** 与云端 `apps/api` 通信：

- 本地不监听公网端口、不反向代理入站流量、不直连云端 PostgreSQL；
- 按能力（`capabilities`）向 `/api/worker/jobs/claim` 拉取任务并上报进度/完成/失败/媒体字节；
- 本地承载所有必须在本机或本机局域网环境中运行的重资产/浏览器能力：Playwright、`cloakbrowser`、紫鸟浏览器（ZClaw）、1688 / AliExpress / SHEIN 页面抓取、ShopMell 自动化。

### 2.2 云端 Worker API 契约（已在 `apps/api/src/worker-api/routes.ts` 就绪）

认证中间件：`createWorkerAuthMiddleware`（[auth.ts](file:///Users/xiaoqiang/Documents/Code/ai/e-commerce-assistant/apps/api/src/middleware/auth.ts)）

- 请求头：`x-internal-token: <INTERNAL_API_TOKEN>` 或 `authorization: Bearer <INTERNAL_API_TOKEN>`
- 端点清单（基础路径 `/api/worker`）：

| 方法与路径 | 请求体 Zod Schema（`@commerce/contracts/src/jobs.ts`） | 用途 |
| --- | --- | --- |
| `POST /api/worker/heartbeat` | `workerHeartbeatRequestSchema` | 注册/续约本地 Worker 状态与已启用 capabilities |
| `POST /api/worker/jobs/claim` | `jobClaimRequestSchema` | 按 `workerId` + `capabilities` 原子领取一个 `queued` 任务并获取租约 |
| `POST /api/worker/jobs/:jobId/progress` | `jobProgressRequestSchema` | 上报执行阶段、百分比、检查点（`checkpoint`）、延长租约 |
| `POST /api/worker/jobs/:jobId/complete` | `jobCompleteRequestSchema` | 上报任务成功与 `result`（或交由服务端状态机收敛） |
| `POST /api/worker/jobs/:jobId/fail` | `jobFailRequestSchema` | 上报失败、`retryable` 或 `pausedAuth`（等待人工登录/验证码） |
| `POST /api/worker/media/upload` | `multipart/form-data` (`file`, optional `scope`) | 上传本地截图/下载图片/挑战凭证至云端 `platform.media` |
| `GET /api/worker/media/:mediaId` | Query/Path | 下载云端存储媒体字节 |

> 暂停与人工恢复闭环：当需要用户人工扫码登录或过验证码时，Worker 调用 `POST /api/worker/jobs/:jobId/fail`（设置中断状态为 `paused_auth`，附带 `recoveryUrl` 或截图上传后的 `mediaId`）；用户在控制面板完成恢复后，前端调用 `POST /api/control-plane/jobs/:jobId/resume`，云端将任务重新置回 `queued`，本地 Agent 领取后依据 `job.checkpoint` 续跑。

### 2.3 任务类型与能力矩阵（全量 17 种已入队任务）

以下为当前 `apps/api/src/modules/*` 实际向 `platform.jobs` 入队的全部 `type` 与 `capability`（移植源码清单同步列出）：

#### A. Collection 采集能力（`1688`、`aliexpress`、`shein`）
- **入队位置**：`apps/api/src/modules/collection/routes.ts`、`apps/api/src/modules/selection/ports.ts`
- **任务类型**：
  1. `collection.connect` — 打开对应平台本地持久化浏览器配置并检查/保持登录态
  2. `collection.batch.run` — 采集批量任务中的商品链接详情与图片/视频素材
  3. `collection.discovery.shein_search` — SHEIN 关键词/新品/促销/热销榜单竞品发现
  4. `collection.discovery.1688_image_search` — 1688 图搜同款候选货源
  5. `collection.discovery.1688_enrich_details` — 1688 货源详情页补充（价格、起订量、重量、包装尺寸、核心尺码覆盖）
- **旧版参考实现**：
  - `services/collection-service/src/browser-session.ts`
  - `services/collection-service/src/source-adapters.ts`
  - `services/collection-service/src/worker-runtime.ts`

#### B. Store 店铺与紫鸟能力（`ziniao`、`cloak`）
- **入队位置**：`apps/api/src/modules/store/routes/{browser-jobs,crud}.ts`、`apps/api/src/modules/publishing/ports.ts`
- **任务类型**：
  1. `store.connect` — 启动紫鸟或 CloakBrowser 店铺并核对店铺身份绑定
  2. `store.connection.recovery` — 登录失效自动打开恢复窗口并轮询连接恢复状态
  3. `store.open_publishing_page` — 打开目标店铺商品发布编辑器页面
  4. `store.confirm_authorization` — 确认本地浏览器弹窗/上传授权挑战
  5. `store.market_analysis` — 抓取 SHEIN US 商机中心关键词（`popular`、`fast_growing`）或热销榜单（`trending_products`）
- **旧版参考实现**：
  - `services/store-service/src/store-browser.ts`
  - `services/store-service/src/store-browser-actions.ts`
  - `services/store-service/src/ziniao-cli.ts`
  - `services/store-service/src/ziniao-browser.ts`
  - `services/store-service/src/ziniao-bound-page-runner.ts`
  - `services/store-service/src/ziniao-cn46-scripts.ts`
  - `services/store-service/src/ziniao-online-products.ts`
  - `services/store-service/src/ziniao-rules-scripts.ts`

#### C. Publishing 发布自动化（`ziniao`）
- **入队位置**：`apps/api/src/modules/publishing/routes/drafts.ts`
- **任务类型**：
  1. `publishing.batch.publish` — 批量执行草稿预检与 SHEIN 浏览器端多步骤填报/媒资上传/提审（10 个步骤：`editor_binding` -> `status_sync`，契约见 `packages/contracts/src/publishing.ts`）
- **旧版参考实现**：
  - `services/publishing-service/src/shein-publishing-adapter.ts`
  - `services/publishing-service/src/worker-runtime.ts`
  - `services/publishing-service/src/cloud-job-consumer.ts`

#### D. Logistics 采购物流自动化（`shopmell`）
- **入队位置**：`apps/api/src/modules/logistics/routes.ts`
- **任务类型**：
  1. `logistics.connect_system` — 连接 ShopMell 后台并校验会话状态
  2. `logistics.sync_run` — 同步采购入库与包裹物流追踪状态
  3. `logistics.import_inbound` — 导入入库单数据
  4. `logistics.bind_run` — 执行采购单与线上商品的绑定匹配
  5. `logistics.refresh_run` — 刷新待绑定清单与商品池状态
- **旧版参考实现**：
  - `services/logistics-service/src/browser-automation.ts`
  - `services/logistics-service/src/shopmell-bind-ai.ts`
  - `services/logistics-service/src/shopmell-product-creation.ts`
  - `services/logistics-service/src/shopmell-product-matcher.ts`
  - `services/logistics-service/src/worker-runtime.ts`

#### E. Selection Radar 异步命令（`ziniao`、`1688`、`shein`）
- **入队位置**：`apps/api/src/modules/selection/routes/radar.ts`
- **任务类型**：
  1. `selection.radar.command` — 执行雷达后台需要浏览器的 5 类命令（载荷包含 `{ method, path, body, requiredCapabilities }`）：
     - `POST /signals/refresh` & `POST /watchlist/inspect`（`ziniao`）
     - `POST /niches/dispatch` & `POST /runs/pull`（`1688`, `shein`）
     - `POST /runs/push`（`shein`）
- **旧版参考实现**：
  - `services/selection-service/src/cloud-job-consumer.ts`
  - `services/selection-service/src/worker-runtime.ts`

### 2.4 建议的 `apps/local-agent` 目录结构与实现步骤

```text
apps/local-agent/
├── package.json              # @commerce/local-agent (playwright-core, cloakbrowser, sharp, @commerce/contracts)
├── tsconfig.json             # extends ../../tsconfig.base.json
├── tsup.config.ts            # 构建入口 src/index.ts（external sharp/playwright-core/cloakbrowser）
├── src/
│   ├── config.ts             # 解析 API_BASE_URL, INTERNAL_API_TOKEN, WORKER_ID, ENABLED_CAPABILITIES, PROFILE_DIR
│   ├── worker-client.ts      # HTTPS 客户端封装 heartbeat / claim / progress / complete / fail / media upload
│   ├── runner.ts             # 主循环：心跳保活 + 并发互斥控制（单账号串行）+ 租约续期 + 优雅退出
│   ├── registry.ts           # job.type -> handler 分发注册表（含 Zod 载荷校验）
│   ├── capabilities/
│   │   ├── collection.ts     # 1688 / AliExpress / SHEIN 采集与发现执行器
│   │   ├── store-ziniao.ts   # 紫鸟 CLI / CDP + CloakBrowser 店铺恢复与市场分析
│   │   ├── publishing.ts     # SHEIN 多步骤发布适配器（支持 checkpoint 断点续跑）
│   │   ├── logistics.ts      # ShopMell 自动化与绑单执行器
│   │   └── radar.ts          # selection.radar.command 转发执行
│   └── index.ts              # CLI 启动入口
└── tests/
    ├── worker-client.test.ts
    ├── runner.test.ts        # 使用真实 apps/api (createApiApp) 验证领取 -> 上报进度 -> 暂停/恢复 -> 完成闭环
    └── registry.test.ts
```

#### 实现要点与坑点提示
1. **结果写回闭环**：务必确认每个执行器完成后的业务表写回边界——`local-agent` **不应直连数据库**。如果任务需要更新业务库表（例如把采集结果写入 `collection.source_products` 或把发布草稿状态更新到 `publishing.publication_attempts`），有两种标准模式，请在开工前在代码设计中统一：
   - **推荐模式（纯 HTTP 闭环）**：在 `apps/api/src/worker-api/` 中为各业务域补充轻量的结果回调接口（或扩展 `completeJob` 时按 `job.type` 分发到对应模块的 `handleWorkerResult` 处理器），使 `local-agent` 仅凭 `INTERNAL_API_TOKEN` 即可把结构化采集结果与上传后的 `mediaId` 回传给云端写入领域 Schema。
2. **Mac 浏览器互斥锁**：同一浏览器 Profile 目录或同一紫鸟店铺同一时刻只能运行一个浏览器任务，执行器必须保留进程内按 `profileDirectory` / `storeId` 的串行队列锁，避免损坏 Chromium Profile。
3. **验证门禁**：
   - `npm run typecheck --workspace @commerce/local-agent`
   - `npx eslint apps/local-agent`
   - `npx vitest run apps/local-agent/tests`（包含连跑真实 `apps/api` 测试实例端到端领取/完成测试）
   - `npm run build --workspace @commerce/local-agent`

---

## 3. Phase 4：纯前端升级与巨型组件拆分（`apps/web/`）

### 3.1 目标

1. 将 `apps/web` 升级为纯云端控制台：**彻底移除** `apps/web/src/app/api/**` 中代理调用 7 个微服务的 BFF Route Handlers，改为直接类型安全地访问 `apps/api`（`/api/*`）。
2. 引入现代 React 全家桶并统一数据层：
   - **Hono RPC Client**（`hc<AppType>`）直享 `@commerce/api` 的端到端类型推导
   - **TanStack Query**（`@tanstack/react-query`）管理服务端缓存、轮询（如队列进度/恢复状态）与乐观更新/失效刷新
   - **shadcn/ui** 风格基础组件 + **React Hook Form + Zod** 表单校验（复用 `@commerce/contracts` 中的 Zod Schema）
3. 将目前过大的前端巨型组件按领域与 UI 职责拆分到 **≤ 400 行 / 文件**。

### 3.2 路由映射（`apps/web` -> `apps/api`）

| 旧 BFF / 微服务路径 | 新 `apps/api` 统一路径前缀 |
| --- | --- |
| `collection-service` | `/api/collection/*` |
| `selection-service` (`/v1/*`, `/v2/radar/*`) | `/api/selection/*`, `/api/selection/auto-selection/*`, `/api/selection/radar/*` |
| `store-service` | `/api/stores/*`, `/api/browser-settings`, `/api/openapi/shein/callback` |
| `publishing-service` | `/api/publishing/*` |
| `settlement-service` | `/api/settlement/*` |
| `maintenance-service` | `/api/maintenance/*` |
| `logistics-service` | `/api/logistics/*` |
| 队列/节点监控 & 恢复 | `/api/control-plane/*` (`GET /health`, `GET /jobs`, `POST /jobs/:jobId/resume`) |

> 注意：`apps/api` 已配置 Control Plane Cookie / Bearer 鉴权（`CONTROL_PLANE_TOKEN_COOKIE = "eca_control_token"`），前端应提供轻量的认证拦截或通过 Next.js 同域反代/直连透传凭证；线上 `nginx` 可直接将 `/api/*` 转发给 `apps/api`，其余页面路由转发给 `apps/web`。

### 3.3 待拆分的巨型组件清单（当前实测行数）

以下组件目前均超过 400 行上限，Phase 4 必须逐一重构拆分：

| 当前组件路径 | 当前行数 | 建议拆分子模块 |
| --- | --- | --- |
| `apps/web/src/components/auto-selection-workspace.tsx` | **4,003 行** | 运行创建表单 / 运行列表与进度条 / 候选筛选与列表 / 候选详情与供应商绑定弹窗 / 定价沙盒与推进操作 |
| `apps/web/src/components/platform-product-spec-selector.tsx` | **2,363 行** | SKU 规格树与轴映射 / 颜色图片归属 / SKC 色块生成面板 / 价格库存批量编辑 |
| `apps/web/src/components/selection-radar/selection-radar-workbench.tsx` | **2,323 行** | 策略包配置面板 / 信号导入与趋势视图 / 蓝海赛道列表与下发 / 双引擎候选池 / 盯盘时间线 / 风险规则与结算权重校准 |
| `apps/web/src/components/platform-product-pool.tsx` | **1,377 行** | 草稿筛选与摘要头 / 状态徽标与操作栏 / 批量预检与队列状态展示 / 单品发布配置 |
| `apps/web/src/components/logistics-sync-panel.tsx` | **1,133 行** | ShopMell 连接状态卡片 / 同步与入库操作台 / 绑单匹配审核列表 / 运行日志时间线 |
| `apps/web/src/components/product-selection-list.tsx` | **666 行** | 选品查询工具栏 / 选品数据表 / 批量删除与导出操作 |
| `apps/web/src/components/publication-task-console.tsx` | **584 行** | 队列控制条 / 任务状态卡片 / 首次上架审核操作面板 |
| `apps/web/src/components/store-management-workspace.tsx` | **575 行** | 店铺列表与代理配置 / 紫鸟绑定与恢复弹窗 / 浏览器提供方切换 |
| `apps/web/src/components/app-navigation.tsx` | **563 行** | 侧边栏路由项配置 / 移动端抽屉 / 头部状态与 Worker 在线徽标 |
| `apps/web/src/components/platform-draft-batch-dialog.tsx` | **450 行** | 批量选择与预检校验摘要 / 队列提交确认步骤 |
| `apps/web/src/components/cn46-backfill-console.tsx` | **431 行** | CN46 回填搜索与预览 / 差异对比与提交确认 |

### 3.4 新增 Control Plane 状态面板（推荐）

在 `apps/web` 中增加本地代理与任务队列监控面板（调用 `/api/control-plane/health`、`/api/control-plane/jobs`、`/api/control-plane/jobs/:jobId/resume`），展示：
- 本地 `local-agent` 在线状态、活跃 `capabilities` 与最后心跳时间；
- 排队中 / 执行中任务进度；
- `paused_auth` 异常中断任务列表与「完成登录后恢复执行」按钮。

### 3.5 Phase 4 验证门禁

- `wc -l apps/web/src/**/*.tsx` 核验所有组件均 **≤ 400 行**
- `apps/web/src/app/api/**` 不再残留任何旧微服务 proxy（`COLLECTION_SERVICE_URL` 等 7 个环境变量彻底移除）
- `npm run typecheck --workspace @commerce/web`（即 `next typegen && tsc --noEmit`）通过
- `npx eslint apps/web` 通过
- `npm run build --workspace @commerce/web` 通过

---

## 4. Phase 5：生产割接、数据迁移与旧代码清理

### 4.1 生产数据库迁移（`eca-tokyo` PostgreSQL 18 `eca-postgres-postgres-1`）

1. **全量备份**：在执行任何迁移前，先在 `eca-tokyo` 对现有 7 个独立数据库执行 `pg_dump` 冷备份。
2. **预演校验**：使用 `scripts/migrate-7db-to-1db.mts` 将 7 个独立数据库无损导入单库单实例的 7 个领域 Schema，并运行行数量/外键/索引校验（参考测试 `apps/api/tests/migrate-7db-to-1db.test.ts`）。
3. **运行云端迁移**：执行 `apps/api/src/db/migrate.ts` 确保 `platform` 及所有 7 个领域 Schema 处于最新迁移版本。

### 4.2 工程与部署脚本更新

1. 更新根 `package.json`：
   - `workspaces` 收敛为 `["apps/*", "packages/*"]`
   - 更新 `dev`、`build`、`test`、`typecheck`、`migrate:all` 脚本（基于 `@commerce/contracts`、`@commerce/api`、`@commerce/local-agent`、`@commerce/web`）
   - 移除 7 个旧版 `migrate:*` 脚本与 `verify:supabase`
2. 更新 `scripts/dev.mjs` 与 `scripts/start.mjs` 为启动 `apps/api` + `apps/web`（及本地开发按需启动 `apps/local-agent`）。
3. 更新线上容器编排 / Systemd / Nginx 配置（`apps/api` 单后端进程 + `apps/web` 前端进程 + 本地 Mac 运行 `apps/local-agent`）。

### 4.3 彻底删除旧架构遗留代码

待线上稳定切换验证后，删除以下已废弃目录与文件：
- `services/*`（全部 7 个旧微服务目录）
- `packages/service-runtime/`
- `packages/publishing-contracts/`
- `scripts/verify-supabase-split.mjs`
- 所有与 `http-db-rpc`、7 端口网格（3101–3107 等）相关的遗留配置文件与 env 模板。

### 4.4 最终验收清单

- 全仓库 `npm run typecheck && npm run lint && npm test && npm run build` 全部退出码 `0`
- `! grep -rn "jewelry" apps/ packages/` 无匹配（ADR/历史说明外无业务代码引用）
- `! grep -rn "@commerce/service-runtime\|@commerce/publishing-contracts\|http-db-rpc" apps/ packages/` 无匹配
- 本地 Mac 启动 `apps/local-agent` 连接线上 `https://app.ecacloudlocal.dpdns.org/api/worker/*`，真实跑通：
  1. `store.connect` / 紫鸟连接验证
  2. `collection.batch.run` 商品采集入库
  3. `publishing.batch.publish` 草稿发布流程
  4. `logistics.sync_run` 采购物流同步

---

## 5. 交给 Gemini 的启动提示词模板

新开会话后，直接复制以下内容发送给 Gemini：

```text
请先完整阅读 docs/refactor-phase3-5-dev-guide.md 与 AGENTS.md，我们当前在 refactor/modular-monolith 分支（commit 22afec3）准备开始 Phase 3（apps/local-agent）的设计与实现。

请重点确认并优先向我对齐以下设计决策，确认后再进入编码：
1. local-agent 完成采集（collection.batch.run）、发现（collection.discovery.*）、雷达（selection.radar.command）或发布步进（publishing.batch.publish）后，通过 apps/api/src/worker-api/routes.ts 回写各领域表（如 collection.source_products、publishing.publication_attempts）的通用 Callback / Result-Handler 契约设计；
2. Mac 本地浏览器互斥锁、Ziniao CLI / CloakBrowser 会话复用与 paused_auth 断点恢复机制；
3. apps/local-agent 目录拆分方案与测试方案（直连 apps/api 测试实例）。
```
