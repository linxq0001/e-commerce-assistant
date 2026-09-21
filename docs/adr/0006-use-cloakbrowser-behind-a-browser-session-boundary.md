# 在浏览器会话边界后使用 CloakBrowser

本地自用应用以 TypeScript/Node.js 实现，并通过一个返回标准 Playwright Context/Page 的薄浏览器会话边界接入 CloakBrowser JavaScript wrapper，采集器和店铺服务适配器不得直接依赖 CloakBrowser 专属 API。必须精确锁定 CloakBrowser wrapper、playwright-core 与 Chromium Binary 版本，禁止静默降级为系统 Chrome；每个目标店铺使用独立的持久 Profile 和由平台店铺 ID 稳定派生的独立 fingerprint seed，不得通过同一 Context 内的不同 Page 隔离店铺。每个 Profile 同时只能由一个持久 Context 占用，该 Context 内首期允许最多三个采集页面或每店两个发布页面并行。wrapper 与 Chromium Binary 的许可不同，当前决定只覆盖单商家内部自用，若以后分发或商业化必须重新确认 CloakBrowser Binary 授权。
