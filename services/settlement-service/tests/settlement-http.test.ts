import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import type { SelectionPricing, SelectionPricingSource } from "../src/selection-pricing.js";
import { createSettlementService } from "../src/service.js";
import { buildWorkbook, type FixtureCell } from "./support/xlsx-fixture.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

const officialRows: FixtureCell[][] = [
  ["订单类型", "订单号", "订单状态", "商品名称", "货号", "规格", "运单号", "预计商品收入"],
  ["普通订单", "SO-1", "待揽收", "Shoes", "1001", "Black-CN38", "TRACK-1", 21.58],
];

const ledgerRows: FixtureCell[][] = [
  ["内部订单号", "线上订单号", "商品单价", "运费运补", "官方单国际物流费", "尾程面单", "国内代打包", "国际物流单号", "下单时间"],
  [9001, "SO-1", 21.58, 21, 52.8, 0, 2, "TRACK-1", "2026-09-07 11:54:01"],
];

async function startService(selectionPricing: SelectionPricingSource) {
  const dataDir = await mkdtemp(join(tmpdir(), "settlement-http-"));
  const service = createSettlementService({
    dataDir,
    token: "settlement-secret",
    selectionService: selectionPricing,
    now: () => new Date("2026-09-19T00:00:00Z"),
  });
  const baseUrl = await listen(service.server);
  resources.push({
    close: async () => {
      await close(service.server);
      service.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  });
  return baseUrl;
}

function request(baseUrl: string, path: string, init: { method?: string; body?: Uint8Array; headers?: Record<string, string> } = {}) {
  return fetch(`${baseUrl}${path}`, {
    method: init.method ?? "GET",
    headers: { authorization: "Bearer settlement-secret", ...init.headers },
    ...(init.body ? { body: new Uint8Array(init.body) } : {}),
  });
}

describe("settlement service HTTP API", () => {
  test("imports both file kinds and serves the joined profit report", async () => {
    const pricing: SelectionPricing[] = [{
      selectionId: "selection-1001",
      productCode: "1001",
      sourceProductId: "collected-1001",
      category: "women_shoes",
      decision: "selected",
      supplierPriceCny: 40,
      shippingCostCny: 0,
      weightKg: 0.5,
    }];
    const baseUrl = await startService({ listSelectionPricing: async () => pricing });

    const official = await request(baseUrl, "/v1/imports/official-orders", {
      method: "POST",
      headers: { "x-file-name": encodeURIComponent("导出订单.xlsx") },
      body: buildWorkbook(officialRows),
    });
    expect(official.status).toBe(201);
    expect(await official.json()).toMatchObject({ idempotent: false, item: { kind: "official_orders", rowCount: 1, fileName: "导出订单.xlsx" } });

    const repeated = await request(baseUrl, "/v1/imports/official-orders", {
      method: "POST",
      headers: { "x-file-name": encodeURIComponent("导出订单.xlsx") },
      body: buildWorkbook(officialRows),
    });
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toMatchObject({ idempotent: true });

    const ledger = await request(baseUrl, "/v1/imports/forwarder-ledger", {
      method: "POST",
      headers: { "x-file-name": encodeURIComponent("9月6号林小姐96.6.xlsx") },
      body: buildWorkbook(ledgerRows, { sharedStrings: true }),
    });
    expect(ledger.status).toBe(201);
    expect(await ledger.json()).toMatchObject({ item: { kind: "forwarder_ledger", receivedLabel: "9月6号", rowCount: 1 } });

    const report = await request(baseUrl, "/v1/order-profits");
    expect(report.status).toBe(200);
    const body = await report.json() as {
      parameters: { exchangeRateCnyPerUsd: number; lastMileFreightCny: number };
      summary: { receivedOrderCount: number; forwarderCostCny: number; profitCny: number; invalidOrderCount: number };
      orders: Array<{ orderNumber: string; received: boolean; productCode: string; supplierPriceCny: number | null; lastMileFreightCny: number | null; profitCny: number | null }>;
    };
    expect(body.parameters.exchangeRateCnyPerUsd).toBe(7);
    expect(body.parameters.lastMileFreightCny).toBe(21);
    expect(body.summary).toMatchObject({ receivedOrderCount: 1, forwarderCostCny: 54.8, lastMileFreightCny: 21, profitCny: 35.26, invalidOrderCount: 0 });
    expect(body.orders[0]).toMatchObject({
      orderNumber: "SO-1", received: true, productCode: "1001",
      supplierPriceCny: 40, lastMileFreightCny: 21, profitCny: 35.26,
    });

    const imports = await request(baseUrl, "/v1/imports");
    expect(imports.status).toBe(200);
    expect((await imports.json() as { items: unknown[] }).items).toHaveLength(2);
  });

  test("reports an unavailable selection service instead of returning wrong prices", async () => {
    const baseUrl = await startService({
      listSelectionPricing: async () => { throw new Error("selection service is down"); },
    });
    const report = await request(baseUrl, "/v1/order-profits");
    expect(report.status).toBe(502);
    expect(await report.json()).toMatchObject({ code: "selection_service_unavailable", retryable: true });
  });

  test("rejects a ledger whose file name has no receiving date", async () => {
    const baseUrl = await startService({ listSelectionPricing: async () => [] });
    const ledger = await request(baseUrl, "/v1/imports/forwarder-ledger", {
      method: "POST",
      headers: { "x-file-name": encodeURIComponent("ledger.xlsx") },
      body: buildWorkbook(ledgerRows, { sharedStrings: true }),
    });
    expect(ledger.status).toBe(400);
    expect(await ledger.json()).toMatchObject({ code: "invalid_request" });
  });

  test("rejects a body that is not a workbook", async () => {
    const baseUrl = await startService({ listSelectionPricing: async () => [] });
    const response = await request(baseUrl, "/v1/imports/official-orders", {
      method: "POST",
      body: new TextEncoder().encode("not a workbook"),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "unsupported_file" });
  });
});
