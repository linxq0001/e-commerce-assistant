import type { Metadata } from "next";
import { OperationsToolsWorkspace } from "@/components/reports/operations-tools-workspace";

export const metadata: Metadata = {
  title: "运营工具 · 运营报表",
};

export default function OperationsToolsPage() {
  return <OperationsToolsWorkspace />;
}
