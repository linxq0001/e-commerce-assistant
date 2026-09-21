# 电商商品助手实施地图

- [Ticket 01](issues/01-independent-deployment-units.md)：已建立统一 Web 前端与三个可独立启动、迁移和构建的微服务基础；后续 ticket 可分别在采集、选品与发布服务边界内扩展。
- [Ticket 02](issues/02-offline-snapshot-package-import.md)：历史快照包导入流程已移除；发布服务现在通过采集服务只读 API 直接读取采集商品。
- [Tickets 03–11](issues/03-1688-collection-connection.md)：采集服务代码已覆盖三来源连接、单品/批量/列表、持久幂等、共享商品池、纠错、重复提示和独立备份；Ticket 04 已以真实 1688 商品完成闭环，Ticket 06 等待登录后的真实店铺列表分页与多商品采集验证。
- [Ticket 26](issues/26-collection-service-hardening.md)：自动化加固与万件规模、并发、独立边界验证已完成；人工步骤见 `manual-collection-smoke.md`。
- [Tickets 12–25](issues/12-aliexpress-store-rules.md)：发布领域、批量、AI、备份与审计已完成；Tickets 12、16–18、20、23 仍缺生产双平台页面 adapter。
- [Ticket 27](issues/27-release-boundary-reliability.md)：独立边界、故障恢复、万件规模与前端降级已自动验证；快照替代和离线包流程不再属于当前产品。
- [Ticket 28](issues/28-product-selection-service.md)：新增第三个独立部署单元 `selection-service`，覆盖选品评估、选品记录幂等保存与触发采集；代码已在工作树实现，随本次变更一并提交。
- [Ticket 29](issues/29-standalone-shared-product-pool-bulk-claim.md)：将共享商品池从采集工作台拆为独立的行列表页面，支持按目标平台批量认领到平台商品池；规格已就绪，尚未实现。
