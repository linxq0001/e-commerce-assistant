import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { openAsyncServiceDatabase, type AsyncServiceDatabase } from "@commerce/service-runtime";
import { NextRequest } from "next/server";
import { POST as createCollection } from "../apps/web/src/app/api/collection/batches/route.js";
import { POST as resumeJob } from "../apps/web/src/app/api/control-plane/jobs/[jobId]/resume/route.js";
import { POST as publishBatch } from "../apps/web/src/app/api/publishing/platform-drafts/batch-publish/route.js";
import { POST as inspectWatchlist } from "../apps/web/src/app/api/selection/radar/[...path]/route.js";
import { listCloudActiveWorkers, listCloudQueueJobs } from "../apps/web/src/lib/cloud-control-plane.js";
import { processCloudCollectionJobs } from "../services/collection-service/src/cloud-job-consumer.js";
import { collectionServiceDefinition } from "../services/collection-service/src/definition.js";
import { processCloudPublishingJobs } from "../services/publishing-service/src/cloud-job-consumer.js";
import { publishingServiceDefinition } from "../services/publishing-service/src/definition.js";
import { unavailablePublishingAdapters } from "../services/publishing-service/src/publishing-browser.js";
import { processCloudSelectionJobs } from "../services/selection-service/src/cloud-job-consumer.js";
import { selectionServiceDefinition } from "../services/selection-service/src/definition.js";

const envPath = process.argv[2] ?? ".run/supabase-link/.env";
const env = parseEnv(readFileSync(envPath, "utf8"));
const runId = randomUUID();
const workerId = `cloud-queue-smoke:${runId}`;
const fixtureUrl = `https://1688.invalid/${runId}`;
const origin = "http://localhost";

