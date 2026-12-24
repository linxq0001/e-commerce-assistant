# 云端控制面 + 本地执行面拆分改造方案

> 基线版本：`main` @ `8154831`（已包含最新自动选品、SKC 生成图与颜色分类回填、1688 以图搜款、紫鸟 CLI/浏览器集成与入库导出优化）

本方案将 `e-commerce-assistant` 从全本地一体化部署，拆分为 **云端控制面（VPS + Docker Compose + Caddy + Supabase，或 Cloudflare Pages / Vercel + Supabase）** 与 **本地执行面（macOS + PM2 + 紫鸟 / 浏览器自动化）**，在不破坏现有微服务边界的前提下实现稳定公网访问与本地抗风控抓取。

## 1. 模块归属划分（按最新代码核对）

| 模块路径 | 部署位置 | 依据与改造要点 |
| :--- | :--- | :--- |
| `apps/web` | **云端**（VPS + Docker Compose + Caddy，或 Cloudflare Pages / Vercel） | 托管 Next.js 控制台（含最新 `auto-selection-workspace`、`selection-radar-workbench`、`image-lightbox` 及 API 路由）；将本地直连服务的同步抓取调用切换为写入 Supabase 任务表 + 状态轮询/Realtime；承接 SHEIN OAuth 回调。 |
| **PostgreSQL / Storage** | **云端**（Supabase） | 替代本地 Docker PostgreSQL 18；各服务 `migrate.ts` 使用 5432 直连（`DIRECT_URL`）执行迁移，运行时业务连接统一走 6543 Transaction Pooler（`DATABASE_URL`）；SKC 生成图与商品媒体可同步存入 Supabase Storage / Cloudflare R2。 |
| `services/store-service` | **双模式拆分**（云端 `store-service-cloud` + 本地 `eca-store-service`） | 通过 `STORE_SERVICE_MODE=cloud \| local \| all`（默认 `all`）隔离：`cloud` 模式部署于 VPS 固定 IP（仅承载 SHEIN OpenAPI、OAuth 换 token、店铺元数据、配额与图片缓存，禁止初始化紫鸟/CloakBrowser）；`local` 模式留在 Mac + PM2（仅承载 `ziniao-*`、`store-browser*`、`store-lanes`、`store-recovery`、`shein-market-analysis` 等本机浏览器能力）。 |
| `services/collection-service` | **本地执行面**（Mac + PM2） | 包含 `browser-session.ts`、`alibaba-image-search.ts`、`shein-search-discovery.ts` 与 `shein-image-urls.ts`，强依赖本地持久化浏览器 Profile 与住宅宽带 IP。 |
| `services/selection-service`（Worker） | **本地执行面**（Mac + PM2） | 包含 `worker-runtime.ts`、`auto-selection-runner.ts` 与选品雷达 `shein-market-connector.ts`，长耗时轮询且强耦合本地 `collection-service` 与 `store-service`，留在本地轮询 Supabase 任务表。 |
| `services/publishing-service` | **本地执行面**（Mac + PM2） | 包含 `worker-runtime.ts`、`publishing-browser.ts`、`generated-skc-media.ts`、`media-color-backfill.ts` 与 `platform-draft-publication.ts`，涉及长耗时生图/文案队列、本地媒体处理及店铺发布链路，留在本地监听 Supabase 草稿与作业队列。 |
| `services/logistics-service`<br>`services/settlement-service`<br>`services/maintenance-service` | **云端**（VPS + Docker Compose 内部网络 `eca-cloud`）或 **按需保留本地** | 无紫鸟与浏览器自动化依赖的纯 HTTP/DB 服务（含最新入库导出路由与存储），共享同一个 Supabase 数据库，通过 `Dockerfile.cloud` 与 `docker-compose.cloud.yml` 部署在云端内部网络供 `web` 调用。 |

## 2. 数据与通信解耦原则

1. **数据库统一上云**：将各服务的 `DATABASE_URL` 指向 Supabase（Pooler 6543 端口），迁移脚本使用 `DIRECT_URL`（5432 端口）。
2. **异步任务队列化**：前端在 `apps/web` 下发选品、采集、雷达分析、生图或上架指令时，仅写入 Supabase 对应作业表；本地 `store-service` / `collection-service` / `selection-service` / `publishing-service` 通过 PostgreSQL `FOR UPDATE SKIP LOCKED` 原子认领并写回结果。
3. **节点能力隔离**：涉及紫鸟客户端的任务标记为 `ziniao` 能力，仅由启动了紫鸟客户端的本机节点认领；遇到 1688 验证码或 `CollectionProfileBusyError` 时落库 `checkpoint` 并将状态置为 `paused_auth`，待人工处理后恢复。

## 3. 分阶段改造步骤

