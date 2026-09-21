# 03 — 店铺草稿仍未把来源规格映射到平台规格

Status: resolved

Type: task

## Problem

店铺草稿只有在 `evaluateDraftIssues` 返回空数组时才能确认发布。当前一件真实女鞋商品
（平台商品 `85e2c56a-…`、店铺 `911082e8-…`）的店铺草稿仍然报三类问题：

```text
variants:incomplete        来源规格轴/值没有映射到平台规格轴/值
field:112:compliance-source 鞋面材质来自 AI 建议，缺少来源证据或人工确认
defaults:incomplete        店铺默认值（发货地、仓库、币种、物流模板、服务模板）为空
```

其中 `variants:incomplete` 无法靠界面补齐：

- `deriveVariantAxes` 只按名称相等匹配来源轴与平台轴，来源「尺码」匹配不上平台「尺寸」。
- 规格值只按 `id` 或 `label` 全等匹配。来源值是 `35`、`36`，平台候选是 `CN35`、`EUR28` 这类
  带码制前缀的值，需要对码制做取舍。
- 平台商品池编辑页（`platform-product-spec-selector.tsx`）没有规格轴映射入口，
  所以商家也没有手工映射的途径。

## Scope

- 为来源规格轴名与平台规格轴名建立别名匹配（沿用 `source-parameter-mapping.ts` 的语义别名做法），
  至少覆盖颜色/色、尺码/尺寸/码数。
- 定义来源规格值到平台规格值的映射规则或人工确认入口；涉及码制选择时必须落在草稿里可追溯，
  不能静默猜一个码制。
- 映射结果要保留来源证据，人工修改后记为 `manual`，不覆盖商家确认过的值。

## Acceptance Criteria

- [ ] 一件带颜色和尺码的真实女鞋商品，店铺草稿的颜色轴与尺寸轴都能映射到平台轴。
- [ ] 尺寸值映射要么有唯一确定结果，要么在草稿里进入待确认状态，不写入猜测值。
- [ ] 界面能查看并修改每个规格轴/值的映射，保存后 `variants:incomplete` 消失。
- [ ] 由映射产生的字段记录来源（`collected_product` 带 `evidenceRef` 或 `manual`）。

## Notes

- 店铺默认值与 `field:112` 的来源确认属于商家数据，可在店铺管理和草稿编辑页完成，
  不属于本 ticket 的实现范围。
- 复现方式见 `.scratch/publish-one-product/spec.md` 与 `.scratch/adhoc/draft-issues.mts`。

## Answer

- 来源轴名按语义别名匹配平台轴（`尺码/尺寸/码数/鞋码/size`、`颜色/色/color`），
  纯数字鞋码按商家确认的规则落到 SHEIN「中国码」`CN<码>`（优先单码分组）。
  实现在 `services/publishing-service/src/publishing-claims.ts`。
- 平台商品池草稿可以保存人工确认的规格轴/值映射
  （`platform_products` 的 `variantAxes` 增加平台字段，`normalizeVariantAxisMapping` 只接受已存在的轴和值），
  投放时由 `applyPlatformVariantMapping` 覆盖店铺草稿的自动匹配结果。
- 发布草稿编辑页新增「平台规格轴 / 平台规格值」两级下拉，并把「实际会用的映射」
  （自动匹配 + 已确认覆盖）回显给商家：`platform-product-spec-selector.tsx`、
  `apps/web/src/app/api/publishing/platform-products/[platformProductId]/revisions/route.ts`，
  字段方案响应新增 `variantAxes` 与 `variantAxisMapping`。
- 来源值到平台枚举的映射补了一次前缀匹配（来源「超纤」→「超纤皮革 / Microfiber Leather」），
  仍只在唯一命中时采用。

## Comments

- 2026-09-14：用真实女鞋商品验证，店铺草稿的颜色轴与尺寸轴均已映射：
  `颜色[米白色→米色, 黑色→黑色, 香槟色→香槟色]`、`尺码[35→CN35 … 40→CN40]`，
  `variants:incomplete` 已消失。
- 2026-09-14：`米白色` 平台没有同名枚举，按最接近的「米色」映射，商家可在草稿页一键改回。
