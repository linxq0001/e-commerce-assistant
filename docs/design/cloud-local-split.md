# 云端控制面 + 本地执行面拆分改造方案

本方案将 `e-commerce-assistant` 从全本地一体化部署，拆分为 **云端控制面（Cloudflare Pages / Vercel + Supabase）** 与 **本地执行面（macOS + PM2 + 紫鸟 / 浏览器自动化）**，在不破坏现有微服务边界的前提下实现零成本云端访问与本地抗风控抓取。

## 1. 模块归属划分

| 模块路径 | 部署位置 | 改造要点 |
| :--- | :--- | :--- |
| `apps/web` | **云端**（Cloudflare Pages / Vercel） | 托管 Next.js 控制台与轻量 API 路由；将本地直连服务地址切换为云端网关或 Supabase 状态读写；承接 SHEIN OAuth 回调。 |
| **PostgreSQL / Storage** | **云端**（Supabase） | 替代本地 Docker PostgreSQL；各服务的 `migrate.ts` 使用 5432 直连执行迁移，运行时业务连接统一走 6543 Transaction Pooler。 |
| `services/collection-service` | **本地执行面**（Mac + PM2） | 包含 `browser-session.ts`、`alibaba-image-search.ts`、`shein-search-discovery.ts`，强依赖本地紫鸟客户端、持久化浏览器 Profile 与住宅宽带 IP。 |
| `services/selection-service`（Worker） | **本地执行面**（Mac + PM2） | 包含 `worker-runtime.ts` 与 `auto-selection-runner.ts`，长耗时轮询且强耦合 `collection-service-client.ts`，留在本地轮询 Supabase 任务表。 |
| `services/publishing-service` | **本地执行面**（或带固定 IP 的云端） | 若 SHEIN 开放平台校验出口 IP 白名单或需读取本地媒体文件，保留在本地通过 PM2 监听已审核草稿执行上架。 |
| `services/store-service`<br>`services/logistics-service`<br>`services/settlement-service`<br>`services/maintenance-service` | **云端**（Render / Cloudflare Workers）或 **按需保留本地** | 无浏览器与紫鸟依赖的纯 HTTP/DB 服务，可逐步迁往 Render 免费实例或合并入 `apps/web` API 路由，共享同一个 Supabase 数据库。 |

## 2. 数据与通信解耦原则

1. **数据库统一上云**：将各服务的 `DATABASE_URL` 指向 Supabase（Pooler 6543 端口），迁移脚本使用 `DIRECT_URL`（5432 端口）。
2. **异步任务队列化**：前端在 `apps/web` 下发选品/采集指令时，仅写入 Supabase 任务表（`status = 'pending'`）；本地 `selection-service` 和 `collection-service` 的 `worker-runtime.ts` 定时通过 `FOR UPDATE SKIP LOCKED` 认领任务并写回进度与结果。
3. **节点能力隔离**：涉及紫鸟客户端的任务标记为 `ziniao` 能力，仅由启动了紫鸟客户端的本机 Worker 认领；遇到 1688 验证码或 `CollectionProfileBusyError` 时落库 `checkpoint` 并将状态置为 `paused_auth`，待人工处理后恢复。

## 3. 分阶段改造步骤

### Phase 1：数据库迁移至 Supabase（最小改动，不改业务逻辑）
- [ ] 在 Supabase 创建项目并获取 `DATABASE_URL`（6543）与 `DIRECT_URL`（5432）。
- [ ] 核对 `packages/service-runtime` 及各服务 `src/migrate.ts` 的数据库连接配置，确认兼容 Supabase SSL (`sslmode=require`)。
- [ ] 使用 `DIRECT_URL` 依次执行各服务的数据库迁移。

### Phase 2：本地执行面独立启动（PM2）
- [ ] 使用仓库根目录的 `ecosystem.local-worker.cjs` 仅拉起本地抓取与选品 Worker。
- [ ] 配置 macOS 接电不休眠：`sudo pmset -c sleep 0 disksleep 0`。
- [ ] 固定 `collection-service` 的浏览器 Profile 绝对路径，确保重启不掉 1688 登录态。

### Phase 3：`apps/web` 上云（Cloudflare Pages / Vercel）
- [ ] 检查 `apps/web` 中所有指向 `localhost` 的服务调用，将同步抓取调用改为写入 Supabase 任务队列 + 轮询/Realtime 订阅。
- [ ] 配置 Supabase RLS 与单人账号鉴权，防止公网未授权访问。
- [ ] 将 SHEIN OAuth 回调地址切换为云端 HTTPS 域名。
