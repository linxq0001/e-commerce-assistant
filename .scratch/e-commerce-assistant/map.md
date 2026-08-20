# 电商商品助手实施地图

- [Ticket 01](issues/01-independent-deployment-units.md)：已建立统一 Web 前端与两个可独立启动、迁移和构建的微服务基础；后续 ticket 可分别在采集与发布服务边界内扩展。
- [Ticket 02](issues/02-offline-snapshot-package-import.md)：发布服务可独立导入、校验和浏览离线商品快照包及原图，不依赖采集服务运行。
- [Tickets 03–11](issues/03-1688-collection-connection.md)：采集服务代码已覆盖三来源连接、单品/批量/列表、持久幂等、共享商品池、纠错、重复提示和独立备份；真实平台连接项转交人工冒烟。
- [Ticket 26](issues/26-collection-service-hardening.md)：自动化加固与万件规模、并发、独立边界验证已完成；人工步骤见 `manual-collection-smoke.md`。
- [Tickets 12–25](issues/12-aliexpress-store-rules.md)：发布领域、批量、AI、备份与审计已完成；Tickets 12、16–18、20、23 仍缺生产双平台页面 adapter。
- [Ticket 27](issues/27-release-boundary-reliability.md)：独立边界、故障恢复、替代快照、万件规模与前端降级已自动验证，等待生产 adapter 后再执行人工闭环。
