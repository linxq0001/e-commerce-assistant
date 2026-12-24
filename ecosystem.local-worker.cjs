/**
 * 本地纯出站 HTTP 爬取节点 PM2 配置（macOS 常驻运行）
 *
 * 架构边界：
 * - 零开放本地端口、零直连数据库（本地不配置 *_DATABASE_URL，不监听 4101~4107）
 * - 仅保留 3 个强依赖本机浏览器/紫鸟桌面会话/住宅宽带的出站爬取 Worker：
 *   1. eca-collection-worker: 1688 商品采集、以图搜款、SHEIN 搜索发现（通过 HTTPS DB RPC 拉取任务并上传图片到服务器）
 *   2. eca-store-worker: 紫鸟浏览器抓取 SHEIN 市场分析（通过 HTTPS DB RPC 拉取任务并回传榜单）
 *   3. eca-logistics-worker: ShopMell Playwright 自动化（通过 HTTPS DB RPC 拉取任务并回传同步结果）
 * - 发布、首架巡检、AI 生图/文案、选品、结算、维护及全部 SHEIN OpenAPI 均在服务器 43.133.218.253 内运行。
 *
 * 启动前请确认：
 * 1. 已执行 `npm run build` 生成各服务 `dist/worker.js`
 * 2. `.env`（或 `ENV_FILE`）已配置 `COLLECTION_SERVICE_REMOTE_DB_URL`、`STORE_SERVICE_REMOTE_DB_URL`、
 *    `LOGISTICS_SERVICE_REMOTE_DB_URL`、`COLLECTION_SERVICE_URL`、`INTERNAL_API_TOKEN` 及对应 `*_SERVICE_TOKEN`
 * 3. 已在当前图形桌面会话登录紫鸟客户端，且设置固定 `BROWSER_PROFILE_DIR`
 */
const configuredEnvFile = process.env.ENV_FILE ? process.env.ENV_FILE.trim() : "";
const rootEnvFile = configuredEnvFile
  ? (configuredEnvFile.startsWith("/") ? configuredEnvFile : `${__dirname}/${configuredEnvFile}`)
  : `${__dirname}/.env`;

module.exports = {
  apps: [
    {
      name: "eca-collection-worker",
      cwd: `${__dirname}/services/collection-service`,
      script: "dist/worker.js",
      node_args: `--env-file-if-exists=${rootEnvFile}`,
      max_memory_restart: "1500M",
      restart_delay: 5000,
      env: {
        NODE_ENV: "production",
        WORKER_ID: "local-mac-collection-worker-01",
        WORKER_CAPABILITIES: "1688,shein",
      },
    },
    {
      name: "eca-store-worker",
      cwd: `${__dirname}/services/store-service`,
      script: "dist/worker.js",
      node_args: `--env-file-if-exists=${rootEnvFile}`,
      max_memory_restart: "1200M",
      restart_delay: 5000,
      env: {
        NODE_ENV: "production",
        STORE_SERVICE_MODE: "local",
        WORKER_ID: "local-mac-store-worker-01",
        WORKER_CAPABILITIES: "ziniao,cloak",
      },
    },
    {
      name: "eca-logistics-worker",
      cwd: `${__dirname}/services/logistics-service`,
      script: "dist/worker.js",
      node_args: `--env-file-if-exists=${rootEnvFile}`,
      max_memory_restart: "1200M",
      restart_delay: 5000,
      env: {
        NODE_ENV: "production",
        WORKER_ID: "local-mac-logistics-worker-01",
        WORKER_CAPABILITIES: "shopmell",
      },
    },
  ],
};
