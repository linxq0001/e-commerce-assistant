# 01 — 建立三个独立部署单元

**What to build:** 让商家能够运行一个统一 Web 前端，以及彼此独立的采集服务和发布服务；两个微服务都能在对方不存在时启动并提供自身能力，前端只把不可用状态限制在对应工作区。

**Blocked by:** None — can start immediately

**Status:** ready-for-agent

- [ ] 统一 Web 前端使用 Next.js、TypeScript、Tailwind CSS 和 shadcn/ui，并且不拥有业务数据库。
- [ ] `collection-service` 与 `publishing-service` 是不同的构建产物和运行进程，可分别启动、停止和执行数据库迁移。
- [ ] 两个微服务分别拥有自己的 SQLite、数据目录、持久任务入口和健康检查，不共享表、任务队列、可写目录或跨服务外键。
- [ ] 两个微服务都公开首版 `/v1` OpenAPI 契约，并以 `application/problem+json` 返回包含稳定错误码和可否重试标记的错误。
- [ ] Next.js 服务端分别配置两个微服务的地址和服务令牌；令牌不出现在浏览器 bundle、HTML、localStorage 或客户端请求中。
- [ ] 前端显示两个微服务各自的连接状态；停止其中一个服务只禁用属于它的工作区，另一个服务仍可正常使用。
- [ ] 自动化测试从服务公开 HTTP 行为验证独立启动、服务认证、错误合同和前端降级，不直接读取服务数据库。
