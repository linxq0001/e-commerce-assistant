/**
 * 单进程本地出站代理 PM2 配置（macOS 常驻运行）
 *
 * 架构边界：
 * - 零开放本地端口、零直连数据库，仅通过 HTTPS Worker API (/api/worker/*) 与云端 apps/api 通信
 * - 单一进程 eca-local-agent 按能力（1688, aliexpress, shein, ziniao, cloak, shopmell）拉取并执行全部 17 类浏览器/本地任务
 * - 内置按浏览器 Profile / 紫鸟店铺的串行互斥锁、心跳续约与 paused_auth 断点恢复
 *
 * 启动前请确认：
 * 1. 已执行 `npm run build --workspace @commerce/local-agent` 生成 `apps/local-agent/dist/index.js`
 * 2. `.env`（或 `ENV_FILE`）已配置 `API_BASE_URL`（如线上域名）与 `INTERNAL_API_TOKEN`
 * 3. 已在当前图形桌面会话登录紫鸟客户端，且按需设置固定 `PROFILE_DIR`
 */
const configuredEnvFile = process.env.ENV_FILE ? process.env.ENV_FILE.trim() : "";
const rootEnvFile = configuredEnvFile
  ? (configuredEnvFile.startsWith("/") ? configuredEnvFile : `${__dirname}/${configuredEnvFile}`)
  : `${__dirname}/.env`;

module.exports = {
  apps: [
    {
      name: "eca-local-agent",
      cwd: `${__dirname}/apps/local-agent`,
      script: "dist/index.js",
      node_args: `--env-file-if-exists=${rootEnvFile}`,
      max_memory_restart: "2048M",
      restart_delay: 5000,
      env: {
        NODE_ENV: "production",
        WORKER_ID: "local-mac-agent-01",
        ENABLED_CAPABILITIES: "1688,aliexpress,shein,ziniao,cloak,shopmell",
      },
    },
  ],
};
