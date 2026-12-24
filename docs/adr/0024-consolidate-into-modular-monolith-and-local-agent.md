# 合并为云端模块化单体与单一本地出站 Agent

## Context

`e-commerce-assistant` 定位为单商家、单用户私有部署的电商辅助系统。早期为隔离依赖和浏览器运行态，系统拆分为 1 个 Next.js 前端（`apps/web`）、7 个独立 HTTP 微服务（`collection` / `selection` / `publishing` / `store` / `settlement` / `maintenance` / `logistics`）、7 个 PostgreSQL 18 逻辑库与 3 个本地 PM2 Worker。

随着业务演进，该拓扑暴露出显著维护成本：
1. 领域之间存在频繁跨服务网状调用，前端维护了上百个薄透传 `/api/**` BFF 路由与 7 套 HTTP Client。
2. 7 个服务全部使用裸 `node:http` 与裸 `pg` 拼接 SQL，缺乏统一路由、运行时参数校验与数据库迁移工具。
3. 云端与本地拆分引入了基于 HTTP 透传原始 SQL 与有状态数据库事务的 `http-db-rpc`，以及遗留的 Supabase 队列代码，增加了公网暴露面与运维复杂度。

## Decision

将系统收敛为 **“云端模块化单体（`apps/api`）+ 单一轻量本地出站 Agent（`apps/local-agent`）+ 纯前端（`apps/web`）”**：

1. **云端后端收口（`apps/api`）**：采用 Hono + Zod + TypeScript 整合 7 个领域的 HTTP API 与云端后台调度，进程内直接进行类型安全的模块调用；Caddy 将 `/api/*` 直接反代到 `apps/api`，移除 `apps/web/src/app/api/**` BFF 透传层，前端通过 Hono RPC (`hc<AppType>`) 与 TanStack Query 直接对接后端。
2. **PostgreSQL 18 单库多 Schema + Drizzle ORM**：遵循 ADR-0019 继续使用 PostgreSQL 18 单实例，将 7 个逻辑库合并为单库下的 7 个领域 Schema（`collection`、`selection`、`publishing`、`store`、`settlement`、`maintenance`、`logistics`）及统一的任务队列 Schema `platform`（`platform.jobs`、`platform.workers`），共享单一连接池并使用 Drizzle ORM 与版本化 SQL 迁移。
3. **单一本地出站 Agent（`apps/local-agent`）**：本地 Mac 仅保留 1 个零入站端口、零直连数据库的出站进程，通过强类型 HTTPS Job API（`heartbeat` / `claim` / `progress` / `complete` / `fail` / `media/upload`）消费云端 `FOR UPDATE SKIP LOCKED` 队列；同时保留紫鸟 ZClaw 与 CloakBrowser 双店铺提供方，均在本地 Agent 中按能力标签（`ziniao`、`cloak`、`1688`、`aliexpress`、`shein`、`shopmell`）执行。
4. **移除脆弱通信与历史残留**：彻底移除 `http-db-rpc` 与所有 Supabase 残留代码。

## Supersedes & Updates

- **取代**：ADR-0005（纯本地私有应用）、ADR-0008（采集与发布独立部署）、ADR-0013（独立店铺服务）、ADR-0021（独立平台商品维护服务）、ADR-0022（独立采购物流同步服务）中的“多进程独立 HTTP 部署与分库”部分，各领域的业务边界与职责隔离在 `apps/api/src/modules/*` 与 PG Schema 边界内继续保持。
- **适配**：ADR-0006 与 ADR-0015 继续有效，CloakBrowser 与紫鸟 ZClaw 统一由云端通过 `platform.jobs` 调度，并在 `apps/local-agent` 内运行。

## Consequences

- 部署容器从 10+ 个收敛为 4 个（`postgres`、`api`、`web`、`caddy`），本地 PM2 进程从 3 个收敛为 1 个。
- 跨领域事务与查询可在单个 PG18 实例内原子完成，开发时具备端到端 TypeScript 类型推导。
- 现有 7 个独立库需通过无损迁移脚本迁入单库 7 Schema。
