import type { Metadata } from "next";
import { MarketingWorkspace } from "@/components/marketing/marketing-workspace";

export const metadata: Metadata = {
  title: "营销活动与限时折扣",
};

export const dynamic = "force-dynamic";

export default function MarketingPage() {
  return <MarketingWorkspace />;
}
