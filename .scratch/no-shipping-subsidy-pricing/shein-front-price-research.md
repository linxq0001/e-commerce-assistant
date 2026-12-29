# SHEIN 供货价与前台售价获取渠道调查

调查日期：2026-10-28

## 结论

截至本次检索，SHEIN 官方公开资料没有披露“供货价如何计算成消费者前台售价”的公式。官方术语文档反而明确区分：半托管/全托管商家通常提供的是供货价，商品售价由平台决定。因此不能用一个稳定的公开公式从 `$31.50 × 76% = $23.94` 推导出 `$28.60` 前台价。

对于半托管/全托管商品，当前公开 OpenAPI 也没有一个能在成交前直接返回“此刻消费者前台售价”的可靠接口。可行渠道按可靠性排序为：

1. 在 SHEIN US 消费者商品页观察实际展示价，并保存站点、SKU、时间和活动状态；这是成交前判断 `$29` 运补门槛最直接的方式，但属于页面观测，不是公开 OpenAPI。
2. 半托管/自运营商品成交后，通过订单详情的 `sellerCurrencyPrice` 取得该订单的前台销售价格；这是历史成交事实，不能替代上架前预估。
3. 结算后通过对账单确认是否实际发生“运费补贴”（业务类型 `59`）；这是最终财务事实，不是预先资格接口。
4. `suggestedRetailPrice` / `srpPriceInfo` 只能作为建议零售价或商家提交值，不能当作当前前台售价。

## 官方证据

### 1. 半托管/全托管售价由平台决定

SHEIN 开放平台官方术语文档将“售价”定义为消费者购买价格，并说明自运营、POP 商家通常提供售价；将“供货价”定义为半托管/全托管商家通常提供的成本价，并明确“商品的售价由平台决定”。这说明供货价和前台售价不是同一个字段，也不能假定存在商家可复现的固定换算比例。

