import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  claimNextJob,
  completeJob,
  enqueueJob,
  failJob,
  getJob,
  heartbeatWorker,
  listWorkers,
  reclaimExpiredLeases,
  reportJobProgress,
  resumePausedJob,
} from "../src/jobs/queue.js";
import { createIsolatedTestDatabase } from "./helpers/test-db.js";

describe("PostgreSQL platform.jobs queue", () => {
  let dbHandle: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;

  beforeAll(async () => {
    dbHandle = await createIsolatedTestDatabase("eca_queue_test");
  });

  afterAll(async () => {
    await dbHandle?.cleanup();
  });

  test("claims jobs atomically with SKIP LOCKED and capability filtering", async () => {
    const job1 = await enqueueJob(dbHandle.ctx.db, {
      type: "collection.1688.fetch",
      capability: "1688",
      payload: { url: "https://detail.1688.com/offer/1.html" },
    });
    const job2 = await enqueueJob(dbHandle.ctx.db, {
      type: "store.ziniao.market",
      capability: "ziniao",
      payload: { storeId: "s-1" },
    });

    // Two concurrent 1688 claims: only one should claim job1, the other gets null
    const [claimA, claimB] = await Promise.all([
      claimNextJob(dbHandle.ctx.pool, {
        workerId: "w-1",
        capabilities: ["1688"],
        leaseSeconds: 60,
      }),
      claimNextJob(dbHandle.ctx.pool, {
        workerId: "w-2",
        capabilities: ["1688"],
        leaseSeconds: 60,
      }),
    ]);

    const claimed = [claimA, claimB].filter((x) => x !== null);
    expect(claimed).toHaveLength(1);
    expect(claimed[0]?.id).toBe(job1.id);
    expect(claimed[0]?.status).toBe("running");
    expect(claimed[0]?.attempts).toBe(1);

    // Ziniao job still queued and claimable by ziniao worker
    const claimZiniao = await claimNextJob(dbHandle.ctx.pool, {
      workerId: "w-ziniao",
      capabilities: ["ziniao"],
      leaseSeconds: 60,
    });
    expect(claimZiniao?.id).toBe(job2.id);

    await completeJob(dbHandle.ctx.db, job1.id, {
      workerId: claimed[0]!.workerId!,
      result: { ok: true },
    });
    await completeJob(dbHandle.ctx.db, job2.id, {
      workerId: "w-ziniao",
      result: { rows: 10 },
    });
  });

  test("supports paused_auth checkpoint and manual resume", async () => {
    const job = await enqueueJob(dbHandle.ctx.db, {
      type: "collection.1688.fetch",
      capability: "1688",
      payload: { offerId: "123" },
    });

    const claimed = await claimNextJob(dbHandle.ctx.pool, {
      workerId: "mac-01",
      capabilities: ["1688"],
      leaseSeconds: 60,
    });
    expect(claimed?.id).toBe(job.id);

    const paused = await reportJobProgress(dbHandle.ctx.db, job.id, {
      workerId: "mac-01",
      status: "paused_auth",
      checkpoint: {
        reason: "1688_captcha_required",
        code: "captcha",
        screenshotMediaId: "media-001",
      },
    });
    expect(paused.status).toBe("paused_auth");
    expect(paused.leaseExpiresAt).toBeNull();
    expect(paused.checkpoint?.reason).toBe("1688_captcha_required");

    const resumed = await resumePausedJob(dbHandle.ctx.db, job.id, {
      note: "user solved captcha",
    });
    expect(resumed.status).toBe("queued");
    expect(resumed.workerId).toBeNull();

    const reclaimed = await claimNextJob(dbHandle.ctx.pool, {
      workerId: "mac-01",
      capabilities: ["1688"],
      leaseSeconds: 60,
    });
    expect(reclaimed?.id).toBe(job.id);
    expect(reclaimed?.attempts).toBe(2);

    const completed = await completeJob(dbHandle.ctx.db, job.id, {
      workerId: "mac-01",
      result: { collected: true },
    });
    expect(completed.status).toBe("succeeded");
  });

  test("retries retryable failures up to maxAttempts and reclaims expired leases", async () => {
    const job = await enqueueJob(dbHandle.ctx.db, {
      type: "shopmell.sync",
      capability: "shopmell",
      payload: {},
      maxAttempts: 2,
    });

    const firstStart = new Date("2026-12-24T10:00:00.000Z");
    const claimed1 = await claimNextJob(
      dbHandle.ctx.pool,
      { workerId: "mac-01", capabilities: ["shopmell"], leaseSeconds: 30 },
      firstStart,
    );
    expect(claimed1?.attempts).toBe(1);

    // Simulate expired lease
    const afterExpiry = new Date("2026-12-24T10:01:00.000Z");
    const reclaimed = await reclaimExpiredLeases(dbHandle.ctx.pool, afterExpiry);
    expect(reclaimed.requeued).toBe(1);

    const claimed2 = await claimNextJob(
      dbHandle.ctx.pool,
      { workerId: "mac-02", capabilities: ["shopmell"], leaseSeconds: 30 },
      afterExpiry,
    );
    expect(claimed2?.attempts).toBe(2);

    // Even if retryable=true, attempts === maxAttempts -> terminal failure
    const failed = await failJob(dbHandle.ctx.db, job.id, {
      workerId: "mac-02",
      errorCode: "network_timeout",
      errorDetail: "ShopMell timed out",
      retryable: true,
    });
    expect(failed.status).toBe("failed");

    const loaded = await getJob(dbHandle.ctx.db, job.id);
    expect(loaded?.errorCode).toBe("network_timeout");
  });

  test("records worker heartbeats idempotently", async () => {
    await heartbeatWorker(dbHandle.ctx.db, {
      workerId: "local-mac-01",
      capabilities: ["1688", "ziniao"],
      status: "idle",
      metadata: { host: "macbook" },
    });
    await heartbeatWorker(dbHandle.ctx.db, {
      workerId: "local-mac-01",
      capabilities: ["1688", "ziniao", "shopmell"],
      status: "busy",
      metadata: { host: "macbook" },
    });

    const workers = await listWorkers(dbHandle.ctx.db);
    expect(workers).toHaveLength(1);
    expect(workers[0]?.status).toBe("busy");
    expect(workers[0]?.capabilities).toEqual(["1688", "ziniao", "shopmell"]);
  });
});
