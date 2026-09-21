# 平台商品池媒体颜色视觉分类（GLM-4.6V-Flash）

Status: in-progress

Type: task

## Problem Statement

运营要求平台商品池的媒体按颜色规格全自动分组且结果可信，不接受逐张人工修正。当前本地启发式分类（HSV 直方图+边缘）对近似色（米色/杏色、黑色/黑色蝴蝶结）会静默误分，错误分组会进入派发草稿；页面也没有人工纠正入口。

## Solution

云端模式下（配置 `ZHIPU_API_KEY`）引入免费的智谱 GLM-4.6V-Flash 视觉模型做语义级颜色归属，作为平台商品池媒体分类的精修源：

- 认领时不再当场猜色，写入 `pending` 分类并由 worker 持久化作业异步精修；
- 视觉精修结果写入新的平台商品池修订（版本 2、`method=vision`、记录模型与来源），保持不可变与可追溯；
- 限流/超时/服务端错误按指数退避重试，配置错误立即结束；失败不产生错误猜测；
- 派发护栏：云端模式且未完成视觉精修时拒绝创建店铺投放；
- 未配置密钥时完全沿用现有离线启发式分类。

## Scope

- `vision-classifier-config.ts`：从环境读取云端视觉配置（可选）。
- `vision-media-color-classifier.ts`：GLM-4.6V-Flash 视觉分类（分块请求、参考图提示、严格 JSON 解析、错误类型化）。
- 认领路径与 worker 视觉精修作业、启发式回填作业的 superseded 守卫。
- 派发护栏与编辑页 `pending` 文案。
- ADR-0014、环境示例与本地 `.env` 支持。

## Acceptance Criteria

- [ ] 未配置密钥时，认领/回填/派发行为与现状一致（本地启发式、离线可用）。
- [ ] 配置密钥后认领写入 `pending` 并立即入队视觉作业，不等待外部服务。
- [ ] worker 视觉作业成功后生成新的平台商品池修订，`mediaClassification.status=ready`、`method=vision`、`version=2`，媒体颜色归属来自模型结果。
- [ ] 视觉限流/服务端错误按指数退避重试并在上限后结束作业，不写入错误归属；鉴权错误不重试。
- [ ] 云端模式下，未完成视觉精修的平台商品池条目不能派发到店铺。
- [ ] 视觉精修不会覆盖既有店铺草稿或人工编辑的平台商品池内容。

## Out of Scope

- 其他商品属性（材质/款式/图片质量）的视觉识别。
- 云平台图片落库、训练与长期留存；仅作为单次分类请求载荷。
- 视觉结果的人工改选 UI（后续按兜底需求单独评估）。

## Notes

- 隐私放宽范围见 `docs/adr/0014-allow-cloud-vision-media-color-classification.md`。
- 模型为智谱免费档 `glm-4.6v-flash`，存在速率限制；全部经 worker 后台消费并重试，不阻塞认领 HTTP。
- 密钥只写入 git-ignored 的本地 `.env`，不在代码/文档/ticket 中留存明文。
