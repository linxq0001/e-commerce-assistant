import type { Metadata } from "next";
import { ProductDailyWorkspace } from "@/components/reports/product-daily-workspace";

export const metadata: Metadata = {
  title: "商品每日监控 · 运营报表",
};

export const dynamic = "force-dynamic";

export default function ProductDailyPage() {
  return <ProductDailyWorkspace />;
}
