# 支持可切换的店铺浏览器提供方

## Context

CloakBrowser 已承载目标店铺的持久 Profile 和 Playwright 发布链路，不能删除或迁移既有数据。部分 SHEIN 店铺需要使用紫鸟客户端提供的隔离环境；ZClaw 没有公开、稳定的 CDP 连接契约，但提供官方 `ziniao-cli` 与本机 Bridge。

## Decision

在 `store-service` 内建立统一的店铺浏览器适配器边界，并增加全局提供方设置 `cloak | ziniao`。CloakBrowser 继续使用既有 Playwright 链路；紫鸟通过禁用 shell 的 `execFile` 调用官方 CLI/Bridge，不引入 Puppeteer，也不读取或接管紫鸟 Profile。

店铺服务仍是浏览器生命周期的唯一所有者。紫鸟 Profile 由外部客户端管理，应用只保存经验证的外部店铺 ID 与名称。提供方切换等待正在执行的浏览器动作结束，保留两侧登录态和绑定；切到紫鸟前，所有已管理 SHEIN 店铺必须完成唯一绑定。

发布服务只向店铺服务传递当前不可变草稿、尝试身份和经数据库验证的本地媒体路径。首期紫鸟自动化仅覆盖 SHEIN US 女鞋，后台最多并发四家店且同店串行。自动任务只使用无头会话；可见会话只由用户主动登录或执行人工终点时创建。发现非应用创建的可见会话时暂停，不附着或关闭。

本地图片授权作为显式 challenge 持久化；用户确认后使用同一 challenge 重试。提交后无法确认结果时记录 `result_unknown`，不得自动再次提交。

## Consequences

- 扩展而不替代 ADR 0006 和 ADR 0013；CloakBrowser Profile、兼容接口和既有店铺数据保持有效。
- 紫鸟功能只能在安装客户端、CLI 和 ZClaw Bridge 的本机使用；Docker 部署继续选择 CloakBrowser。
- 页面规则无法识别时安全失败，SHEIN 页面变化需要更新版本化解析器。
- 站斧不在首期范围；获得官方 CDP/API 契约后可增加第三个适配器，并优先复用 Playwright `connectOverCDP`。