function jsonRequest(path: string, body: unknown, headers?: HeadersInit) {
  return new NextRequest(new URL(path, origin), {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

const cases = [
  {
    schema: "collection",
    definition: collectionServiceDefinition,
    kind: "collection.create_batch",
    capability: "1688",
    submit() {
      const form = new FormData();
      form.set("urls", fixtureUrl);
      return createCollection(new Request(`${origin}/api/collection/batches`, {
        method: "POST", headers: { accept: "application/json" }, body: form,
      }));
    },
    consume: (database: AsyncServiceDatabase, capabilities: string[]) =>
      processCloudCollectionJobs(database, {
        workerId, capabilities, now: new Date(),
        async createBatch(_database, body) {
          assert.deepEqual(body, { urls: [fixtureUrl] });
          return { batchId: runId, idempotent: false };
        },
      }),
  },
  {
    schema: "selection",
    definition: selectionServiceDefinition,
    kind: "selection.radar_command",
    capability: "ziniao",
    submit: () => inspectWatchlist(
      jsonRequest("/api/selection/radar/watchlist/inspect", { smokeRunId: runId }),
      { params: Promise.resolve({ path: ["watchlist", "inspect"] }) },
    ),
    consume: (database: AsyncServiceDatabase, capabilities: string[], pause: boolean) =>
      processCloudSelectionJobs(database, {
        workerId, capabilities, now: new Date(),
        async executeRadarCommand(payload) {
          assert.deepEqual(payload, {
            method: "POST", path: "/v2/radar/watchlist/inspect", body: { smokeRunId: runId },
          });
          return pause
            ? { status: 401, body: { code: "login_required" } }
            : { status: 200, body: { smokeRunId: runId } };
        },
      }),
  },
  {
    schema: "publishing",
    definition: publishingServiceDefinition,
    kind: "publishing.batch_publish",
    capability: "shein",
    submit: () => publishBatch(jsonRequest(
      "/api/publishing/platform-drafts/batch-publish",
      { smokeRunId: runId },
      { "idempotency-key": workerId },
    )),
    consume: (database: AsyncServiceDatabase, capabilities: string[]) =>
      processCloudPublishingJobs(database, {
        workerId, capabilities, now: new Date(), dataDir: ".",
        adapters: unavailablePublishingAdapters(),
        async batchPublish(_database, _dataDir, _adapters, _collection, body, idempotencyKey) {
          assert.deepEqual(body, { smokeRunId: runId });
          assert.equal(idempotencyKey, workerId);
          return {
            idempotent: false,
            response: { batchId: runId, platform: "shein", summary: { started: 0, blocked: 0, total: 0 }, items: [] },
          };
        },
      }),
  },
] as const;

function restrictClaim(database: AsyncServiceDatabase, jobId: string): AsyncServiceDatabase {
  return {
    ...database,
    transaction: (fn) => database.transaction((tx) => fn({
      ...tx,
      // Keep the real query and row lock. The smoke Worker may claim only its own fixture.
      async query<T extends Record<string, unknown> = Record<string, unknown>>(sql: string, values?: unknown[]) {
        return (await tx.query<T>(sql, values)).filter((row) => row.jobId === jobId);
      },
    })),
  };
}

async function main() {
  const key = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const apiUrl = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  assert(key && apiUrl && env.DATABASE_URL, `配置缺少 SUPABASE_SERVICE_ROLE_KEY、NEXT_PUBLIC_SUPABASE_URL 或 DATABASE_URL，请检查 ${envPath}`);
  const api = new URL(apiUrl);
  const databaseUrl = new URL(env.DATABASE_URL);
  const project = /^([a-z]+)\.supabase\.co$/.exec(api.hostname)?.[1];
  assert(project && api.origin === `https://${project}.supabase.co` && api.pathname === "/" && !api.search && !api.hash,
    "NEXT_PUBLIC_SUPABASE_URL 必须是 Supabase 项目地址");
  assert(databaseUrl.protocol === "postgresql:" && databaseUrl.port === "6543"
    && databaseUrl.hostname.endsWith(".pooler.supabase.com")
    && databaseUrl.username === `postgres.${project}`,
  "DATABASE_URL 必须是同一项目的 6543 Transaction Pooler");

  Object.assign(process.env, {
    DEPLOYMENT_MODE: "cloud",
    NEXT_PUBLIC_SUPABASE_URL: api.origin,
    SUPABASE_SERVICE_ROLE_KEY: key,
    SKIP_STARTUP_MIGRATIONS: "true",
    DATABASE_SCHEMA_ISOLATION: "service",
  });

  for (const { schema } of cases) {
    const workers = await listCloudActiveWorkers(schema, { maxAgeMs: 60_000 });
    assert(!workers.some((worker) => worker.online), `${schema} 有运行中的 Worker，请使用独立联调项目`);
  }

  for (const scenario of cases) {
    const { schema, definition, kind, capability } = scenario;
    process.env[`${schema.toUpperCase()}_SERVICE_DATABASE_SCHEMA`] = schema;
    const database = await openAsyncServiceDatabase(definition, { dataDir: ".", databaseUrl: databaseUrl.href });
    try {
      assert(!(await database.queryOne(
        "SELECT 1 FROM persisted_jobs WHERE kind = $1 AND status = 'queued' LIMIT 1", [kind],
      )), `${schema} 已有待执行任务，请使用独立联调项目`);
      const accepted = await scenario.submit();
      assert.equal(accepted.status, 202, `${kind} 入队失败`);
      const { jobId } = await accepted.json() as { jobId: string };
      assert(jobId, `${kind} 缺少 jobId`);
      const readJob = async () => {
        const job = (await listCloudQueueJobs(schema)).find((candidate) => candidate.jobId === jobId);
        assert(job?.kind === kind, `${kind} 无法从 Data API 读取测试任务`);
        return job;
      };
      assert.deepEqual((await readJob()).requiredCapabilities, [capability]);
      assert.equal((await readJob()).status, "queued");
      const workerDatabase = restrictClaim(database, jobId);
      assert.equal(await scenario.consume(workerDatabase, [], false), false, `${kind} 无能力标签的 Worker 认领了任务`);
      if (schema === "selection") {
        assert.equal(await scenario.consume(workerDatabase, [capability], true), true);
        const paused = await readJob();
        assert.equal(paused.status, "paused_auth");
        assert.deepEqual(paused.checkpoint, {
          stage: "radar_command", path: "/v2/radar/watchlist/inspect", httpStatus: 401,
        });
        const resumed = await resumeJob(jsonRequest(`/api/control-plane/jobs/${jobId}/resume`, { service: schema }), {
          params: Promise.resolve({ jobId }),
        });
        assert.equal(resumed.status, 200, `${kind} 恢复失败`);
        assert.equal((await readJob()).status, "queued");
      }
      assert.equal(await scenario.consume(workerDatabase, [capability], false), true);
      const completed = await readJob();
      assert.equal(completed.status, "completed", completed.errorMessage ?? undefined);
      assert.equal(completed.claimedBy, workerId);
      const result = completed.result;
      assert(schema === "selection"
        ? result?.status === 200 && (result.body as { smokeRunId?: string })?.smokeRunId === runId
        : result?.batchId === runId, `${kind} 结果写回不匹配`);
      console.log(`${kind}: queued → ${schema === "selection" ? "paused_auth → queued → " : ""}completed`);
    } finally {
      try {
        await database.execute("DELETE FROM persisted_jobs WHERE kind = $1 AND strpos(payload_json, $2) > 0", [kind, runId]);
      } finally {
        await database.close();
      }
    }
  }
}

try {
  await main();
} catch (error) {
  const secret = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  let message = error instanceof Error ? error.message : String(error);
  if (secret) message = message.replaceAll(secret, "[redacted]");
  console.error(message);
  process.exitCode = 1;
}
