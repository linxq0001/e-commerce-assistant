# 以 PostgreSQL 单实例四逻辑库作为唯一运行数据库

## Context

四个服务原先各自使用 `data/` 下的 SQLite 文件。2026-09-10 至 09-14 期间它们迁移到本机 PostgreSQL 18 单实例（`compose.yaml` 固定镜像 `postgres:18-bookworm`），每个服务一个逻辑数据库（`collection`、`selection`、`publishing`、`store`），数据保存在 named volume `postgres-data`，旧 SQLite 文件作为回退副本保留。迁移已经完成，用户确认以当前这一套 PostgreSQL 配置作为长期选择。

`packages/service-runtime/src/service-database.ts` 在缺少 `*_DATABASE_URL` 时会打开 `data/<service>.sqlite`。这个分支现在只服务单元测试和一次性历史数据迁移，但它的存在很容易让后续改动把运行库悄悄退回 SQLite，或者在 SQLite 上继续加方言相关逻辑，让备份边界、并发基础和数据来源分裂成两套。

## Decision

把「PostgreSQL 18 单实例 + 每服务一个逻辑库」固定为唯一运行数据库方案：

- 运行数据库是 `compose.yaml` 提供的 PostgreSQL 18；四个逻辑库固定为 `collection`、`selection`、`publishing`、`store`，每个服务只写自己的库，不共享表。
- 服务的连接串来自带服务前缀的 `*_DATABASE_URL`（`COLLECTION_`、`SELECTION_`、`PUBLISHING_`、`STORE_`），这是运行时的唯一入口。
- `openServiceDatabase` 的 SQLite 分支只用于单元测试和一次性历史数据迁移，不得承载新的运行行为或新的迁移步骤；运行系统不依赖它。
- 更换数据库产品、主版本或逻辑库划分（包括换回 SQLite）必须由用户明确同意，并新增 ADR 记录，不得在实现其他需求时顺带变更。

## Consequences

- 数据存储、备份边界和并发基础保持单一答案：`postgres-data` volume 是唯一需要备份的运行数据源，采集媒体和浏览器 Profile 仍在宿主机 `data/`。
- 涉及数据库行为的改动在 PostgreSQL 上验证；SQLite 兼容路径只保证测试可运行，不作为特性目标。
- 单元测试仍然可以不启动 PostgreSQL，用临时目录走 SQLite 分支。
- 出现 SQL 方言分歧（例如 `json_each` 与 `jsonb`、`pg_advisory_lock`）时在运行时适配层解决，不通过更换数据库规避。