### Phase 1：数据库迁移至 Supabase（最小改动，不改业务逻辑）
- [x] 在 Supabase（东京区域）创建隔离联调项目并获取 `DATABASE_URL`（6543 Transaction Pooler）与 `DIRECT_URL`（5432 Session Pooler，兼容纯 IPv4 网络；联调配置独立保存在 `.run/supabase-link/.env`，不影响本地 PostgreSQL 18）。
- [x] 核对 `packages/service-runtime` 及各服务 `src/migrate.ts` 的数据库连接配置，已兼容 Supabase SSL（`sslmode=require`）、6543 Transaction Pooler（`pg_advisory_xact_lock` + `SET LOCAL search_path`）、`DIRECT_URL` 迁移直连与单库多 Schema 自动隔离。
- [x] 在 Supabase SQL Editor 执行 `docs/operations/supabase-rls-baseline.sql`（21 张核心表已启用 RLS，7 个 Schema 已加入 Data API `Exposed schemas`），并使用 `DIRECT_URL` 运行 `npm run migrate:all`（共建成 110 张表）与 `npm run verify:supabase` 验证通过。

### Phase 2：本地执行面独立启动（PM2）
- [x] 已补齐 `collection-service` / `selection-service` / `publishing-service` 的 `start:worker` 脚本，并更新 `ecosystem.local-worker.cjs` 统一拉起本地执行面服务与 Worker（默认加载根目录 `.env`，支持 `ENV_FILE=.run/supabase-link/.env` 隔离联调）。
- [x] 已在 `packages/service-runtime` 实现基于 `FOR UPDATE SKIP LOCKED` 的任务队列、节点心跳与能力标签隔离（`WORKER_ID` / `WORKER_CAPABILITIES`）以及 `paused_auth` + `checkpoint` 暂停恢复机制。
- [x] 已在 `collection-service` 支持通过 `BROWSER_PROFILE_DIR` 固定浏览器 Profile 绝对路径，防止重启丢失 1688 登录态。
- [ ] 配置 macOS 接电不休眠：`sudo pmset -c sleep 0 disksleep 0`，确保紫鸟客户端在同一图形桌面会话下常驻。

### Phase 3：云端控制面上云（VPS + Docker Compose + Caddy，可选 Cloudflare Pages / Vercel）
- [x] 已新增云端控制面队列客户端（`apps/web/src/lib/cloud-control-plane.ts`）及 `/api/control-plane/health`、`/api/control-plane/jobs`、`/api/control-plane/jobs/[jobId]/resume` 路由，支持读写 Supabase 任务队列与本地执行面节点心跳。
- [x] 已将采集批次、选品雷达触发指令与批量发布三条核心链路接入云端异步队列与本地 Worker 消费，并通过 `npm run verify:cloud-queue` 在东京 Supabase（6543 Pooler + Data API）端到端验证通过（含 `paused_auth` / `checkpoint` 恢复与能力标签隔离）。
- [x] 已新增单人令牌鉴权保护（`apps/web/src/proxy.ts`）与 Supabase RLS 基线脚本（`docs/operations/supabase-rls-baseline.sql`），并支持通过 `NEXT_PUBLIC_APP_URL` 配置 SHEIN OAuth 云端 HTTPS 回调域名。
- [x] 已补齐 VPS 云端部署编排文件（`Dockerfile.cloud`、`.dockerignore`、`docker-compose.cloud.yml`、`deploy/cloud/Caddyfile`），仅由 Caddy 暴露 80/443，并通过内部 `eca-cloud` 网络连接 `web`、`logistics-service`、`settlement-service` 与 `maintenance-service`；`packages/service-runtime` 已支持 `SERVICE_HOST=0.0.0.0` 容器监听覆盖。
- [ ] 在 VPS（建议 2C 4G）上配置 `.env` 与 `CLOUD_DOMAIN` DNS 解析，执行 `docker compose -f docker-compose.cloud.yml up -d --build`（或备选部署 `apps/web` 到 Cloudflare Pages / Vercel），并在 SHEIN 开放平台后台将 OAuth 回调地址切换为云端 HTTPS 域名。

## 4. `store-service` 双模式环境变量与路由约定

| 环境变量 | 适用范围 | 说明 |
| :--- | :--- | :--- |
| `STORE_SERVICE_MODE` | `store-service` | `cloud`（VPS 云端 OpenAPI）、`local`（Mac 紫鸟/浏览器）、`all`（默认，本地单机全量兼容）。 |
| `SHEIN_OPENAPI_SERVICE_URL` | `web`、`publishing-service`、`selection-service`、`settlement-service`、`maintenance-service` | SHEIN OpenAPI 类调用独立地址；未配置时自动回退到 `STORE_SERVICE_URL`。VPS 容器内指向 `http://store-service-cloud:4104`，本地 Mac 可指向 `https://<CLOUD_DOMAIN>/internal/store`。 |
| `CLOUD_STORE_SERVICE_URL` | `store-service`（`local` 模式） | 本地 `store-service` 收到已授权 OpenAPI 的店铺请求时，透明转发到云端 `store-service-cloud`（未配置时返回 `501 cloud_execution_required`）。 |
| `INTERNAL_API_TOKEN` | 云端 + 本地共享 | 云端 `store-service-cloud` 校验请求头 `X-Internal-Token`；各上游客户端配置后自动附带该头。 |

- **Caddy 内部反代**：`deploy/cloud/Caddyfile` 将 `/internal/store/*`（剥离前缀）反代到 `store-service-cloud:4104`。
- **SHEIN OAuth 回调路径**：`https://<CLOUD_DOMAIN>/stores/openapi/callback`（公网放行，`apps/web` 收到 `tempToken` 后通过内部网络调用 `store-service-cloud:4104/v1/stores/:storeId/openapi/exchange-token` 换取凭证）。
