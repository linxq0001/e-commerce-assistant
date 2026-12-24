-- Modular monolith single-database bootstrap (platform + 7 domain schemas are created by apps/api/src/db/migrate.ts)
SELECT 'CREATE DATABASE commerce'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'commerce')\gexec
