# SHEIN OpenAPI 迁移评估与接入方案

本文档基于当前 `e-commerce-assistant` 代码库（`store-service`、`publishing-service`、`maintenance-service`、`settlement-service`）与 SHEIN 开放平台文档，梳理项目中可从浏览器自动化（紫鸟 ZClaw / CloakBrowser）切换为官方 OpenAPI 的接口范围、接入约束与分阶段迁移计划。

- [SHEIN 开发者文档（Developer Guide）](https://open.sheincorp.com/documents/system/dad0d1c7-be76-4b03-a735-4e23f012bdd9)
- [SHEIN API 文档（API Documentation）](https://open.sheincorp.com/documents/apidoc/detail/3001520)

## 1. 开发者平台接入与环境配置

### 1.1 账号类型与应用模式

- **开发者类型**：本项目为单商家私有部署，对应 **Seller Self-Developed（商家自研）**；若后续面向多主体商家提供服务需选 ISV。注意：开发者类型审核通过后不可更改。
- **应用类型（Cooperation Mode）**：项目当前主力业务为 SHEIN 美国站半托管（海外仓「零界限-美东JFK」、平台议价核价、供货价结算），应创建 **Semi-Managed（半托管）** 类型应用。若后续同时运营自营（Self-Operated）店铺，需按合作模式分别创建应用。

### 1.2 接口域名

| 环境 | 适用模式 | 接口域名 | 授权页地址 |
| :--- | :--- | :--- | :--- |
| 测试环境 | 全部 | `https://openapi-test01.sheincorp.cn` | `https://openapi-test01.sheincorp.cn/#/empower` |
| 生产环境 | Self-Operated / Semi-Managed | `https://openapi.sheincorp.com` | 控制台生成店铺授权链接 |
| 生产环境 | Fully-Managed / SHEIN-Operated / Other | `https://openapi.sheincorp.cn` | 控制台生成店铺授权链接 |

### 1.3 鉴权与两层密钥

1. **应用级密钥**：应用审核通过后，在控制台获取全局 `APP_ID` 与 `APP_secretKey`（审核期间不可用）。
2. **店铺级授权换 Key**：
   - 构造店铺授权链接，由目标店铺登录授权获取 `tempToken`。
   - 使用应用级 `APP_ID` 与 `APP_secretKey` 签名调用 `/open-api/auth/get-by-token`，换取该店铺专属的 `openKeyId` 与 `secretKey`。
3. **业务接口签名**：后续调用所有业务接口时，在请求头传入店铺级 `x-lt-openKeyId`、`x-lt-timestamp`（毫秒时间戳）与 `x-lt-signature`。

### 1.4 本机部署的关键前置条件

- **生产 IP 白名单**：调用生产环境 OpenAPI 必须将服务出口公网 IP 加入开放平台白名单。本项目当前运行在本机，若本地宽带为动态 IP，需在 `store-service` 的 OpenAPI 客户端中支持固定出口代理（如经轻量云服务器固定公网 IP 转发），再将该固定 IP 填入白名单。
- **API 权限包订阅**：应用过审后，在控制台 `Application Management → Application Details → API Permission Package` 核对商品、价格/议价、库存、订单、售后等权限包状态；未自动开通的需点击申请或提交工单。
- **测试店铺**：应用过审后控制台会自动分配测试店铺的 `openKeyId` 与 `secretKey`，可用于在切换真实店铺前完成签名与全链路接口验证。
- **Webhook（可选）**：需配置公网回调 URL 且测试与生产环境分别审核。在纯本地部署阶段可暂不接入，沿用现有手动触发与定时任务拉取机制即可。

## 2. 项目可替换接口对照

项目所有 SHEIN 卖家后台交互集中在 `store-service`，以下按调用方业务服务逐项对照：

### 2.1 订单结算（`settlement-service` → `store-service`）

| 现有路由与文件 | 当前实现方式 | 可替换的 SHEIN OpenAPI | 替换度与收益 |
| :--- | :--- | :--- | :--- |
| `POST /v1/stores/{storeId}/commerce/orders`（`shein-commerce.ts`） | 浏览器注入脚本调用 `/gsp/orderPlus/listOrder` + `listOrderItem` | `/open-api/order/order-list`、`/open-api/order/order-detail` | **完全替换**。单次详情最多查 30 单（QPS 300），可直接补齐当前置空的 `performanceServiceCharge`、`saleTax`、`estimatedIncome`、`costPrice` 与 `receiveMsg` 省市信息 |
| `POST /v1/stores/{storeId}/commerce/returns`（`shein-commerce.ts`） | 浏览器注入脚本调用 `/gsp/aftersalesOrder/list` | `/after-sales-order/list`、`/after-sales-order/details`、`/return-order/list`、`/return-order/details` | **完全替换**。后续还可扩展 `/finance/report-list`、`/finance/report-sales-detail`、`/finance/report-adjustment-detail`、`/finance/get-check-order-list` 辅助账单核对 |

### 2.2 商品规则与发布（`publishing-service` → `store-service`）

| 现有路由与文件 | 当前实现方式 | 可替换的 SHEIN OpenAPI | 替换度与收益 |
| :--- | :--- | :--- | :--- |
| `POST /v1/stores/{storeId}/category-catalog`（`shein-category-catalog.ts`） | 解析发布页 React Fiber 树与 DOM 逐级展开 | `/goods/query-category-tree`（可辅以 `/goods/image-category-suggestion`） | **完全替换**，消除页面导航与 20000 节点截断限制 |
| `POST /v1/stores/{storeId}/rules`（`ziniao-rules-scripts.ts`） | 浏览器调用 `/spmp/basic/query_attribute_templates` 与 DOM 扫描 | `/goods/query-attribute-template`、`/goods/query-publish-fill-in-standard`、`/goods/get-associated-attribute-rules`、`/goods/get-custom-attribute-permission-config`、`/goods/add-custom-attribute-value` | **完全替换**，并可用 `/goods/query-site-list`、`/goods/query-brand-list` 做发布前配置预检 |
| `POST /v1/stores/{storeId}/publication-steps/{step}`、`publication-form`、`publication-submit` | 10 步浏览器填表 + 紫鸟本地上传授权 `challenge` 弹窗 | `/goods/product/check-publish-permission`、`/goods/product/check-supplierSku-repeated`、`/goods/upload-pic`（或 `/goods/transform-pic`）、`/goods/product/publishOrEdit` | **完全替换**，摆脱分步填表、窗口占用和本地上传授权弹窗 |
| `POST /v1/stores/{storeId}/publication-status` | 浏览器查发布记录页匹配货号/标题 | `/goods/query-document-state`、`/goods/spu-info` | **完全替换**，精准获取审核状态与平台 SPU |

### 2.3 首次上架流程（`publishing-service` `first-listing-workflow.ts` → `store-service` `shein-first-listing.ts`）

| 现有动作/路由 | 当前实现方式 | 可替换的 SHEIN OpenAPI | 替换度与说明 |
| :--- | :--- | :--- | :--- |
| `POST /v1/stores/{storeId}/first-listing/warehouse` | `/spmp/inventory/query_merchant_warehouse` | `/msc/warehouse/list` | **完全替换**，校验「零界限-美东JFK」仓库代码 |
| `accept_quote` / `reject_quote`（核价议价） | 打开 `dpas/discuss-price/list` 解析议价表并点击同意/拒绝 | `/goods/discuss/query-discuss-list`、`/goods/discuss/process-discuss` | **完全替换**，直接查询议价单并提交处理结果 |
| `recolor`（移除 3 张垫图） | 编辑页 DOM 逐张点击删除图片并提交 | `/goods/product/check-edit-permission`、`/goods/product/partialEdit`（或 `publishOrEdit`） | **高概率可替换**，需实测删除图片后的审核流是否与后台“复色”一致 |
| `price`（改价） | 点击「成本修改」弹窗逐行填价 | `/goods/update-cost`（半托管供货价）或 `/openapi-business-backend/product/price/save`（自营销售价）；涨价原因查 `/goods/query-change-price-reason` | **完全替换** |
| `stock`（库存同步） | `/spmp/product/inventory/query` + `/spmp/product/inventory/update` | `/stock/stock-query`、`/stock/change-inventory/v2` | **完全替换** |
| `hold_listing` / `list`（暂缓上架与上架） | 打开「上下架」弹窗勾选/取消美国站 | `/goods/modify-skc-shelf` | **高概率可替换**，需实测是否支持 `hold_listing`（取消自动上架计划）语义 |

### 2.4 在售商品维护（`maintenance-service` → `store-service`）

| 现有路由与文件 | 当前实现方式 | 可替换的 SHEIN OpenAPI | 替换度与说明 |
| :--- | :--- | :--- | :--- |
| `POST /v1/stores/{storeId}/maintenance/online-products`（`ziniao-online-products.ts`） | `/spmp/product/list` + DOM 滚屏兜底 | `/goods/searchProduct`（或 `/openapi-business-backend/product/query`） | **完全替换** |
| `POST /v1/stores/{storeId}/maintenance/online-products/{spu}`（`ziniao-online-products.ts`） | `/spmp/product/get_product_detail` + 仓库接口 | `/goods/spu-info`、`/stock/stock-query`、`/msc/warehouse/list` | **完全替换** |
| `POST /v1/stores/{storeId}/maintenance/online-products/{spu}/cn46`（`ziniao-cn46-scripts.ts`） | 虚拟表格 DOM 增补 CN46、填件重尺与价格、草稿库存、提交后改库存 | `/goods-specs/check-modify-permission`、`/goods-specs/update`（或 `publishOrEdit`）、`/stock/change-inventory/v2` | **核心可替换**，需在测试店铺确认新增尺码同时写入件重尺的请求结构与审核行为 |

## 3. 不可替换的模块边界

- **商品采集（`collection-service`）**：面向 1688、AliExpress 及 `us.shein.com` 买家端公开商品页，用于选品和竞品分析。SHEIN OpenAPI 仅开放已授权自家店铺的商家后台数据，无法替代外部采集。
- **采购物流入库（`logistics-service`）**：对接妙手 ERP 与 ShopMell 货代入库系统，属于第三方外部系统，不在 SHEIN OpenAPI 覆盖范围内。

## 4. 架构改造注意点与待实测项

1. **双通道平滑过渡**：在 `store-service` 中按店铺维度保存 OpenAPI 凭证（`openKeyId` / `secretKey`、合作模式、环境配置），已授权店铺优先走 OpenAPI，未授权或个别暂未覆盖的页面动作（如 `hold_listing`）回落到现有浏览器通道。
2. **订单结算精度提升**：迁移 `shein-commerce.ts` 后，`settlement-service` 可直接获取订单级/商品级 `performanceServiceCharge`（履约服务费）与 `costPrice`，减少对人工导出补录及 21 元缺省尾程费的依赖。
3. **测试店铺优先验证的三项写入行为**：
   - `/goods/product/partialEdit` 删除 3 张垫图是否与后台“复色”等效。
   - `/goods/modify-skc-shelf` 是否支持在设置库存前阻断自动上架（`hold_listing`）。
   - `/goods-specs/update` 与 `/goods/product/publishOrEdit` 在已有 SPU 上增补 `CN46` 尺码、包装件重尺和供货价时的字段要求与审核耗时。

## 5. 分阶段迁移路线

1. **阶段一（零风险只读，收益最快）**
   - 在 `store-service` 封装 SHEIN OpenAPI 签名客户端、代理出口配置与店铺凭证存储（含 `/open-api/auth/get-by-token` 换 Key）。
   - 迁移 `commerce/orders`、`commerce/returns`、`category-catalog`、`rules`、`online-products`、`online-products/{spu}` 与仓库/库存读取。
2. **阶段二（高频轻量写操作）**
   - 迁移首次上架中的议价核价（`discuss`）、改价（`update-cost`）、库存更新（`change-inventory/v2`）、上下架（`modify-skc-shelf`）以及发布审核状态同步（`query-document-state`）。
3. **阶段三（重型表单替代）**
   - 使用 `upload-pic` + `publishOrEdit` 替换 10 步发布填表与本地上传授权弹窗。
   - 迁移首次上架复色（`partialEdit`）与在售商品 `cn46` 尺码回填。
