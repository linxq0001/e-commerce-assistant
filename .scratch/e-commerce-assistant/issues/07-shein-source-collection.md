# 07 — 采集 SHEIN 来源商品

**What to build:** 让商家通过独立 SHEIN 采集连接，从授权商品详情或支持的列表采集商品，并得到与 1688 完全兼容的统一商品快照。

**Blocked by:** 05 — 保证采集幂等、重试与重启恢复

**Status:** ready-for-human

- [ ] 商家可通过可见 CloakBrowser 窗口建立并验证独立 SHEIN 采集连接，且不复用 1688 或目标店铺 Profile。
- [ ] SHEIN 商品详情 URL 的规范化、商品 ID 识别和重复判断符合统一来源商品规则。
- [ ] 支持的 SHEIN 店铺或分类列表只发现明确范围内的直接商品，遵守 100 件上限且不递归推荐内容。
- [ ] 采集器输出与 1688 相同的 `ProductSnapshotV1`，包括来源币种价格、规格、属性、原始证据和最高分辨率原始媒体。
- [ ] SHEIN 来源货币不会在快照中被静默换算或覆盖；任何换算只能另存带时间和汇率来源的观察信息。
- [ ] 不可靠或无法对应到来源 SKU 的 AggregateOffer、规格或库存不会被猜测补全。
- [ ] 详情和列表任务复用持久队列、幂等、重试、Profile 租约、三页面并发和原子媒体提交能力。
- [ ] SHEIN 脱敏 fixture 通过统一 JSON Schema，并覆盖结构化数据、DOM 回退、原图选择和缺失规格失败。
- [ ] 同一目标发布映射消费语义相同的 1688 与 SHEIN 快照时，不需要根据来源平台增加分支。

## Answer

已完成独立 SHEIN Profile、URL/列表规则、JSON-LD 与结构化 fixture 解析、来源币种保留、AggregateOffer 防猜测、统一快照契约和共享队列能力。脱敏 fixture 已通过；真实 SHEIN 登录、页面选择器及原图下载等待 `manual-collection-smoke.md` 人工验证。
