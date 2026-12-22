-- ============================================================================
-- Supabase 单库多 Schema + RLS 基线配置脚本
-- 用途：
-- 1. 为七个微服务预先创建独立 Schema，避免在 Supabase 单库 postgres 下冲突
-- 2. 启用 Row Level Security (RLS) 并默认拒绝匿名角色 (anon / authenticated)
--    所有云端控制面 API Route 均在服务端通过 SUPABASE_SERVICE_ROLE_KEY 访问
--    所有本地执行面 Worker 均通过 PostgreSQL 连接串直连访问
-- ============================================================================

DO $$
DECLARE
  s TEXT;
  schemas TEXT[] := ARRAY[
    'collection',
    'selection',
    'publishing',
    'store',
    'settlement',
    'maintenance',
    'logistics'
  ];
BEGIN
  FOREACH s IN ARRAY schemas LOOP
    EXECUTE format('CREATE SCHEMA IF NOT EXISTS %I', s);
    EXECUTE format('REVOKE ALL ON SCHEMA %I FROM anon, authenticated', s);
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO service_role', s);
    EXECUTE format('GRANT ALL ON ALL TABLES IN SCHEMA %I TO service_role', s);
    EXECUTE format(
      'ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT ALL ON TABLES TO service_role',
      s
    );
  END LOOP;
END
$$;

-- 在完成 `npm run migrate:all` 后，可再次执行下方语句为所有核心队列与心跳表启用 RLS：
DO $$
DECLARE
  s TEXT;
  tbl TEXT;
  schemas TEXT[] := ARRAY[
    'collection',
    'selection',
    'publishing',
    'store',
    'settlement',
    'maintenance',
    'logistics'
  ];
  tables TEXT[] := ARRAY['persisted_jobs', 'worker_state', 'schema_migrations'];
BEGIN
  FOREACH s IN ARRAY schemas LOOP
    FOREACH tbl IN ARRAY tables LOOP
      IF to_regclass(format('%I.%I', s, tbl)) IS NOT NULL THEN
        EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', s, tbl);
      END IF;
    END LOOP;
  END LOOP;
END
$$;

-- 注意：如需通过 Supabase PostgREST (/rest/v1) 读写上述 Schema，
-- 请在 Supabase Dashboard -> Settings -> API -> Exposed schemas 中添加：
-- collection, selection, publishing, store, settlement, maintenance, logistics
