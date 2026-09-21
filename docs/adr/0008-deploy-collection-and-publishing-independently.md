# 采集与发布是独立微服务

`selection-service`、`collection-service` 与 `publishing-service` 是三个不同的 TypeScript/Node.js 部署产物和运行进程，可以分别安装、启动、停止、升级、备份与恢复。三个服务各自拥有 HTTP API 和 SQLite 数据库，不共享数据库、表、任务队列、可写目录或跨服务外键；采集和发布服务继续各自拥有媒体目录、worker 和 CloakBrowser Profile，选品服务通过采集服务的批次 API 协作。共享商品池归采集服务所有，发布服务只通过只读 HTTP API 直接读取采集商品及其本地图片路径。Next.js、Tailwind CSS 与 shadcn/ui 构成第四个、无业务数据的统一 Web 前端部署单元；其服务端持有微服务地址与凭据，浏览器端不得接触服务令牌。
