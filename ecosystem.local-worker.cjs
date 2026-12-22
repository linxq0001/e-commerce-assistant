/**
 * 本地执行面 PM2 配置（macOS 常驻运行）
 * 仅承载强依赖本地紫鸟客户端、浏览器 Profile、住宅宽带或长耗时异步队列的服务与 Worker。
 *
 * 启动前请确认：
 * 1. 已执行 `npm run build` 生成各服务 `dist/main.js` 与 `dist/worker.js`
 * 2. 已将环境变量文件中的 `DATABASE_URL` 指向云端 Supabase (6543 Pooler)，并用 `DIRECT_URL` 跑完 `npm run migrate:all`
 *    （默认读取仓库根目录 `.env`，也可用 `ENV_FILE=.run/supabase-link/.env pm2 start ecosystem.local-worker.cjs` 隔离联调）
 * 3. 已在当前登录桌面会话打开紫鸟客户端（供 store-service 调用）
 * 4. 建议设置 `BROWSER_PROFILE_DIR` 为固定绝对路径，防止 1688 登录态因工作目录变动丢失
 */
const configuredEnvFile = process.env.ENV_FILE ? process.env.ENV_FILE.trim() : "";
const rootEnvFile = configuredEnvFile
  ? (configuredEnvFile.startsWith("/") ? configuredEnvFile : `${__dirname}/${configuredEnvFile}`)
  : `${__dirname}/.env`;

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
    ...(process.env.INCLUDE_READ_APIS === "true"
      ? [
          {
            name: "eca-selection-service",
            cwd: `${__dirname}/services/selection-service`,
            script: "dist/main.js",
            node_args: `--env-file-if-exists=${rootEnvFile}`,
            max_memory_restart: "800M",
            restart_delay: 5000,
            env: { NODE_ENV: "production" },
          },
          {
            name: "eca-publishing-service",
            cwd: `${__dirname}/services/publishing-service`,
            script: "dist/main.js",
            node_args: `--env-file-if-exists=${rootEnvFile}`,
            max_memory_restart: "800M",
            restart_delay: 5000,
            env: { NODE_ENV: "production" },
          },
          {
            name: "eca-settlement-service",
            cwd: `${__dirname}/services/settlement-service`,
            script: "dist/main.js",
            node_args: `--env-file-if-exists=${rootEnvFile}`,
            max_memory_restart: "600M",
            restart_delay: 5000,
            env: { NODE_ENV: "production" },
          },
          {
            name: "eca-maintenance-service",
            cwd: `${__dirname}/services/maintenance-service`,
            script: "dist/main.js",
            node_args: `--env-file-if-exists=${rootEnvFile}`,
            max_memory_restart: "600M",
            restart_delay: 5000,
            env: { NODE_ENV: "production" },
          },
          {
            name: "eca-logistics-service",
            cwd: `${__dirname}/services/logistics-service`,
            script: "dist/main.js",
            node_args: `--env-file-if-exists=${rootEnvFile}`,
            max_memory_restart: "800M",
            restart_delay: 5000,
            env: { NODE_ENV: "production" },
          },
        ]
      : []),
  ],
};
