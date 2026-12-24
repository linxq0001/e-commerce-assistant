# 系统维护手册

所有命令都在仓库根目录执行。默认浏览器访问地址为 `http://127.0.0.1:3000`。

> 统一维护入口：日常启停、状态检查、数据库迁移/备份以及云端部署与本机 Worker 管理可直接通过根目录的 `./ops.sh` 执行（运行 `./ops.sh --help` 查看完整子命令列表）。

## 本地开发

需要 Node.js 24 或更高版本，以及 Docker（只用于运行 PostgreSQL）。首次运行或依赖变更后：

```bash
npm install
```

启动和停止整套系统：

```bash
./start.sh              # 启动 PostgreSQL 与整套系统，就绪后返回
./stop.sh               # 停止应用并释放端口，PostgreSQL 继续运行
./stop.sh --postgres    # 连 PostgreSQL 容器一起停止，数据保留
```

`./start.sh` 会先生成临时服务令牌，再在后台启动下列进程，日志写入 `.run/dev.log`；启动失败时会打印日志尾部。需要前台运行并直接查看输出时改用 `npm run dev`：

- Web 前端：3000
- 采集 API 与 worker：4101
- 发布 API 与 worker：4102
- 选品 API 与 worker：4103
- 店铺 API：4104
- 结算 API：4105
- 平台维护 API：4106
- 采购物流 API：4107

用 `npm run dev` 前台运行时，停止系统在对应终端按 `Ctrl+C`。

结算服务每天只在北京时间 03:00 这一分钟为已连接的 SHEIN 店铺启动一次官方订单与售后退货同步，首次回溯 90 天。错过该时段会等下一天，登录恢复后也按此时间执行。“订单收益 → 官方订单”可随时逐店立即同步。`SETTLEMENT_SYNC_POLL_INTERVAL_MS` 控制检查频率，默认及最大间隔为 30000 毫秒，设为 0 可关闭周期检查。

采集服务固定使用 `data/collection-service-v2`。这个目录保存当前采集商品、原图、SKU 图和详情图；不要改回旧的 `data/collection-service`，也不要手动删除该目录。

整套系统必须在本机直接运行：采集通过 CloakBrowser 驱动浏览器，而它只提供 macOS、Windows 和 Linux x64 的浏览器构建，放进 Linux arm64 容器会在下载浏览器时失败。

### 本机紫鸟发布

紫鸟发布要求本机已安装并登录紫鸟/ZClaw 客户端、`ziniao-cli` 和 ZClaw Bridge。可用 `ZINIAO_CLI_PATH` 指定 CLI 绝对路径；未设置时使用 `PATH` 中的 `ziniao-cli`。启动应用后在“应用设置”查看诊断，先在“店铺管理”为所有 SHEIN 店铺绑定紫鸟店铺，再切换全局提供方。

自动发布以无头会话运行；登录、验证码、上传授权和人工终点只在用户主动操作时显示。若同一紫鸟店铺已有非应用创建的可见会话，后台任务会暂停，用户结束手工操作后再重试。

## PostgreSQL 数据库

应用在宿主机直接运行，`compose.yaml` 只提供一个本地 PostgreSQL 18 实例。七个服务各用一个逻辑数据库（`collection`、`selection`、`publishing`、`store`、`settlement`、`maintenance`、`logistics`），数据保存在 named volume `postgres-data`；采集媒体和浏览器 profile 仍在宿主机 `data/`。

数据库只监听 `127.0.0.1:${POSTGRES_PORT:-5432}`。默认连接串为 `postgresql://commerce:commerce@127.0.0.1:5432/<数据库名>`，需要时用 `.env` 里的 `*_DATABASE_URL` 覆盖。

### 启停

```bash
# 启动并等待就绪
docker compose up -d postgres
docker compose ps

# 查看日志
docker compose logs -f postgres

# 停止容器，保留 postgres-data
docker compose stop postgres

# 停止并删除容器与网络，仍保留 postgres-data
docker compose down
```

不要执行 `docker compose down -v`，它会删除 `postgres-data`。数据库不可用时应先恢复数据库，再执行 `npm run dev`，否则七个服务都会因连接失败而退出。

### 数据备份

采集数据可以从采集工作台执行应用级备份。升级前建议分别备份数据库和 `data/`：

```bash
docker compose exec -T postgres pg_dumpall -U commerce > ../e-commerce-assistant-postgres.sql
tar -czf ../e-commerce-assistant-data-backup.tar.gz data
```

SQL 备份包含七个服务数据库；目录备份包含采集媒体和浏览器 profile，可能较大。确认两个备份都可读取后再开始更新。

### 数据库迁移

只在对应版本明确要求迁移时执行。先停止应用（在运行 `npm run dev` 的终端按 `Ctrl+C`）并完成备份，确认 PostgreSQL 在运行，然后逐项迁移：

```bash
npm run migrate:collection
npm run migrate:selection
npm run migrate:publishing
npm run migrate:store
npm run migrate:settlement
npm run migrate:maintenance
npm run migrate:logistics
```

首次从 SQLite 切换到 PostgreSQL 时执行一次 `npm run migrate:sqlite-to-postgres`。该命令拒绝向非空业务表合并数据，不要重复执行；原 `.sqlite` 文件不会被删除。迁移完成后重新执行 `npm run dev`。

### 故障排查

先收集状态和日志：

```bash
docker compose ps
docker compose logs --tail=200 postgres
docker compose config
```

常见情况：

- `address already in use`：宿主机 `5432` 已被占用，改用 `POSTGRES_PORT=5433 docker compose up -d postgres`，并同步更新 `.env` 里的 `*_DATABASE_URL`。
- 七个服务启动即退出并报连接错误：确认 `docker compose ps` 显示 postgres 为 healthy。
- 数据库容器反复重启：执行 `docker compose logs --tail=200 postgres`，从第一条错误开始排查。
- 紫鸟设置不可选：确认紫鸟/ZClaw 客户端已登录、Bridge 已启动，并执行 `ziniao-cli store list`；如 CLI 不在 `PATH`，设置 `ZINIAO_CLI_PATH` 后重启。
- 磁盘持续增长：使用 `docker system df` 检查 `postgres-data`，并确认 `data/` 中的媒体确实仍需保留；不要直接删除 PostgreSQL volume 或浏览器 profile 文件。

## 状态检查

本地开发时可检查各端口是否监听：

```bash
for port in 3000 4101 4102 4103 4104 4105 4106 4107; do
  lsof -nP -iTCP:$port -sTCP:LISTEN
done
```

服务令牌每次启动都会重新生成，因此不要把令牌复制到命令历史、文档、截图或日志中。需要查看本地开发错误时，直接查看运行 `npm run dev` 的终端输出。

## 日常验证

```bash
npm test
npm run typecheck
npm run lint
npm run build
```

采集功能改动后，除上述命令外，还应在浏览器打开采集工作台和任一商品详情页，确认主图区、SKU 主图和详情图区都能读取本地资源。

## 本地数据库迁移

先确认 PostgreSQL 正常运行，再在对应服务代码或数据库结构更新后执行：

```bash
npm run migrate:collection
npm run migrate:selection
npm run migrate:publishing
npm run migrate:store
npm run migrate:settlement
npm run migrate:maintenance
npm run migrate:logistics
```

迁移前先停止系统；迁移完成后再执行 `npm run dev`。
