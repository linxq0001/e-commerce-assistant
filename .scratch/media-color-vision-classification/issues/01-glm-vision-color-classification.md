# 01 — GLM-4.6V-Flash 视觉颜色分类

Status: resolved

Type: task

## Problem

平台商品池按颜色分组目前依赖本地 HSV 启发式分类，近似色（米色/杏色、黑色/黑色蝴蝶结等）会静默误分，且页面无人工纠正入口。运营要求全自动、结果可信，不接受逐张人工修正。

## Scope

- 云端模式开关：仅当本地 `.env` 配置 `ZHIPU_API_KEY` 才启用视觉分类（免费模型 `glm-4.6v-flash`）。
- 认领语义：云端模式下认领写入 `pending` 占位（version 0、无颜色猜测），不等待外部服务。
- worker 视觉精修作业：读取采集商品，调用 GLM-4.6V-Flash 对主图/详情图按颜色规格归类，成功后写入新的平台商品池修订（version 2、`method=vision`、记录 model/provider）。
- 韧性：限流/超时/服务端错误指数退避重试，超过上限结束作业且不写入错误猜测；401/403 等配置错误立即结束；未配置密钥时整体保持原离线行为。
- 派发护栏：云端模式下未完成视觉精修（未达 version 2 ready）的平台商品池条目拒绝创建店铺投放。
- 启发式回填守卫：pending 或已视觉精修的商品不被本地启发式回填覆盖。

## Acceptance Criteria

- [x] 未配置密钥：认领/回填/派发行为与现状一致（本地启发式，离线可用）。
- [x] 配置密钥后认领写入 pending 并入队视觉作业。
- [x] 视觉作业成功后生成新修订，`status=ready`、`method=vision`、`version=2`，媒体颜色归属来自模型结果。
- [x] 限流错误按指数退避重试；超上限或配置错误结束作业，不写入错误归属。
- [x] 云端模式 pending 商品拒绝派发。
- [x] 既有店铺草稿与人工编辑内容不被视觉精修覆盖（沿用平台商品池修订语义）。
- [x] 编辑页对 pending 展示“正在按颜色归类”文案而非错误文案。

## Notes

- 决策与隐私放宽见 `docs/adr/0014-allow-cloud-vision-media-color-classification.md`。
- 密钥只存在 git-ignored 本地 `.env`。
- 真实商品端到端验证使用现存 3 件已认领平台商品执行一次视觉分类，人工抽查分组是否清晰。

## Answer

实现完成，全量验证通过：

- 新增 `vision-classifier-config.ts`（可选密钥配置）与 `vision-media-color-classifier.ts`（GLM-4.6V-Flash 分块视觉分类、严格 JSON 解析、类型化错误、免费档过载时按 `fallbackModels` 自动降级）。
- 认领（配置密钥时）写入 `pending` 占位并即时入队视觉作业；worker `processMediaColorVisionBackfill` 精修为 v2（`method=vision`、记录 model/provider），指数退避重试、上限或配置错误不写入错误猜测；本地启发式回填不再覆盖 pending/视觉结果。
- 派发护栏：云端模式下未达视觉 v2 ready 的条目拒绝创建店铺投放；web 已认领页对 pending 显示“正在按颜色归类”文案。
- 真实端到端：现存 32 SKU 鞋品 41 张候选图全部由模型归类到 4 个颜色规格（黑色（蝴蝶结）/杏色/米色（蝴蝶结）/黑色），期间两次 429（错误码 1305「当前访问量过大」）均自动退避重试成功；纯文本探测确认 1305 为免费档服务端过载而非密钥/格式问题。
- 测试：publishing-service 43 个、apps/web 52 个全部通过；publishing/web typecheck 与 eslint 通过。
- 待办（需用户操作）：重启 `npm run dev`（dev 脚本现已读取根 `.env`），使 worker 带密钥启动，对既有 3 件商品执行自动视觉精修，后续新认领自动走 pending→视觉精修。
