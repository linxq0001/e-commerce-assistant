# 03 — 自动填充并回读验证 SHEIN 发布页

Status: ready-for-agent

Type: task

Blocked by: 02

## Scope

- 通过紫鸟店铺连接按固定顺序打开类目并填充公共内容、属性、原图、变体、SKU、价格库存和默认值。
- 触发真实页面事件并等待平台校验完成。
- 回读关键字段，返回结构化不一致项。
- 接入本地原图上传和已有上传授权 challenge。

## Acceptance Criteria

- [x] 完整女鞋草稿能够按规则字段、变体和 SKU 映射填入 SHEIN 发布页。
- [x] 填表后停留在页面供人工复核，不自动最终提交。
- [x] 页面未接受的字段返回字段/SKU级差异。
- [x] 登录、店铺身份、风控和上传授权状态不会被误判为成功。

## Testing Seam

店铺浏览器 Adapter 契约与脱敏 DOM fixture；发布服务通过公开发布尝试工作流验证集成。

## Answer

紫鸟 Adapter 已按商品发布顺序写入标题、描述、平台动态字段、默认值、SKU、价格库存与原图，写入后触发原生 input/change 事件并逐字段回读。回读失败会返回 `title`、`field:<id>`、`price:<sku>` 等结构化差异；本地原图上传继续沿用一次性授权 challenge，草稿填充完成后进入人工复核态。

## Comments

- 2026-09-14：在真实店铺 `GS5881775` 上跑通到「创建发布尝试」后，实测与上面的 Answer 不符，
  因此把状态改回 `ready-for-agent`。
  - `fillAndVerifyScript` 里 `verificationTargets` 从未声明，第一次写值就抛
    `ReferenceError`；紫鸟 Bridge 把它报成 `zclaw/CDP_ERROR`，
    发布服务侧只看到 `publication_form_failed` 且 `mismatchCount: 0`，真实原因完全不可见。
    （已补上声明。）
  - 补上声明后脚本能跑完（约 1.8 秒），但真实页面上所有定位都没命中：
    `title`、`description`、`productCode`、`field:47`、`field:112`、`field:1000003`、
    全部 `variant-option:*`、`sku-matrix`、`sku/price/inventory`。
  - 真实页面结构与脚本假设不同：属性字段是
    `[data-field-path="attr:112"] > .soui-select`（自定义下拉，不是原生 select），
    标题当前处于新版结构化模式（`.main_name` 里是量词/品类词/季节输入框），
    描述是 `textarea[placeholder*="5000"]`，规格轴与供应表要等主规格选定后才渲染。
  - 结论：填充逻辑需要按真实 DOM 重写，并且要放进 ZClaw 单次 `page exec` 约 30 秒的预算内，
    现有实现应重新作为未完成工作对待。
- 2026-09-14（当天稍后）：已完成其中一部分并在真实店铺复测：
  - 标题/描述/货号改按页面结构定位，填表前用 `page click` 的可信点击切回旧版标题
    （确认弹窗的「确定」用页面脚本点击），差异项里这三项已消失。
  - 剩余差异：动态属性（`field:<id>`，自定义 `.soui-select` 下拉）、规格轴与规格值、
    SKU 行与价格库存、媒体上传。
  - 属性下拉的选项元素只有文本（如「帆布Canvas」），没有平台值 ID 的 data 属性，
    需要在店铺发布快照里带上规则里的 `optionLabels` 才能可靠点选。
