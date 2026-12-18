import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/orders/returns" }));
const loadReturns = vi.hoisted(() => vi.fn());
vi.mock("@/lib/settlement-service-client", () => ({ loadReturns }));

import ReturnsPage from "../../../../src/app/orders/returns/page.js";

describe("returns page", () => {
  test("offers three exclusive categories backed by refund and shipment evidence", async () => {
    const base = { returnId: "store-1|AS-FALLBACK", storeId: "store-1", storeName: "女鞋-001", reason: "", updatedAt: "", items: [],
      refundAmount: 0, carrier: "", trackingNumber: "LABEL-ISSUED" };
    loadReturns.mockResolvedValue({ available: true, items: [
      { ...base, returnNumber: "LEGACY-PENDING", status: "待买家退货" },
      { ...base, returnNumber: "REFUNDED-PENDING", status: "同意退款", returnPackageStatus: "待寄回" },
      { ...base, returnNumber: "REFUNDED-SHIPPED", status: "同意退款", returnPackageStatus: "运输中" },
      { ...base, returnNumber: "CANCELED", status: "已取消", returnPackageStatus: "待寄回" },
      { ...base, returnNumber: "APPROVED-NO-TRACKING", status: "同意退款", trackingNumber: " " },
      { ...base, returnNumber: "ALREADY-SHIPPED", status: "待买家退货", returnPackageStatus: "已揽收" },
      { ...base, returnNumber: "EXPLICIT-REFUND", status: "同意退款", returnPackageStatus: "无需退货" },
      { ...base, returnNumber: "AS-FALLBACK", status: "同意退款" },
      { ...base, returnNumber: "SHIPPED-NO-TRACKING", status: "已妥投", trackingNumber: "" },
    ] });

    const pending = renderToStaticMarkup(await ReturnsPage({}));
    expect(pending).toContain("退货未寄出 · 3 单");
    expect(pending).toContain("LEGACY-PENDING");
    expect(pending).toContain("REFUNDED-PENDING");
    expect(pending).toContain("ALREADY-SHIPPED");
    for (const hidden of ["REFUNDED-SHIPPED", "CANCELED", "APPROVED-NO-TRACKING", "EXPLICIT-REFUND"]) {
      expect(pending).not.toContain(hidden);
    }

    const shipped = renderToStaticMarkup(await ReturnsPage({
      searchParams: Promise.resolve({ status: "shipped" }),
    }));
    expect(shipped).toContain("退货已寄出 · 2 单");
    expect(shipped).toContain("REFUNDED-SHIPPED");
    expect(shipped).not.toContain("REFUNDED-PENDING");
    expect(shipped).not.toContain("ALREADY-SHIPPED");
    expect(shipped).not.toContain("AS-FALLBACK");
    expect(shipped).not.toContain("SHIPPED-NO-TRACKING");
    expect(shipped).not.toContain("CANCELED");

    const refunded = renderToStaticMarkup(await ReturnsPage({
      searchParams: Promise.resolve({ status: "refund-only" }),
    }));
    expect(refunded).toContain("仅退款 · 1 单");
    expect(refunded).toContain("APPROVED-NO-TRACKING");
    expect(refunded).not.toContain("EXPLICIT-REFUND");
    expect(refunded).not.toContain("REFUNDED-SHIPPED");
  });

  test("shows synchronized return facts without changing profit", async () => {
    loadReturns.mockResolvedValue({
      available: true,
      items: [{
        returnId: "store-1|AS-1", storeId: "store-1", storeName: "女鞋-001",
        returnNumber: "R-1", orderNumber: "SO-1", status: "运输中", reason: "尺码不合适",
        createdAt: "2026-11-20T01:00:00.000Z", updatedAt: "2026-11-21T01:00:00.000Z",
        completedAt: "", currency: "USD", refundAmount: 20, carrier: "USPS",
        trackingNumber: "RET-1", syncedAt: "2026-11-22T01:00:00.000Z",
        items: [{ itemId: "RI-1", productCode: "1001", productName: "Boots", sku: "SKU-1", spec: "Black-CN38", quantity: 1 }],
      }],
    });

    const html = renderToStaticMarkup(await ReturnsPage({ searchParams: Promise.resolve({ status: "shipped" }) }));
    expect(html).toContain("售后退货");
    expect(html).toContain("R-1");
    expect(html).toContain("SO-1");
    expect(html).toContain("尺码不合适");
    expect(html).toContain("USD 20.00");
    expect(html).toContain("RET-1");
  });
});
