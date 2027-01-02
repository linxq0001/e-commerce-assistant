"use client";

import { usePathname } from "next/navigation";

export interface ReportsHeaderMeta {
  eyebrow: string;
  title: string;
  description: string;
}

export function resolveReportsHeaderMeta(pathname: string): ReportsHeaderMeta {
  if (pathname === "/reports/analytics" || pathname.startsWith("/reports/analytics/")) {
    return {
      eyebrow: "运营报表",
      title: "运营分析",
      description:
        "按美西时间自然月分析店铺日销趋势、商品诊断标签、尺码退货归因、毛利健康度与跨店扩品建议，每日北京时间 07:00 自动更新。",
    };
  }
  if (pathname === "/reports/product-daily" || pathname.startsWith("/reports/product-daily/")) {
    return {
      eyebrow: "运营报表",
      title: "商品每日监控",
      description:
        "每日北京时间 07:10 自动同步全量在架商品 14 天动销、T+7 抢救与 T+14 汰换诊断、断码预警，支持紫鸟多店流量一键采集与 CSV 导出。",
    };
  }
  if (pathname === "/reports/operations-tools" || pathname.startsWith("/reports/operations-tools/")) {
    return {
      eyebrow: "运营报表",
      title: "运营工具",
      description:
        "支持跨多店铺筛选与批量操作商品：一键下架/上架、批量修改库存、批量修改标题与批量调整 USD 供货价，所有变更均支持预览确认、实时进度追踪与失败重试。",
    };
  }
  return {
    eyebrow: "运营报表",
    title: "订单汇总",
    description:
      "按美西时间自然月展示全店铺订单明细、跨月签收时间及近 3 个月隔月售后单关联，支持多条件筛选与 CSV 导出，每日北京时间 07:00 自动更新。",
  };
}

export function ReportsHeader() {
  const pathname = usePathname() ?? "/reports/order-summary";
  const meta = resolveReportsHeaderMeta(pathname);

  return (
    <header className="flex flex-col gap-3 border-b border-[var(--border-default)] pb-3.5">
      <div>
        <p className="text-xs font-medium tracking-wide text-[var(--text-muted)]">{meta.eyebrow}</p>
        <div className="mt-0.5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-[22px]">
            {meta.title}
          </h1>
          <p className="max-w-3xl text-sm leading-5 text-[var(--text-secondary)]">
            {meta.description}
          </p>
        </div>
      </div>
    </header>
  );
}
