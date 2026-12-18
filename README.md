# 电商商品助手

一个统一 Next.js 前端，加上七个可独立部署的 TypeScript/Node.js 微服务。

## 部署单元

- `collection-service`：拥有采集 PostgreSQL 数据库、持久任务入口和采集数据目录。
- `selection-service`：拥有选品 PostgreSQL 数据库，编排“采集服务 → 发布服务”的选品发布流程。
- `publishing-service`：拥有发布 PostgreSQL 数据库、持久任务入口和发布数据目录。
- `store-service`：拥有目标店铺、店铺连接及其独立数据目录。
- `settlement-service`：每天北京时间 03:00 经店铺服务同步 SHEIN 官方订单与售后退货，拥有订单明细、同步记录、货代收货台账与订单收益归集口径。
- `maintenance-service`：拥有平台商品上架后的维护任务与审计结果。
- `logistics-service`：点击手动同步从妙手读取采购物流清单，过滤已建单订单后生成建单 Excel 与任务记录，并支持一键导入 ShopMell 建立入库单。
- `web`：只在 Next.js 服务端调用微服务，不保存业务数据，也不向浏览器暴露服务令牌。

七个微服务默认只监听 `127.0.0.1`，共用一个 PostgreSQL 实例但分别使用 `collection`、`selection`、`publishing`、`store`、`settlement`、`maintenance`、`logistics` 七个逻辑数据库，不共享表、任务队列或可写目录。

## 本地开发

需要 Node.js 24 或更高版本，以及 Docker（只用于运行 PostgreSQL）。

```bash
npm install   # 首次或依赖变更后
./start.sh    # 启动 PostgreSQL 和整套系统，就绪后返回
./stop.sh     # 停止应用并释放端口；加 --postgres 连数据库一起停止
```

`compose.yaml` 只提供本地 PostgreSQL 实例，应用本身在本机运行：采集与采购物流同步依赖本机平台的 CloakBrowser 构建，不要放进容器。`./start.sh` 在后台启动前端、七个 API 和三个 worker，日志写入 `.run/dev.log`，访问 `http://127.0.0.1:3000` 查看服务状态。需要前台运行并直接查看输出时改用 `npm run dev`。

日常启动、停止、重启、状态检查、测试和迁移命令见[系统维护手册](docs/operations.md)。标准开发启动始终使用新版采集数据目录 `data/collection-service-v2`；旧目录不会被自动迁移或读取。

## 标准命令

```bash
npm test
npm run typecheck
npm run lint
npm run build
npm run migrate:collection
npm run migrate:publishing
npm run migrate:selection
npm run migrate:store
npm run migrate:settlement
npm run migrate:maintenance
npm run migrate:logistics
```

单独运行某个服务时，先按 `.env.example` 配置该服务自己的 token、端口、数据目录和 `*_DATABASE_URL`。

从旧版 SQLite 首次切换时，先停止应用并启动 PostgreSQL，然后执行一次：

```bash
npm run migrate:sqlite-to-postgres
```

导入命令会先校验四个 SQLite 文件，只允许写入空的 PostgreSQL 业务表，并保留原 SQLite 文件作为回退副本。

## 视觉分类模型

图片按颜色分类可使用任意 OpenAI-compatible 视觉接口。在本地 `.env` 配置 `VISION_PROVIDER`、`VISION_API_KEY`、`VISION_BASE_URL` 和 `VISION_MODEL`；更换其中任一项并重启 worker 后，已有平台商品会在后台重新分类一次，打开或刷新页面不会调用模型。

`.env.example` 使用 DeepSeek 官方接口 `https://api.deepseek.com` 和 `deepseek-flash`。将密钥填入 Git 已忽略的本地 `.env` 的 `VISION_API_KEY`。SHEIN 类目和属性识别、英文文案及 ShopMell 物流 AI 默认复用这套配置。商品生图和改图由 `IMAGE_GEN_AI_*` 独立配置。

## 类目与属性识别模型

从 1688 商品识别 SHEIN 末级类目、以及为缺失的必填属性给出候选值，使用同一组 OpenAI-compatible 文本接口。配置 `CATEGORY_AI_API_KEY`、`CATEGORY_AI_BASE_URL`、`CATEGORY_AI_MODEL`（可选 `CATEGORY_AI_PROVIDER`、`CATEGORY_AI_FALLBACK_MODELS`、`CATEGORY_AI_TIMEOUT_MS`）即可单独指定一个更便宜或更强的模型；没有设置的项回退到对应的 `VISION_*`。完全不配置密钥时，类目识别只用规则打分，属性保持人工填写，功能不会报错。

AI 只在平台类目目录和平台枚举选项范围内选择，并把来源、置信度和依据写进草稿；材质、认证、产地、条码等合规事实缺少来源证据时保持空白，由商家在发布确认时填写。

## SHEIN 多店铺连接

在发布调度台填写店铺名称和 SHEIN 店铺唯一 ID。系统会立即打开 SHEIN 登录页，并自动为每家店创建独立的 CloakBrowser persistent profile 和固定 fingerprint；Cookie、LocalStorage、IndexedDB 与 Cache 不会在店铺之间共享。要启用选品记录的自动发布流转，选品 API 与 worker 还需要可访问的 `PUBLISHING_SERVICE_URL`、`PUBLISHING_SERVICE_TOKEN`。
