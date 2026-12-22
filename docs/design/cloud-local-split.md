# 云端控制面 + 本地执行面拆分改造方案

> 基线版本：`main` @ `8154831`（已包含最新自动选品、SKC 生成图与颜色分类回填、1688 以图搜款、紫鸟 CLI/浏览器集成与入库导出优化）

本方案将 `e-commerce-assistant` 从全本地一体化部署，拆分为 **云端控制面（Cloudflare Pages / Vercel + Supabase）** 与 **本地执行面（macOS + PM2 + 紫鸟 / 浏览器自动化）**，在不破坏现有微服务边界的前提下实现零成本云端访问与本地抗风控抓取。

## 1. 模块归属划分（按最新代码核对）

| 模块路径 | 部署位置 | 依据与改造要点 |
| :--- | :--- | :--- |
| `apps/web` | **云端**（Cloudflare Pages / Vercel） | 托管 Next.js 控制台（含最新 `auto-selection-workspace`、`selection-radar-workbench`、`image-lightbox` 及 API 路由）；将本地直连服务的同步抓取调用切换为写入 Supabase 任务表 + 状态轮询/Realtime；承接 SHEIN OAuth 回调。 |
| **PostgreSQL / Storage** | **云端**（Supabase） | 替代本地 Docker PostgreSQL 18；各服务 `migrate.ts` 使用 5432 直连（`DIRECT_URL`）执行迁移，运行时业务连接统一走 6543 Transaction Pooler（`DATABASE_URL`）；SKC 生成图与商品媒体可同步存入 Supabase Storage / Cloudflare R2。 |
| `services/store-service` | **本地执行面**（Mac + PM2） | **核心纠正**：包含 `ziniao-browser.ts`、`ziniao-cli.ts`、`ziniao-bound-page-runner.ts`、`store-browser.ts` 与 `shein-market-analysis.ts`，强依赖本机紫鸟桌面客户端会话，必须留在本地执行面（`shein-openapi.ts` 等纯 OpenAPI 能力后续可按需独立上云）。 |
| `services/collection-service` | **本地执行面**（Mac + PM2） | 包含 `browser-session.ts`、`alibaba-image-search.ts`、`shein-search-discovery.ts` 与 `shein-image-urls.ts`，强依赖本地持久化浏览器 Profile 与住宅宽带 IP。 |
| `services/selection-service`（Worker） | **本地执行面**（Mac + PM2） | 包含 `worker-runtime.ts`、`auto-selection-runner.ts` 与选品雷达 `shein-market-connector.ts`，长耗时轮询且强耦合本地 `collection-service` 与 `store-service`，留在本地轮询 Supabase 任务表。 |
| `services/publishing-service` | **本地执行面**（Mac + PM2） | 包含 `worker-runtime.ts`、`publishing-browser.ts`、`generated-skc-media.ts`、`media-color-backfill.ts` 与 `platform-draft-publication.ts`，涉及长耗时生图/文案队列、本地媒体处理及店铺发布链路，留在本地监听 Supabase 草稿与作业队列。 |
| `services/logistics-service`<br>`services/settlement-service`<br>`services/maintenance-service` | **云端**（Render / Cloudflare Workers）或 **按需保留本地** | 无紫鸟与浏览器自动化依赖的纯 HTTP/DB 服务（含最新入库导出路由与存储），可共享同一个 Supabase 数据库，按需迁往云端免费实例或整合进 `apps/web` API 路由。 |

## 2. 数据与通信解耦原则

1. **数据库统一上云**：将各服务的 `DATABASE_URL` 指向 Supabase（Pooler 6543 端口），迁移脚本使用 `DIRECT_URL`（5432 端口）。
2. **异步任务队列化**：前端在 `apps/web` 下发选品、采集、雷达分析、生图或上架指令时，仅写入 Supabase 对应作业表；本地 `store-service` / `collection-service` / `selection-service` / `publishing-service` 通过 PostgreSQL `FOR UPDATE SKIP LOCKED` 原子认领并写回结果。
3. **节点能力隔离**：涉及紫鸟客户端的任务标记为 `ziniao` 能力，仅由启动了紫鸟客户端的本机节点认领；遇到 1688 验证码或 `CollectionProfileBusyError` 时落库 `checkpoint` 并将状态置为 `paused_auth`，待人工处理后恢复。

## 3. 分阶段改造步骤

### Phase 1：数据库迁移至 Supabase（最小改动，不改业务逻辑）
- [ ] 在 Supabase 创建项目并获取 `DATABASE_URL`（6543）与 `DIRECT_URL`（5432）。
- [ ] 核对 `packages/service-runtime` 及各服务 `src/migrate.ts` 的数据库连接配置，确认兼容 Supabase SSL (`sslmode=require`)。
- [ ] 使用 `DIRECT_URL` 依次执行各服务的数据库迁移。

### Phase 2：本地执行面独立启动（PM2）
- [ ] 使用仓库根目录的 `ecosystem.local-worker.cjs` 统一拉起本地 `store-service`、`collection-service`、`selection-service` 与 `publishing-service` Worker。
- [ ] 配置 macOS 接电不休眠：`sudo pmset -c sleep 0 disksleep 0`，确保紫鸟客户端在同一图形桌面会话下常驻。
- [ ] 固定 `collection-service` 的浏览器 Profile 绝对路径，确保重启不掉 1688 登录态。

### Phase 3：`apps/web` 上云（Cloudflare Pages / Vercel）
- [ ] 检查 `apps/web/src/app/api/**` 与 `apps/web/src/lib/*-client.ts` 中所有指向 `localhost` 的调用，将同步抓取/执行调用改为读写 Supabase 队列与状态表。
- [ ] 配置 Supabase RLS 与单人账号鉴权，防止公网未授权访问。
- [ ] 将 SHEIN OAuth 回调地址切换为云端 HTTPS 域名。
