# 02 — 发布范围规则读不到完整规格轴，且长脚本会撞上 Bridge 上限

Status: resolved

Type: task

## Problem

发布范围（`scope: "publication"`）的规则读取有两个问题，都会让店铺草稿拿不到可用的规格轴。

1. 规格轴只从发布页 DOM 读取。SHEIN 的规格区必须先选定主规格值才会渲染「添加规格类型」
   产生的「其他规格」行，所以扫描只能读到主规格「颜色」，永远读不到「尺寸」。
2. `readRulesScript` 里的等待没有总预算。当页面已经停在商品编辑页、分类面板不再渲染时，
   脚本会等满 `waitFor(pickerReady, 30000)`；而 ZClaw Bridge 对单次 `page exec` 有约 30 秒上限，
   命令先被杀掉，调用方只收到误导性的「无法连接紫鸟浏览器 Bridge」。

## Evidence

- 实测：`ziniao-cli page exec` 延时 25s 成功、45s 在 30.2s 处失败。
- 实测：编辑页上 `#spec_info .other_spec_name` 为空，`axisNodeCount = 1`（只有颜色）。
- 实测：同一末级类目（2859）经平台属性模板接口一次返回 `颜色(main)` 与 `尺寸(other, 308 个候选)`。
- 记录：存库的 `shein-women-shoes-ziniao-5` 规则里没有 `variantAxes` 字段。

## Answer

- 发布范围规则读取在 DOM 扫描之后，再用 `readAttributeTemplatesScript` 读一次平台自己的
  属性模板接口，有规格轴时以它为准；解析器版本递增为 `shein-women-shoes-ziniao-6`，
  避免继续复用不带规格轴的旧缓存。
- 给 `readRulesScript` 增加 20 秒脚本预算，所有 `waitFor` 都收敛到该预算内，
  到点返回 `retryAfterRefresh`，由调用方刷新页面后重跑，不再撞上 Bridge 的 30 秒上限。

## Comments

- 2026-09-14：修复后真实读取一次 2859 规则，耗时约 36 秒（分两次 page exec，单次均 < 30 秒），
  返回 `variantAxes = [颜色(main, 62), 尺寸(other, 308)]`、23 个字段。
- 2026-09-14：`services/store-service/tests/ziniao-browser.test.ts` 相应更新，
  `npm test` 与 `npm run typecheck` 通过。
