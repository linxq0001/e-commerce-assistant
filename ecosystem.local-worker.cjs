/**
 * 本地执行面 PM2 配置（macOS 常驻运行）
 * 仅承载强依赖本地紫鸟客户端、浏览器 Profile、住宅宽带或长耗时异步队列的服务与 Worker。
 *
 * 启动前请确认：
 * 1. 已执行 `npm run build` 生成各服务 `dist/main.js` 与 `dist/worker.js`
 * 2. 已将根目录 `.env` 中的 `DATABASE_URL` 指向云端 Supabase (6543 Pooler)，并用 `DIRECT_URL` 跑完 `npm run migrate:all`
 * 3. 已在当前登录桌面会话打开紫鸟客户端（供 store-service 调用）
 * 4. 建议在 `.env` 中设置 `BROWSER_PROFILE_DIR` 为固定绝对路径，防止 1688 登录态因工作目录变动丢失
 */
const rootEnvFile = `${__dirname}/.env`;

module.exports = {
  apps: [
    {
      name: "eca-store-service",
      cwd: `${__dirname}/services/store-service`,
      script: "dist/main.js",
      node_args: `--env-file-if-exists=${rootEnvFile}`,
      max_memory_restart: "1200M",
      restart_delay: 5000,
      env: {
        NODE_ENV: "production",
        WORKER_ID: "local-mac-store-01",
        WORKER_CAPABILITIES: "ziniao",
      },
    },
    {
      name: "eca-collection-service",
      cwd: `${__dirname}/services/collection-service`,
      script: "dist/main.js",
      node_args: `--env-file-if-exists=${rootEnvFile}`,
      max_memory_restart: "1500M",
      restart_delay: 5000,
      env: {
        NODE_ENV: "production",
        WORKER_ID: "local-mac-collection-api-01",
        WORKER_CAPABILITIES: "1688,shein",
      },
    },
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
      name: "eca-selection-worker",
      cwd: `${__dirname}/services/selection-service`,
      script: "dist/worker.js",
      node_args: `--env-file-if-exists=${rootEnvFile}`,
      max_memory_restart: "1200M",
      restart_delay: 5000,
      env: {
        NODE_ENV: "production",
        WORKER_ID: "local-mac-selection-01",
        WORKER_CAPABILITIES: "1688,shein,ziniao",
      },
    },
    {
      name: "eca-publishing-worker",
      cwd: `${__dirname}/services/publishing-service`,
      script: "dist/worker.js",
      node_args: `--env-file-if-exists=${rootEnvFile}`,
      max_memory_restart: "1500M",
      restart_delay: 5000,
      env: {
        NODE_ENV: "production",
        WORKER_ID: "local-mac-publishing-01",
        WORKER_CAPABILITIES: "shein,ziniao",
      },
    },
  ],
};
