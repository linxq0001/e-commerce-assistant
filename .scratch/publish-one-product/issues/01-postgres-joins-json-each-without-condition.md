# 01 — PostgreSQL 拒绝没有连接条件的 json_each JOIN

Status: resolved

Type: task

## Problem

`packages/service-runtime/src/service-database.ts` 的 SQL 方言转换把 `JOIN json_each(...) alias`
改写成 `JOIN jsonb_array_elements(...) AS alias(value)`。SQLite 允许这种没有连接条件的 JOIN，
PostgreSQL 不允许，执行时报 `syntax error at or near "WHERE"`（SQLSTATE 42601）。

`storeSkusAreUnique`（`publishing-draft-readiness.ts`）正好使用了这种写法，因此**每一次**
「把平台商品内容写回店铺草稿」都会抛错。异常不是 `PublishingRequestError`，于是被
`publishPlatformDraft` 的兜底分支吞成 `publication_orchestration_failed`，
用户在界面上只看到「该店铺无法进入发布队列」，看不到真正原因。

## Evidence

- 线上记录：`platform_draft_publication_idempotency` 里
  `publication_orchestration_failed`，同时 `placement_tasks` 已生成、`publishing_drafts`
  只停在 version 1。
- 复现：直接调用 `dispatchPlatformProduct` 后打印真实堆栈，得到
  `error: syntax error at or near "WHERE"`，SQL 为 `JOIN jsonb_array_elements(...) AS sku(value) WHERE ...`。

## Answer

在 `normalizeSql` 的 `json_each` 规则之前增加一步：把 `JOIN json_each(` 改写成
`CROSS JOIN json_each(`，再交给原有的 `json_each` → `jsonb_array_elements` 规则，
最终得到合法的 `CROSS JOIN jsonb_array_elements(...) AS alias(value)`。

回归测试在 `packages/service-runtime/tests/sql-dialect.test.ts`。

## Comments

- 2026-09-14：修复后用同一路径复现确认 dispatch 不再抛错；`npm test`（449 个用例）与
  `npm run typecheck` 均通过。
