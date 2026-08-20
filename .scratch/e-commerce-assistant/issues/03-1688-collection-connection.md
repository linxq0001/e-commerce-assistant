# 03 — 建立 1688 采集连接

**What to build:** 让商家能够通过可见 CloakBrowser 窗口建立、验证和恢复一个专用于 1688 授权来源的采集连接。

**Blocked by:** 01 — 建立三个独立部署单元

**Status:** ready-for-human

- [ ] 采集设置中可以创建 1688 采集连接并打开可见浏览器窗口，由商家亲自完成登录、验证码和风控确认。
- [ ] 登录成功后连接状态和最后验证时间持久化，后续采集任务可以复用该连接的持久 Profile。
- [ ] 登录失效或页面要求重新验证时，连接明确显示“需要登录”，不会把未登录页面误判为有效连接。
- [ ] 一个采集 Profile 同时最多由一个进程租约和一个持久 Browser Context 占用；冲突任务等待而不是打开第二个进程。
- [ ] CloakBrowser、`playwright-core` 和 Chromium Binary 使用经过冒烟测试的精确版本，且不会静默降级为系统 Chrome。
- [ ] 采集业务通过返回标准 Playwright Context/Page 的浏览器会话边界工作，不依赖 CloakBrowser 专属页面 API。
- [ ] Profile、Cookie 和页面凭据不进入 SQLite、日志、Git 或普通备份。
- [ ] 自动化测试使用假的浏览器会话验证连接状态和租约；真实登录只作为本机人工冒烟测试。

## Answer

已实现精确锁版的 CloakBrowser 持久会话边界、可见登录入口、保守登录判定、连接状态持久化及单 Profile 租约；fake browser 自动化覆盖连接、需要登录和租约冲突。代码与自动化已完成，真实 1688 账号登录及 Binary 冒烟转入 `manual-collection-smoke.md`，因此等待人工验证。
