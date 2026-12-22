/**
 * 本地执行面 PM2 配置（macOS 常驻运行）
 * 仅承载强依赖本地紫鸟客户端、浏览器 Profile、住宅宽带或长耗时异步队列的服务与 Worker。
 *
 * 启动前请确认：
 * 1. 已将 .env 中的 DATABASE_URL 指向云端 Supabase (6543 Pooler)
 * 2. 已在当前登录桌面会话打开紫鸟客户端（供 store-service 调用）
 * 3. 如需调整启动命令，请核对各服务 package.json 中的 scripts 名称
 */
module.exports = {
  apps: [
    {
      name: 'eca-store-service',
      cwd: './services/store-service',
      script: 'npm',
      args: 'run start',
      max_memory_restart: '1200M',
      restart_delay: 5000,
      env: {
        NODE_ENV: 'production',
        WORKER_ID: 'local-mac-store-01',
        WORKER_CAPABILITIES: 'ziniao',
      },
    },
    {
      name: 'eca-collection-service',
      cwd: './services/collection-service',
      script: 'npm',
      args: 'run start',
      max_memory_restart: '1500M',
      restart_delay: 5000,
      env: {
        NODE_ENV: 'production',
        WORKER_ID: 'local-mac-collection-01',
        WORKER_CAPABILITIES: '1688,shein',
      },
    },
    {
      name: 'eca-selection-worker',
      cwd: './services/selection-service',
      script: 'npm',
      args: 'run start:worker',
      max_memory_restart: '1200M',
      restart_delay: 5000,
      env: {
        NODE_ENV: 'production',
        WORKER_ID: 'local-mac-selection-01',
      },
    },
    {
      name: 'eca-publishing-worker',
      cwd: './services/publishing-service',
      script: 'npm',
      args: 'run start:worker',
      max_memory_restart: '1500M',
      restart_delay: 5000,
      env: {
        NODE_ENV: 'production',
        WORKER_ID: 'local-mac-publishing-01',
      },
    },
  ],
};
