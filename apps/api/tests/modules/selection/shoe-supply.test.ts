import { test } from "vitest";
import assert from "node:assert/strict";
import { parseShoeSales, shoeQuote } from "../../../src/modules/selection/shoe-supply.js";
import { evaluateAutoSelectionWithForwarder, evaluateWithForwarder } from "../../../src/modules/selection/product-selection.js";
import { buildCandidateCurrentPricingPlan } from "../../../src/modules/selection/auto-selection-store.js";
import { pickMatchingSheinProductForSkc } from "../../../src/modules/selection/auto-selection-runner.js";
import { computeWeightedSelectionScore } from "../../../src/modules/selection/auto-selection-rules.js";
import { readVerification, shoeChecks } from "../../../src/modules/selection/shoe-supply.js";

test("only rolling 30-day pair counts with proven bounds qualify", () => {
  for (const [text, status] of Object.entries({
    "近30天成交29双": "reject", "近30天成交30双": "pass", "近30天成交100+双": "priority",
    "近30天成交29双至100双": "review", "近30天成交29双或以上": "review",
    "近30天成交100双/全店": "review", "近30天成交99双": "pass",
    "近30天成交20+双": "review", "近30天成交20-35双": "review", "近30天成交10-29双": "reject",
    "月销200双": "review", "近30天成交200件": "review", "近30天成交200笔": "review",
    "近30天付款100人": "review", "累计成交100双": "review", "回头率50%": "review",
    "近30天成交20双以上": "review", "全店近30天成交200双": "review",
    "近30天成交30-120双": "pass", "近30天成交12双 近30天成交300双": "review",
    "近30天低价 3200+件": "review", "近30天成交2万+双": "priority",
  })) assert.equal(parseShoeSales(text).status, status, text);
  assert.deepEqual(parseShoeSales("近30天成交29双至100双"), {
    raw: "近30天成交29双至100双", period: "近30天", unit: "双", lower: 29, upper: 100, status: "review",
  });
  assert.equal(parseShoeSales("近30天成交29双至100件").status, "review");
  assert.equal(parseShoeSales("近30天成交100件", true).status, "priority");
});

test("discounted USD cents and CNY cents both cover 110% cost", () => {
  for (const fx of [6.93, 7.1, 7.33]) for (let cents = 1000; cents < 12000; cents++) {
    const q = shoeQuote(cents / 100, fx);
    assert.ok(q.supplyCny * 100 + 1e-7 >= cents * 1.1);
    assert.equal(q.saleUsd, Math.round(q.quoteUsd * 65 + 1e-8) / 100);
  }
});


const competitor = { productId: "12345", goodsSn: "sx001", canonicalUrl: "", title: "flat shoes",
  mainImageUrl: "", priceUsd: 1, reviewCount: 10, isNewArrival: false };
const input = { category: "women_shoes", supplierPriceCny: 20, shippingCostCny: 3, weightKg: 0.4, competitorPriceUsd: 1 };
const proof = { productId: "12", sales: "近30天成交120双", target: "白色 35", exact: true, dropship: true,
  singlePair: true, dispatch48h: true, packedWeight: true, unitPrice: true, freight: true, inStock: true, onePairPerItem: false };

test("selection, promotion and display agree even for anomalous reference prices", () => {
  const original = evaluateAutoSelectionWithForwarder(input, null);
  for (const competitorPriceUsd of [1, 999]) {
    const saved = evaluateWithForwarder({ ...input, competitorPriceUsd }, null);
    assert.equal(saved.parameters.shippingSubsidyCny, 0);
    assert.equal(saved.recommendation.recommended, true);
    const plan = buildCandidateCurrentPricingPlan(saved);
    assert.equal(plan.quoteUsd, original.calculations.suggestedListPriceUsd);
    assert.equal(plan.supplyPriceCny, original.calculations.targetRevenueCny);
    assert.ok(plan.profitRate >= 0.1);
  }
});

test("manual evidence is offer-specific and cannot override known low volume", () => {
  assert.equal(readVerification(proof, "13"), undefined);
  assert.equal(shoeChecks("近30天成交20双", proof).sales.status, "reject");
  assert.equal(shoeChecks(null, proof).missing.length, 0);
  for (const key of ["singlePair","dispatch48h","inStock","packedWeight","unitPrice","dropship","freight"]) {
    assert.equal(shoeChecks(null, { ...proof, [key]: false }).missing.length, 1);
  }
  assert.equal(pickMatchingSheinProductForSkc("sx002", competitor.title, [competitor]), null);
  assert.equal(pickMatchingSheinProductForSkc("SX001", competitor.title, [competitor]), competitor);
});

test("unverified, similar and exact sources have separate gates", () => {
  const supplier = { ...competitor, productId: "12", moq: 1, salesHint: "100+件", ...input,
    availableSizes: ["35"], coreSizeCoverage: { covered: 1, total: 1, missingSizes: [] } };
  const base = { evaluation: evaluateAutoSelectionWithForwarder(input, null), competitor, maxMoq: 1,
    stressedMargin10Pct: -1, enableSeasonGate: false, profitSandbox: null,
    vlm: { status: "completed", matchLevel: "close_variant" } as const };
  const pending = computeWeightedSelectionScore({ ...base, supplier });
  assert.deepEqual(pending.gateFailures, ["GATE_SHOE_REVIEW_REQUIRED","GATE_VISUAL_REVIEW_REQUIRED"]);
  const similar = computeWeightedSelectionScore({ ...base, supplier: { ...supplier, shoeVerification: proof } });
  assert.deepEqual(similar.gateFailures, ["GATE_VISUAL_REVIEW_REQUIRED"]);
  const exact = computeWeightedSelectionScore({ ...base, supplier: { ...supplier, shoeVerification: proof },
    vlm: { status: "completed", matchLevel: "exact" } });
  assert.deepEqual(exact.gateFailures, []);
});
