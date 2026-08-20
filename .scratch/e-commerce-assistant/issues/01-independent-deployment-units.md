# 01 — 建立三个独立部署单元

**What to build:** 让商家能够运行一个统一 Web 前端，以及彼此独立的采集服务和发布服务；两个微服务都能在对方不存在时启动并提供自身能力，前端只把不可用状态限制在对应工作区。

**Blocked by:** None — can start immediately

**Status:** resolved

- [x] 统一 Web 前端使用 Next.js、TypeScript、Tailwind CSS 和 shadcn/ui，并且不拥有业务数据库。
- [x] `collection-service` 与 `publishing-service` 是不同的构建产物和运行进程，可分别启动、停止和执行数据库迁移。
- [x] 两个微服务分别拥有自己的 SQLite、数据目录、持久任务入口和健康检查，不共享表、任务队列、可写目录或跨服务外键。
- [x] 两个微服务都公开首版 `/v1` OpenAPI 契约，并以 `application/problem+json` 返回包含稳定错误码和可否重试标记的错误。
- [x] Next.js 服务端分别配置两个微服务的地址和服务令牌；令牌不出现在浏览器 bundle、HTML、localStorage 或客户端请求中。
- [x] 前端显示两个微服务各自的连接状态；停止其中一个服务只禁用属于它的工作区，另一个服务仍可正常使用。
- [x] 自动化测试从服务公开 HTTP 行为验证独立启动、服务认证、错误合同和前端降级，不直接读取服务数据库。

## Answer

已建立统一 Next.js Web 前端、独立 `collection-service` 和独立 `publishing-service`。两个微服务分别拥有构建入口、API 进程、持久 worker、迁移命令、SQLite 与数据目录；共同运行基础只提供无领域状态的 HTTP、认证、OpenAPI、Problem Details 和 SQLite 启动能力。

前端仅在 Next.js 服务端读取两个服务地址和令牌，分别探测连接状态，并只禁用离线服务对应的工作区。进程级测试验证四个 API/worker 进程可并行启动，停止发布 API 后采集 API 继续可用；HTTP 测试覆盖认证、OpenAPI、稳定错误合同和 worker 状态，渲染测试覆盖局部降级与令牌不进入 HTML。

验证通过：`npm run typecheck`、`npm test`（11 tests）、`npm run lint`、`npm run build`，以及两个服务的独立迁移烟测和桌面/移动端视觉检查。
