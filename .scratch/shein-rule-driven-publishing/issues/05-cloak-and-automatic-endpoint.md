# 05 — 接入 CloakBrowser 与受控自动终点

Status: ready-for-human

Type: task

Blocked by: 04

## Scope

- 让 CloakBrowser 使用与紫鸟相同的规则、草稿和验证契约。
- 验证两种浏览器提供方切换不改变业务数据。
- 在完成一次人工发布和状态同步闭环后允许目标店铺开启自动终点。
- 自动提交前再次回读关键字段，无法确认提交结果时进入结果未知。

## Acceptance Criteria

- [x] 两种浏览器提供方通过相同规则与填表契约测试。
- [x] 未完成成功人工闭环的店铺不能开启自动终点。
- [x] 自动提交只发生在明确发布确认后。
- [x] 自动提交结果不确定时禁止自动重试。

## Testing Seam

店铺浏览器 Adapter 共享契约测试与发布服务 HTTP 生命周期测试；真实提交使用人工冒烟流程。

## Answer

CloakBrowser 已实现女鞋规则读取、规范化、表单填充、本地原图上传、字段级回读、提交前二次核对、提交结果识别和状态同步，业务输入输出与紫鸟 Adapter 保持一致。店铺只有存在一次人工提交且主动同步为已发布的尝试后才能开启自动终点；`result_unknown` 不会重新进入 worker 队列。自动化测试已覆盖规则契约、关键值变化阻断、门禁和禁止自动重试。

代码阶段已完成；因真实 SHEIN 最终提交会产生外部商品，本 ticket 等待操作人员按 `../manual-smoke.md` 分别完成紫鸟与 CloakBrowser 人工冒烟后再标记 `resolved`。
