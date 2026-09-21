# 订单结算服务：导入官方订单与货代台账并归集收益

Status: resolved
Type: task

## 目标

实现 `settlement-service` 的第一个可用版本：导入官方订单导出文件与货代按日台账文件，按订单号与运单号关联，按货号读取选品记录取得采购价，输出订单收益报表。同时把服务接入统一前端和开发启动脚本。

## 验收

1. `POST /v1/imports/official-orders` 接收官方订单 xlsx 原始字节，返回导入记录与明细行数。
2. `POST /v1/imports/forwarder-ledger` 接收货代台账 xlsx 原始字节，识别收货日期与三个费用分项。
3. 同一文件重复导入不新增明细。
4. `GET /v1/order-profits` 返回已收货订单明细，包含采购价与收益；缺少选品记录的行收益为空并标注。
5. `GET /v1/order-profits` 同时返回未收货订单与已剔除的无效订单。
6. 服务通过选品服务只读 API 取采购价，不直接访问选品数据库。
7. 前端新增订单收益页面，可上传两类文件并展示报表。
8. `npm test`、`npm run typecheck`、`npm run lint`、`npm run build` 通过。

## 验证方式

用仓库外真实文件跑一遍：官方订单导出 38 行、货代 9 份台账 21 行，应得到 20 个包裹被货代收货、货代支出合计 1564.16 元、2 个退款订单被剔除。

## Comments

## Answer

已实现并验证。新增 `settlement-service`（端口 4105，逻辑库 `settlement`），规格见 `../spec.md`。

实现内容：

- 导入：`POST /v1/imports/official-orders` 与 `POST /v1/imports/forwarder-ledger` 接收 xlsx 原始字节，`x-file-name` 传原文件名。服务自己解析 xlsx（`src/xlsx.ts`，fflate 解压 + 工作表 XML），官方导出用内联字符串、货代台账用共享字符串表都已覆盖。
- 关联：订单号 ↔ 台账线上订单号为主键，国际物流单号 ↔ 官方运单号用于回填台账里线上订单号为空的行走；货号 ↔ 选品 `product_code` 取得采购价与国内运费。
- 归集：`GET /v1/order-profits` 返回已收货明细（含货代支出三项分项与采购价、收益）、未收货订单、无效订单、按收货日与按货号汇总。无效订单（用户已退款）不进入收益统计。
- 幂等：官方订单导出按文件摘要与「最新快照整体替换」处理；货代台账按文件摘要幂等，收货记录以「货代内部订单号 + 货代商品编码 + 收货日期」去重，重发重存都不会重复计费。
- 前端：新增 `/orders` 订单收益页（导航「结算」分组），可上传官方订单与多份货代台账，展示汇总、已收货明细、按收货日、按货号、未收货、无效订单与导入记录。

验证：

- `npm test` 683 通过（新增 11 个结算服务测试、4 个页面测试）。
- `npm run typecheck`、`npm run build` 通过；`npm run lint` 仅剩 `platform-product-spec-selector.tsx` 里本次改动之前就存在的 1 个 error。
- 用仓库外的真实文件跑通全链路（`.scratch/order-profit/verify-live.sh`）：官方订单 38 行、货代 9 份台账 21 行，实际 Postgres + 跨服务取价，得到货代已收货 20 单 / 20 包裹 / 21 件、货代支出 1564.16 元、商品成本 964.10 元、收益 1652.07 元，未收货 10 单、无效订单 2 单（7 行）、缺价行 0；`/orders` 页面渲染出同样的数字。
