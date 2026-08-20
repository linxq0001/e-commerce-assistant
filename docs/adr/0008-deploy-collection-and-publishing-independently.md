# 采集与发布是独立微服务

`collection-service` 与 `publishing-service` 是两个不同的 TypeScript/Node.js 部署产物和运行进程，可以分别安装、启动、停止、升级、备份与恢复。两者各自拥有 HTTP API、worker、SQLite 数据库、媒体目录和 CloakBrowser Profile，不共享数据库、表、任务队列、可写目录或跨服务外键；共享商品池归采集服务所有，发布服务只通过版本化 HTTP API 或离线商品快照包导入不可变副本，因此采集服务离线后仍可继续编辑和发布。Next.js、Tailwind CSS 与 shadcn/ui 构成第三个、无业务数据的统一 Web 前端部署单元，不是采集或发布微服务的一部分；其服务端持有微服务地址与凭据，浏览器端不得接触服务令牌。