来源：[SHEIN 开放平台业务术语](https://open.sheincorp.com/zh/documents/system/4f5b2c46-839d-4dd2-80e5-65722a060759)

### 2. 商品综合查询对托管模式只返回供货价

官方 `/open-api/goods/searchProduct` 支持自运营、全托管、半托管和 POP，但返回字段明确分流：

- `costList`：仅半托管/全托管返回；
- `priceList`：仅自运营返回；
- `activityLockList`：能知道商品是否因营销活动被锁价，但不返回活动造成的消费者实时前台价。

因此，对使用供货价的托管商品，该接口不能直接取得当前前台销售价。

来源：[Comprehensive product query `/open-api/goods/searchProduct`](https://open.sheincorp.com/documents/apidoc/detail/3001938)

### 3. SPU 详情中的建议零售价不等于实际前台售价

SPU 详情接口会返回 `costPrice`（供货价）和 `srpPriceInfo`（建议零售价信息）。另一个独立接口 `/open-api/goods-recommend-retail-price/search` 用于查询“当前建议零售价”，且建议零售价修改需要提交和审核。字段语义是建议值，不是平台实时销售站点最终展示价。

来源：

- [SPU detail `/open-api/goods/spu-info`](https://open.sheincorp.com/documents/apidoc/detail/3001240)
- [Query product suggested retail price](https://open.sheincorp.com/documents/apidoc/detail/3001787-1000001)
- [Submit suggested retail price](https://open.sheincorp.com/documents/apidoc/detail/3001788)

### 4. 官方明确提醒站点展示价可能不同于商家设置价

商品详情 API 的官方 FAQ 说明：原价是消费者在站点看到的商品价格，特价是商家设置的折扣价格；但由于平台活动和规则，销售站点显示的价格不一定与商家设置完全一致。官方同一 FAQ 还说明，目前不支持通过商品详情接口查询消费者访问 SHEIN 商品的链接。

这意味着即使某些接口返回 `salePrice`、原价或特价，也不能把它们无条件当作消费者此刻看到的价格；系统还需要自己保留或发现消费者商品链接。

来源：[SHEIN 商品详情 API FAQ](https://open.sheincorp.com/zh/documents/apidoc/detail/3001240-1000001)

### 5. 成交后订单接口能返回前台销售价格

官方订单详情接口 `/open-api/order/order-detail` 的 `sellerCurrencyPrice` 字段定义为“订单的商品价格，前台销售价格”，同时另有 `costPrice` 表示半托管供货价。该接口适用于自运营、半托管，且数据在订单产生后才存在。

来源：[请求订单详情 `/open-api/order/order-detail`](https://open.sheincorp.com/zh/documents/apidoc/detail/3001563)

### 6. 运费补贴可在结算事实中确认，但没有找到预判接口

官方对账单资料列出业务类型 `59` 为“运费补贴”、`60` 为“运费补贴退回”。这可用来对实际到账结果做事后核验。本次未在官方公开文档中找到“按商品查询未来运补资格”或“由供货价计算运补资格”的接口。

来源：[SHEIN 对账单接口 FAQ](https://open.sheincorp.com/zh/documents/apidoc/detail/3001309)

### 7. 活动 API 只提供活动报价/降价范围，不提供消费者实时售价

营销活动 API 可查询可报名商品、活动价或供货价降幅范围。对全托管/半托管模式，官方要求关注供货价及其降幅字段；这些字段说明活动对供货价的约束，但不是消费者页面的实时最终售价。

来源：

- [Query products eligible for campaign registration](https://open.sheincorp.com/documents/apidoc/detail/3001978)
- [Marketing Campaign API solution](https://open.sheincorp.com/documents/system/0187fb23-7250-411c-adf2-dc3bf181da58)

## 建议的系统实现

### A. 不再推算前台售价

把以下三个值建模为不同事实：

- `supplyPriceUsd`：供货价，例如 `$31.50 × 76% = $23.94`；
- `observedStorefrontPriceUsd`：在 SHEIN US 消费者页面实际观察到的价格，例如 `$28.60`；
- `shippingSubsidyCny`：预计或结算确认的运补。

运补资格只用 `observedStorefrontPriceUsd < 29` 判断。没有前台观测值时状态应为“未知/待获取”，不要从供货价或建议零售价猜测。

### B. 成交前获取实际前台价

在现有已授权店铺浏览器之外，使用固定为 SHEIN US 的消费者页面会话读取商品页：

1. 保存平台商品 URL 或建立平台商品编码到 URL 的人工绑定；官方 API 当前不能返回消费者详情页 URL。
2. 打开 US 站点并选择明确 SKU，读取页面主销售价。
3. 同时记录 `observedAt`、站点、币种、SKU、登录/会员上下文和是否显示活动标签。
4. 给价格设置短有效期；活动变化或重新定价后重新观测。
5. 页面无法读取时允许人工录入，并标记来源为 `manual`；不要回退到公式猜测。

这是基于消费者站点的观测方案，受页面结构、活动、地区、会员或优惠上下文影响，需要保留证据和时间戳，不能宣称它是 SHEIN 官方稳定 API。

### C. 成交后和结算后校准

- 半托管/自运营订单导入时保存 `sellerCurrencyPrice`，用于验证下单时前台售价。
- 对账单导入时保存业务类型 `59/60`，用于验证运补是否实际发放或退回。
- 用观测价、订单价、实际运补形成误差报告；不要反向拟合一个永久公式。

## 可向 SHEIN 继续确认的问题

通过开放平台工单询问以下内容：

1. 全托管/半托管是否存在未公开或按商家授权开放的“站点实际售价查询”能力；
2. 是否能返回商品消费者详情页 URL；
3. 运费补贴是否有上架前资格查询接口，以及 `$29` 门槛按哪个价格字段、SKU、站点和时间点判断；
4. `srpPriceInfo` 与平台最终售价、活动价之间是否有可公开的关系。

开放平台页面提供工单入口，页脚给出联系邮箱 `openapi@shein.com`。

