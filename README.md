# 电商商品助手

一个统一 Next.js 前端，加上两个可独立部署的 TypeScript/Node.js 微服务。

## 部署单元

- `collection-service`：拥有采集 SQLite、持久任务入口和采集数据目录。
- `publishing-service`：拥有发布 SQLite、持久任务入口和发布数据目录。
- `web`：只在 Next.js 服务端调用两个微服务，不保存业务数据，也不向浏览器暴露服务令牌。

两个微服务默认只监听 `127.0.0.1`，不共享数据库、任务队列或可写目录。

## 本地开发

需要 Node.js 24 或更高版本。

```bash
npm install
npm run dev
```

根开发命令生成本次进程专用的本地服务令牌，并启动前端、两个 API 和两个 worker。访问 `http://127.0.0.1:3000` 查看服务状态。

## 标准命令

```bash
npm test
npm run typecheck
npm run lint
npm run build
npm run migrate:collection
npm run migrate:publishing
```

单独运行某个服务时，先按 `.env.example` 配置该服务自己的 token、端口和数据目录。
