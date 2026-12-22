# 1688 开放平台开发文档

## 应用文档与核对范围

- 应用 AppKey 为 `2412357`。开发者后台截图显示，应用为企业自用，所属场景为「买家对接」，状态为「开发测试中」，页面显示应用流量额度为 5,000 次/天。AppSecret 和用户授权令牌通过服务端密钥配置注入。
- 应用已关联「采购解决方案（买家自用版）」。后台显示方案「生效中」，生效日期为 2026-12-20，过期日期为 2027-12-20。
- 原链接的目录参数为 `id=624398`。公开目录返回空列表。该应用关联的解决方案、已开通 API 及单接口额度以开发者后台为准。[原始文档链接](https://open.1688.com/api/apidoclist.htm?spm=a260s.develop-app-detail-overview.0.0.4aa14fafowBS4f&id=624398) · [公开目录响应](https://open.1688.com/api/data/getAopApiListByCategory.json?aopApiCategory=624398)
- 下文选录公开目录内与商品查询、买家订单和物流相关的接口。接口及参数已通过官方详情核对。

## 买家自用版商品查询

方案 3.9 的「获取商品信息」清单包含 `com.alibaba.product/alibaba.product.simple.get`（版本 `1`）。该付费接口可按商品 ID 查询曾经采购过的商家所售商品的基础信息，用于 ERP 数据关联。必填入参为 `productID`、`webSite`（填 `1688`），主要返回字段为 `productInfo`。公开方案清单未列出可按任意商品 ID 查询完整详情的接口。[官方采购解决方案](https://open.1688.com/solution/detail?key=1613638539385&category=BuyerPurchase) · [官方接口详情](https://open.1688.com/api/apidocdetail.htm?id=com.alibaba.product:alibaba.product.simple.get-1)

使用 AppKey `2412357` 和用户授权令牌查询示例商品 `619899292404`，网关返回 HTTP 400、`gw.NoUsageLeftError`（`SLA bill has no usage left`），未返回商品信息。请求 ID 为 `21669fb1mwukd6jy-374000663`。

## 公开 API 目录

| 能力 | 官方入口 |
| --- | --- |
| 商品类目 | [类目](https://open.1688.com/api/overview.htm?id=category_new) |
| 商品查询与维护 | [产品](https://open.1688.com/api/overview.htm?id=product_new) |
| 下单、订单查询与地区码 | [交易](https://open.1688.com/api/overview.htm?id=trade_new) |
| 运单、轨迹与发货 | [物流](https://open.1688.com/api/overview.htm?id=Logistics_NEW) |
| 旺铺与会员 | [旺铺](https://open.1688.com/api/overview.htm?id=photobank_new) · [会员](https://open.1688.com/api/overview.htm?id=member) |
| 大企业采购 | [大企业采购](https://open.1688.com/api/overview.htm?id=purchase_integrate) |

## 常用查询接口

| 场景 | 命名空间 | API（版本均为 `1`） | 主要入参 | 主要返回字段 |
| --- | --- | --- | --- | --- |
| 获取自有商品 | `com.alibaba.product` | [alibaba.product.get](https://open.1688.com/api/apidocdetail.htm?aopApiCategory=product_new&id=com.alibaba.product:alibaba.product.get-1) | 必填 `productID`（Long）；可选 `webSite`、`scene` | `productInfo`、`bizGroupInfos` |
| 买家订单列表 | `com.alibaba.trade` | [alibaba.trade.getBuyerOrderList](https://open.1688.com/api/apidocdetail.htm?aopApiCategory=trade_new&id=com.alibaba.trade:alibaba.trade.getBuyerOrderList-1) | 可选 `page`、`pageSize`、`createStartTime`、`createEndTime`、`modifyStartTime`、`modifyEndTime`、`orderStatus`、`orderIds` | `result`（订单列表）、`totalRecord` |
| 买家订单详情 | `com.alibaba.trade` | [alibaba.trade.get.buyerView](https://open.1688.com/api/apidocdetail.htm?aopApiCategory=trade_new&id=com.alibaba.trade:alibaba.trade.get.buyerView-1) | 必填 `webSite`、`orderId`（Long）；可选 `includeFields` | `result`（订单详情）、`success` |
| 买家物流单 | `com.alibaba.logistics` | [alibaba.trade.getLogisticsInfos.buyerView](https://open.1688.com/api/apidocdetail.htm?aopApiCategory=Logistics_NEW&id=com.alibaba.logistics:alibaba.trade.getLogisticsInfos.buyerView-1) | 必填 `webSite`、`orderId`（Long）；可选 `fields` | `result`（物流单列表）、`success` |
| 买家物流轨迹 | `com.alibaba.logistics` | [alibaba.trade.getLogisticsTraceInfo.buyerView](https://open.1688.com/api/apidocdetail.htm?aopApiCategory=Logistics_NEW&id=com.alibaba.logistics:alibaba.trade.getLogisticsTraceInfo.buyerView-1) | 必填 `webSite`、`orderId`（Long）；可选 `logisticsId`（String） | `logisticsTrace`、`success` |

## 调用约定

- 上表五个接口均要求传入用户授权令牌 `access_token` 和请求签名 `_aop_signature`。接口详情把 `_aop_timestamp` 标为可选。[买家订单详情的系统入参](https://open.1688.com/api/apidocdetail.htm?aopApiCategory=trade_new&id=com.alibaba.trade:alibaba.trade.get.buyerView-1)
- 订单详情、物流单及物流轨迹接口调用 1688 业务时，`webSite` 填 `1688`。买家订单列表的官方日期参数示例为 `20180802211113000+0800`，包含毫秒和时区偏移。[买家订单列表](https://open.1688.com/api/apidocdetail.htm?aopApiCategory=trade_new&id=com.alibaba.trade:alibaba.trade.getBuyerOrderList-1)
- 从订单列表取得 `orderId` 后可查询订单详情、物流单和轨迹。轨迹接口可传入该订单下的 `logisticsId` 来指定物流单。处理 `Long` 类型订单号和商品 ID 时，避免用 JavaScript `number` 保存超出安全整数范围的值。
- 订单和物流接口应按各自响应结构处理业务结果，结合详情页列出的 `errorCode`、`errorMessage` 和 `success`（适用时）判断。订单列表的主要业务字段为 `result` 和 `totalRecord`。

## 应用后台待核对

- 使用用户授权令牌查询示例商品 `619899292404` 时，官方网关对 `alibaba.product.get` 返回 HTTP 400，错误码为 `gw.APIACLDecline`，错误信息为 `AppKey is not allowed(acl)`。请求 ID 为 `2127f5c6mwuk2wgf-373865378`。
- 核对 `alibaba.product.simple.get` 的付费调用额度，并用曾采购过的商家商品复测。
- 截图中的「授权配置」说明企业自用应用可在当前页面添加授权用户获取长期有效的令牌。
