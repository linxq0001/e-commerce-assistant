import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Client } from "pg";
import { createCollectionService } from "../services/collection-service/src/service.js";
import { createLogisticsService } from "../services/logistics-service/src/service.js";
import { createMaintenanceService } from "../services/maintenance-service/src/service.js";
import { createPublishingService } from "../services/publishing-service/src/service.js";
import { createSelectionService } from "../services/selection-service/src/service.js";
import { createSettlementService } from "../services/settlement-service/src/service.js";
import { createStoreService } from "../services/store-service/src/service.js";
import type { LocalService } from "@commerce/service-runtime";
import { close, listen } from "./support/http-service.js";

const connectionString =
  process.env.POSTGRES_TEST_URL ??
  process.env.PUBLISHING_POSTGRES_TEST_URL ??
  process.env.STORE_POSTGRES_TEST_URL;

const schemaPrefix = `e2e_test_${randomUUID().replaceAll("-", "").slice(0, 10)}`;
let admin: Client | undefined;
const createdSchemas: string[] = [];
const cleanups: Array<() => Promise<void>> = [];

describe.skipIf(!connectionString)("PostgreSQL 18 cross-service runtime contract", () => {
  beforeAll(async () => {
    admin = new Client({ connectionString });
    await admin.connect();
  }, 30_000);

  afterAll(async () => {
    await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
    if (admin) {
      for (const schema of createdSchemas.splice(0)) {
        await admin.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schema)} CASCADE`);
      }
      await admin.end();
    }
  });

  test("migrates and boots all seven async HTTP services against isolated PostgreSQL schemas", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "pg-services-e2e-"));
    cleanups.push(() => rm(dataRoot, { recursive: true, force: true }));

    const urlForSchema = async (serviceKey: string): Promise<string> => {
      const schema = `${schemaPrefix}_${serviceKey}`;
      createdSchemas.push(schema);
      await admin!.query(`CREATE SCHEMA ${quoteIdentifier(schema)}`);
      const url = new URL(connectionString!);
      url.searchParams.set("options", `-csearch_path=${schema}`);
      return url.toString();
    };

    const started: Array<{
      serviceName: string;
      token: string;
      instance: LocalService;
      baseUrl: string;
      samplePath: string;
    }> = [];

    const specs: Array<{
      key: string;
      serviceName: string;
      samplePath: string;
      start: (databaseUrl: string, token: string, dataDir: string) => Promise<LocalService>;
    }> = [
      {
        key: "collection",
        serviceName: "collection-service",
        samplePath: "/v1/collection-connections",
        start: (databaseUrl, token, dataDir) =>
          createCollectionService({ dataDir, databaseUrl, token }),
      },
      {
        key: "selection",
        serviceName: "selection-service",
        samplePath: "/v1/product-selections",
        start: (databaseUrl, token, dataDir) =>
          createSelectionService({
            dataDir,
            databaseUrl,
            token,
            collectionService: { async createBatch() { return { batchId: "pricing-test" }; }, async getBatch() { return undefined; } },
          }),
      },
      {
        key: "publishing",
        serviceName: "publishing-service",
        samplePath: "/v1/drafts",
        start: (databaseUrl, token, dataDir) =>
          createPublishingService({ dataDir, databaseUrl, token }),
      },
      {
        key: "store",
        serviceName: "store-service",
        samplePath: "/v1/stores",
        start: (databaseUrl, token, dataDir) =>
          createStoreService({
            dataDir,
            databaseUrl,
            token,
            adapters: { "shein-us-marketplace": {} as never },
            recoveryIntervalMs: 0,
          }),
      },
      {
        key: "settlement",
        serviceName: "settlement-service",
        samplePath: "/v1/imports",
        start: (databaseUrl, token, dataDir) =>
          createSettlementService({
            dataDir,
            databaseUrl,
            token,
            selectionService: { baseUrl: "http://127.0.0.1:1", token: "unused" },
            schedulerPollIntervalMs: 0,
          }),
      },
      {
        key: "maintenance",
        serviceName: "maintenance-service",
        samplePath: "/v1/cn46-backfills",
        start: (databaseUrl, token, dataDir) =>
          createMaintenanceService({
            dataDir,
            databaseUrl,
            token,
            storeGateway: { baseUrl: "http://127.0.0.1:1", token: "unused" },
          }),
      },
      {
        key: "logistics",
        serviceName: "logistics-service",
        samplePath: "/v1/connections",
        start: (databaseUrl, token, dataDir) =>
          createLogisticsService({
            dataDir,
            databaseUrl,
            token,
            syncIntervalMs: 0,
          }),
      },
    ];

    for (const spec of specs) {
      const databaseUrl = await urlForSchema(spec.key);
      const token = `${spec.key}-pg-token`;
      const instance = await spec.start(
        databaseUrl,
        token,
        join(dataRoot, spec.serviceName),
      );
      const baseUrl = await listen(instance.server);
      cleanups.push(async () => {
        await close(instance.server);
        await instance.close();
      });
      started.push({
        serviceName: spec.serviceName,
        token,
        instance,
        baseUrl,
        samplePath: spec.samplePath,
      });
    }

    await Promise.all(
      started.map(async ({ serviceName, token, baseUrl, samplePath }) => {
        const health = await fetch(`${baseUrl}/v1/health`, {
          headers: { authorization: `Bearer ${token}` },
        });
        expect(health.status).toBe(200);
        expect(await health.json()).toMatchObject({
          service: serviceName,
          status: "available",
          database: "ready",
        });

        const sample = await fetch(`${baseUrl}${samplePath}`, {
          headers: { authorization: `Bearer ${token}` },
        });
        expect(sample.status, `${serviceName} GET ${samplePath}`).toBe(200);
      }),
    );

    const selection = started.find((item) => item.serviceName === "selection-service")!;
    const createForwarderResponse = await fetch(`${selection.baseUrl}/v1/forwarders`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${selection.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        name: "PG 集成测试货代",
        internationalFreightCnyPerKg: 26,
        packingFeeCny: 5,
        operationFeeCny: 1,
        lastMileFeeCny: 40,
      }),
    });
    expect(createForwarderResponse.status).toBe(201);
    const listForwardersResponse = await fetch(`${selection.baseUrl}/v1/forwarders`, {
      headers: { authorization: `Bearer ${selection.token}` },
    });
    expect(listForwardersResponse.status).toBe(200);
    const directory = await listForwardersResponse.json() as { items: Array<{ name: string }> };
    expect(directory.items.some((entry) => entry.name === "PG 集成测试货代")).toBe(true);

    const selectionHeaders = { authorization: `Bearer ${selection.token}`, "content-type": "application/json" };
    const created = await fetch(`${selection.baseUrl}/v1/product-selections`, {
      method: "POST",
      headers: { ...selectionHeaders, "idempotency-key": "pg-test-pricing-plans" },
      body: JSON.stringify({
        category: "women_shoes",
        supplierProductUrl: "https://detail.1688.com/offer/1001.html",
        supplierPriceCny: 50,
        weightKg: 0.5,
        competitorProductUrl: "https://us.shein.com/product-p-2002.html",
        competitorPriceUsd: 45,
      }),
    });
    expect(created.status).toBe(201);
    const { item } = await created.json() as { item: { selectionId: string; forwarder: { forwarderId: string } } };
    const selectionUrl = `${selection.baseUrl}/v1/product-selections/${item.selectionId}`;
    const plansUrl = `${selectionUrl}/pricing-plans/${item.forwarder.forwarderId}`;
    const changePlan = (body: object) => fetch(plansUrl, {
      method: "POST", headers: selectionHeaders, body: JSON.stringify(body),
    });
    const plans = [];
    for (const quoteUsd of [55, 60]) {
      const response = await changePlan({ action: "create", name: `方案 ${quoteUsd}`, quoteUsd, discountRate: 0.75 });
      expect(response.status).toBe(200);
      plans.push(await response.json() as { planId: string });
    }

    const activations = await Promise.all(plans.map(({ planId }) => changePlan({ action: "activate", planId })));
    expect(activations.map(({ status }) => status)).toEqual([200, 200]);
    const stored = await fetch(selectionUrl, { headers: selectionHeaders });
    expect(stored.status).toBe(200);
    const body = await stored.json() as {
      pricingPlans: Array<{ quoteUsd: number; discountRate: number; isCurrent: boolean }>;
      marketingPricing: { quoteUsd: number; discountRate: number };
    };
    const active = body.pricingPlans.filter((plan) => plan.isCurrent);
    expect(active).toHaveLength(1);
    expect([55, 60]).toContain(active[0]!.quoteUsd);
    expect(body.marketingPricing).toMatchObject({ quoteUsd: active[0]!.quoteUsd, discountRate: 0.75 });

  }, 45_000);
});

function quoteIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}
