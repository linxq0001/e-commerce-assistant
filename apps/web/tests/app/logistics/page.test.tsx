import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const loadLogisticsDashboard = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logistics-service-client", () => ({ loadLogisticsDashboard }));

import { QueryProvider } from "../../../src/components/providers/query-provider.js";
import LogisticsPage from "../../../src/app/logistics/page.js";

describe("logistics page", () => {
  test("opens matching orders in historical exports and keeps the full task actions", async () => {
    loadLogisticsDashboard.mockResolvedValue({
      available: true, connections: [], runs: [], inboundExports: [], inboundSearchResults: [{
        exportId: "historical", runId: "historical", fileName: "historic.xlsx", rowCount: 2,
        importStatus: "generated", importedAt: null, importDetail: null, createdAt: "2026-11-01T00:00:00Z",
        rows: [
          { orderNo: "GSUMATCH", purchaseOrderNo: "3317000099999", carrier: "圆通速递", tracking: "MATCH-01", quantity: 1 },
          { orderNo: "GSUOTHER", carrier: "韵达快递", tracking: "OTHER-01", quantity: 1 },
        ],
      }],
    });
    const html = renderToStaticMarkup(<QueryProvider>{await LogisticsPage({ searchParams: Promise.resolve({ q: " match-01 " }) })}</QueryProvider>);
    expect(loadLogisticsDashboard).toHaveBeenLastCalledWith("match-01");
    expect(html).toContain('role="search"');
    expect(html).toContain("GSUMATCH");
    expect(html).not.toContain("GSUOTHER");
    expect(html).toContain("匹配订单（1 行）");
    expect(html).toContain("共 2 单");
    expect(html).toContain("/api/logistics/inbound-exports/historical/download");
    expect(html).toContain("删除入库单");
  });

  test.each(["pending", "legacy", "verified"])("renders sync progress with %s fulfillment", async (fulfillment) => {
    loadLogisticsDashboard.mockResolvedValue({
      available: true,
      connections: [
        { system: "miaoshou", status: "connected", lastVerifiedAt: "2026-12-05T08:00:00.000Z" },
        { system: "shopmell", status: "needs_login", lastVerifiedAt: null },
      ],
      runs: [{
        runId: "run-active",
        trigger: "manual",
        status: "running",
        sourceCount: 0,
        linkedCount: 0,
        updatedCount: 0,
        unchangedCount: 0,
        pendingCount: 0,
        errorCount: 0,
        errorDetail: null,
        createdAt: "2026-12-07T08:00:00.000Z",
        startedAt: "2026-12-07T08:00:00.000Z",
        completedAt: null,
        updatedAt: "2026-12-07T08:00:05.000Z",
        items: [],
        nodes: [
          {
            nodeKey: "collect_miaoshou",
            nodeOrder: 1,
            title: "采集妙手物流",
            status: "running",
            processedCount: 12,
            totalCount: 30,
            summary: "正在读取妙手第 1 页（12/30 条）…",
            data: null,
            errorDetail: null,
            startedAt: "2026-12-07T08:00:00.000Z",
            completedAt: null,
            updatedAt: "2026-12-07T08:00:05.000Z",
          },
          {
            nodeKey: "sync_shopmell_orders",
            nodeOrder: 2,
            title: "同步 ShopMell 店铺订单",
            status: "pending",
            processedCount: 0,
            totalCount: 0,
            summary: null,
            data: null,
            errorDetail: null,
            startedAt: null,
            completedAt: null,
            updatedAt: "2026-12-07T08:00:05.000Z",
          },
          {
            nodeKey: "bind_shopmell_products",
            nodeOrder: 3,
            title: "绑定 ShopMell 商品",
            status: "pending",
            processedCount: 0,
            totalCount: 0,
            summary: null,
            data: null,
            errorDetail: null,
            startedAt: null,
            completedAt: null,
            updatedAt: "2026-12-07T08:00:05.000Z",
          },
          {
            nodeKey: "online_fulfill_shopmell",
            nodeOrder: 4,
            title: "线上履行订单",
            status: fulfillment === "pending" ? "pending" : "completed",
            processedCount: fulfillment === "pending" ? 0 : 22,
            totalCount: fulfillment === "pending" ? 0 : 22,
            summary: fulfillment === "legacy"
              ? "已执行线上履行 20 单，已跳过非待提交订单 2 单。"
              : fulfillment === "verified" ? "已确认提交线上履行 22 单。" : null,
            data: fulfillment === "verified" ? { verifiedByShopmell: true } : null,
            errorDetail: null,
            startedAt: null,
            completedAt: null,
            updatedAt: "2026-12-07T08:00:05.000Z",
          },
          {
            nodeKey: "import_shopmell_inbound",
            nodeOrder: 5,
            title: "导入 ShopMell 建立入库单",
            status: "pending",
            processedCount: 0,
            totalCount: 0,
            summary: null,
            data: null,
            errorDetail: null,
            startedAt: null,
            completedAt: null,
            updatedAt: "2026-12-07T08:00:05.000Z",
          },
        ],
      }, {
        runId: "run-earlier",
        trigger: "manual",
        status: "completed",
        sourceCount: 1,
        linkedCount: 0,
        updatedCount: 1,
        unchangedCount: 0,
        pendingCount: 0,
        errorCount: 0,
        errorDetail: null,
        createdAt: "2026-12-06T08:00:00.000Z",
        startedAt: "2026-12-06T08:00:00.000Z",
        completedAt: "2026-12-06T08:01:00.000Z",
        updatedAt: "2026-12-06T08:01:00.000Z",
        items: [],
      }],
      inboundExports: [],
    });

    const html = renderToStaticMarkup(<QueryProvider>{await LogisticsPage({})}</QueryProvider>);

    expect(html).toContain("<main ");
    expect(html).toContain("采购物流入库");
    expect(html).toContain("ShopMell 登录已失效");
    expect(html).toContain("无头模式");
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain("后台静默");
    expect(html).toContain("正在读取妙手第 1 页（12/30 条）…");
    expect(html).toContain("同步入库流程节点");
    expect(html).toContain("1. 采集妙手物流");
    expect(html).toContain("2. 同步 ShopMell 店铺订单");
    expect(html).toContain("3. 绑定 ShopMell 商品");
    expect(html).toContain("4. 线上履行订单");
    expect(html).not.toContain("已执行线上履行 20 单");
    expect(html.includes("22/22")).toBe(fulfillment === "verified");
    expect(html.includes("这批订单的线上履行结果缺少 ShopMell 确认。")).toBe(fulfillment === "legacy");
    expect(html.includes("已确认提交线上履行 22 单。")).toBe(fulfillment === "verified");
    expect(html).toContain("5. 导入 ShopMell 建立入库单");
    expect(html).toContain("同步中");
    expect(html).toContain("立即刷新物流");
    expect(html).toContain("每 1 小时自动刷新");
    expect(html).not.toContain("最近同步");
    expect(html).not.toContain("历史记录");
  });

  test("renders inbound export task records with OpenAPI mode, refresh summary, ShopMell sync status, and actions", async () => {
    loadLogisticsDashboard.mockResolvedValue({
      available: true,
      miaoshouSourceMode: "openapi",
      nextRefreshAt: "2026-12-07T10:00:00.000Z",
      connections: [
        { system: "miaoshou", status: "not_connected", lastVerifiedAt: null },
        { system: "shopmell", status: "connected", lastVerifiedAt: "2026-12-07T07:21:00.000Z" },
      ],
      refreshRuns: [
        {
          refreshId: "ref-1",
          trigger: "scheduled",
          status: "completed",
          checkedExportCount: 2,
          checkedOrderCount: 2,
          updatedOrderCount: 1,
          shopmellUpdatedCount: 1,
          errorCount: 0,
          errorDetail: null,
          createdAt: "2026-12-07T09:00:00.000Z",
          startedAt: "2026-12-07T09:00:01.000Z",
          completedAt: "2026-12-07T09:00:05.000Z",
          updatedAt: "2026-12-07T09:00:05.000Z",
        },
      ],
      bindRuns: [
        {
          bindId: "bind-1",
          trigger: "export",
          exportId: "exp-1",
          status: "completed",
          totalItemCount: 1,
          boundCount: 1,
          alreadyBoundCount: 0,
          failedCount: 0,
          skippedCount: 0,
          errorDetail: null,
          createdAt: "2026-12-07T09:02:00.000Z",
          startedAt: "2026-12-07T09:02:01.000Z",
          completedAt: "2026-12-07T09:02:05.000Z",
          updatedAt: "2026-12-07T09:02:05.000Z",
          items: [
            {
              itemKey: "1:GSU1AD41W001KC3:829765886774 - Black-CN36",
              bindId: "bind-1",
              orderNo: "GSU1AD41W001KC3",
              orderSku: "829765886774 - Black-CN36",
              spu: "829765886774",
              matchedSku0: "829765886774_heise_36",
              matchedSpsku: "S407Y5QE27",
              status: "bound",
              detail: "精确匹配 829765886774_heise_36",
              updatedAt: "2026-12-07T09:02:05.000Z",
            },
          ],
        },
      ],
      inboundExports: [
        {
          exportId: "exp-1",
          runId: "run-1",
          fileName: "shopmell-inbound-run1.xlsx",
          rowCount: 1,
          rows: [
            {
              orderNo: "GSU1AV51500MXXX",
              purchaseOrderNo: "3316617194199056286",
              carrier: "xxx",
              tracking: "3316617194199056286",
              quantity: 1,
            },
          ],
          importStatus: "generated",
          importDetail: null,
          createdAt: "2026-12-07T08:00:00.000Z",
          importedAt: null,
          logisticsRefreshedAt: "2026-12-07T09:00:05.000Z",
        },
        {
          exportId: "exp-2",
          runId: "run-2",
          fileName: "shopmell-inbound-run2.xlsx",
          rowCount: 1,
          rows: [
            {
              orderNo: "GSU1AD41W001KC3",
              purchaseOrderNo: "3317046241219065468",
              carrier: "圆通速递",
              tracking: "YT7657350523152",
              quantity: 2,
              shopmellPlanNo: "SPF2612070001",
              shopmellSyncStatus: "synced",
              shopmellSyncDetail: "已回写 ShopMell（SPF2612070001）",
            },
          ],
          importStatus: "imported",
          importDetail: "导入成功 1 条。",
          createdAt: "2026-12-07T09:00:00.000Z",
          importedAt: "2026-12-07T09:01:00.000Z",
          logisticsRefreshedAt: "2026-12-07T09:00:05.000Z",
        },
      ],
      runs: [],
      shopmellHeadless: false,
    });

    const html = renderToStaticMarkup(<QueryProvider>{await LogisticsPage({})}</QueryProvider>);

    expect(html).toContain("无头模式");
    expect(html).toContain('aria-checked="false"');
    expect(html).toContain("显示窗口");

    expect(html).toContain("ShopMell 建入库单任务记录");
    expect(html).toContain("立即同步");
    expect(html).toContain("立即刷新物流");
    expect(html).toContain("已启用 OpenAPI（免登录）");
    expect(html).toContain("已回写 SPF2612070001");
    expect(html).toContain("shopmell-inbound-run1.xlsx");
    expect(html).toContain("shopmell-inbound-run2.xlsx");
    expect(html).toContain("/api/logistics/inbound-exports/exp-1/download");
    expect(html).toContain("/api/logistics/inbound-exports/exp-2/download");
    expect(html).toContain("下载 Excel");
    expect(html).toContain("自动绑定 ShopMell 商品");
    expect(html.match(/一键绑定商品信息/g)).toHaveLength(1);
    expect(html).toContain("本入库单商品绑定");
    expect(html).toContain("829765886774_heise_36");
    expect(html).toContain("一键导入 ShopMell 建立入库单");
    expect(html).not.toContain("重新导入 ShopMell 建立入库单");
    expect(html).toContain("3316617194199056286");
    expect(html).toContain("YT7657350523152");
  });

  test("renders retry button only for failed sync nodes", async () => {
    loadLogisticsDashboard.mockResolvedValue({
      available: true,
      connections: [
        { system: "miaoshou", status: "connected", lastVerifiedAt: "2026-12-09T01:00:00.000Z" },
        { system: "shopmell", status: "connected", lastVerifiedAt: "2026-12-09T01:00:00.000Z" },
      ],
      runs: [{
        runId: "run-failed",
        trigger: "manual",
        status: "failed",
        sourceCount: 1,
        linkedCount: 0,
        updatedCount: 1,
        unchangedCount: 0,
        pendingCount: 0,
        errorCount: 0,
        errorDetail: "ShopMell 同步店铺订单未选中任何店铺。",
        createdAt: "2026-12-09T01:00:00.000Z",
        startedAt: "2026-12-09T01:00:00.000Z",
        completedAt: "2026-12-09T01:01:00.000Z",
        updatedAt: "2026-12-09T01:01:00.000Z",
        items: [],
        nodes: [
          {
            nodeKey: "collect_miaoshou",
            nodeOrder: 1,
            title: "采集妙手物流",
            status: "completed",
            processedCount: 1,
            totalCount: 1,
            summary: "读取 1 单",
            data: null,
            errorDetail: null,
            startedAt: "2026-12-09T01:00:00.000Z",
            completedAt: "2026-12-09T01:00:10.000Z",
            updatedAt: "2026-12-09T01:00:10.000Z",
          },
          {
            nodeKey: "sync_shopmell_orders",
            nodeOrder: 2,
            title: "同步 ShopMell 店铺订单",
            status: "failed",
            processedCount: 0,
            totalCount: 1,
            summary: "失败",
            data: null,
            errorDetail: "ShopMell 同步店铺订单未选中任何店铺。",
            startedAt: "2026-12-09T01:00:10.000Z",
            completedAt: "2026-12-09T01:01:00.000Z",
            updatedAt: "2026-12-09T01:01:00.000Z",
          },
          {
            nodeKey: "bind_shopmell_products",
            nodeOrder: 3,
            title: "绑定 ShopMell 商品",
            status: "skipped",
            processedCount: 0,
            totalCount: 0,
            summary: "前置节点执行失败，已跳过。",
            data: null,
            errorDetail: null,
            startedAt: null,
            completedAt: "2026-12-09T01:01:00.000Z",
            updatedAt: "2026-12-09T01:01:00.000Z",
          },
        ],
      }],
      inboundExports: [],
    });

    const html = renderToStaticMarkup(<QueryProvider>{await LogisticsPage({})}</QueryProvider>);
    expect(html.match(/>重试<\/button>/g)).toHaveLength(1);
    expect(html).toContain("ShopMell 同步店铺订单未选中任何店铺。");
  });

  test("surfaces interrupted export retry action even after a newer no-new-orders sync run", async () => {
    const failedExport = {
      exportId: "exp-interrupted",
      runId: "run-interrupted",
      fileName: "shopmell-inbound-05658203.xlsx",
      rowCount: 6,
      rows: [{
        orderNo: "GSU1INTER01",
        purchaseOrderNo: "3317224008266001095",
        carrier: "xxx",
        tracking: "3317224008266001095",
        quantity: 1,
      }],
      importStatus: "generated" as const,
      importDetail: null,
      createdAt: "2026-12-09T01:07:48.000Z",
      importedAt: null,
    };
    loadLogisticsDashboard.mockResolvedValue({
      available: true,
      connections: [
        { system: "miaoshou", status: "connected", lastVerifiedAt: "2026-12-09T01:33:00.000Z" },
        { system: "shopmell", status: "connected", lastVerifiedAt: "2026-12-09T01:33:00.000Z" },
      ],
      runs: [
        {
          runId: "run-noop-latest",
          trigger: "manual",
          status: "completed",
          sourceCount: 14,
          linkedCount: 0,
          updatedCount: 0,
          unchangedCount: 14,
          pendingCount: 0,
          errorCount: 0,
          errorDetail: null,
          createdAt: "2026-12-09T01:33:05.000Z",
          startedAt: "2026-12-09T01:33:05.000Z",
          completedAt: "2026-12-09T01:33:14.000Z",
          updatedAt: "2026-12-09T01:33:14.000Z",
          items: [],
          inboundExport: null,
          nodes: [
            {
              nodeKey: "collect_miaoshou",
              nodeOrder: 1,
              title: "采集妙手物流",
              status: "completed",
              processedCount: 14,
              totalCount: 14,
              summary: "读取 14 单：暂无新增待建单订单",
              data: null,
              errorDetail: null,
              startedAt: "2026-12-09T01:33:05.000Z",
              completedAt: "2026-12-09T01:33:14.000Z",
              updatedAt: "2026-12-09T01:33:14.000Z",
            },
            {
              nodeKey: "sync_shopmell_orders",
              nodeOrder: 2,
              title: "同步 ShopMell 店铺订单",
              status: "skipped",
              processedCount: 0,
              totalCount: 0,
              summary: "本次无新增待建入库单订单，已跳过。",
              data: null,
              errorDetail: null,
              startedAt: null,
              completedAt: "2026-12-09T01:33:14.000Z",
              updatedAt: "2026-12-09T01:33:14.000Z",
            },
          ],
        },
        {
          runId: "run-interrupted",
          trigger: "manual",
          status: "failed",
          sourceCount: 14,
          linkedCount: 0,
          updatedCount: 6,
          unchangedCount: 8,
          pendingCount: 0,
          errorCount: 0,
          errorDetail: "ShopMell 同步店铺订单未选中任何店铺。",
          createdAt: "2026-12-09T01:07:45.000Z",
          startedAt: "2026-12-09T01:07:45.000Z",
          completedAt: "2026-12-09T01:08:00.000Z",
          updatedAt: "2026-12-09T01:08:00.000Z",
          items: [],
          inboundExport: failedExport,
          nodes: [
            {
              nodeKey: "collect_miaoshou",
              nodeOrder: 1,
              title: "采集妙手物流",
              status: "completed",
              processedCount: 14,
              totalCount: 14,
              summary: "读取 14 单：新生成入库单 6 单",
              data: null,
              errorDetail: null,
              startedAt: "2026-12-09T01:07:45.000Z",
              completedAt: "2026-12-09T01:07:48.000Z",
              updatedAt: "2026-12-09T01:07:48.000Z",
            },
            {
              nodeKey: "sync_shopmell_orders",
              nodeOrder: 2,
              title: "同步 ShopMell 店铺订单",
              status: "failed",
              processedCount: 0,
              totalCount: 1,
              summary: "失败",
              data: null,
              errorDetail: "ShopMell 同步店铺订单未选中任何店铺。",
              startedAt: "2026-12-09T01:07:48.000Z",
              completedAt: "2026-12-09T01:08:00.000Z",
              updatedAt: "2026-12-09T01:08:00.000Z",
            },
          ],
        },
      ],
      inboundExports: [failedExport],
    });

    const html = renderToStaticMarkup(<QueryProvider>{await LogisticsPage({})}</QueryProvider>);
    expect(html.match(/>重试<\/button>/g)).toHaveLength(1);
    expect(html).toContain("从失败节点继续完成");
    expect(html).toContain("shopmell-inbound-05658203.xlsx");
  });

  test("renders manual inbound export button and badge for manually created records", async () => {
    loadLogisticsDashboard.mockResolvedValue({
      available: true,
      connections: [
        { system: "miaoshou", status: "connected", lastVerifiedAt: "2026-12-09T07:00:00.000Z" },
        { system: "shopmell", status: "connected", lastVerifiedAt: "2026-12-09T07:00:00.000Z" },
      ],
      runs: [],
      inboundExports: [
        {
          exportId: "exp-manual-1",
          runId: "manual-12345678-aaaa-bbbb-cccc-1234567890ab",
          fileName: "shopmell-inbound-manual-12345678.xlsx",
          rowCount: 1,
          rows: [
            {
              orderNo: "GSU1MANUAL99",
              purchaseOrderNo: "3316617194199056286",
              carrier: "中通快递",
              tracking: "788800001234",
              quantity: 2,
            },
          ],
          importStatus: "generated",
          importDetail: null,
          createdAt: "2026-12-09T07:10:00.000Z",
          importedAt: null,
        },
      ],
    });

    const html = renderToStaticMarkup(<QueryProvider>{await LogisticsPage({})}</QueryProvider>);
    expect(html).toContain("手工添加入库单");
    expect(html).toContain("手工创建");
    expect(html).toContain("shopmell-inbound-manual-12345678.xlsx");
    expect(html).toContain("GSU1MANUAL99");
  });
});

import { parseBatchInboundText } from "../../../src/components/manual-inbound-export-form.js";

describe("parseBatchInboundText", () => {
  test("parses tab and comma delimited lines and skips header rows", () => {
    const rows = parseBatchInboundText([
      "订单号\t承运商\t运单号\t数量\t采购单号",
      "GSU10001\t圆通速递\tYT123456\t2\t3316617194199056286",
      "GSU10002,3316617194199056287",
      "GSU10003，中通快递，788899990000",
    ].join("\n"));

    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      orderNo: "GSU10001",
      carrier: "圆通速递",
      tracking: "YT123456",
      quantity: "2",
      purchaseOrderNo: "3316617194199056286",
    });
    expect(rows[1]).toMatchObject({
      orderNo: "GSU10002",
      purchaseOrderNo: "3316617194199056287",
      carrier: "",
      tracking: "",
      quantity: "1",
    });
    expect(rows[2]).toMatchObject({
      orderNo: "GSU10003",
      carrier: "中通快递",
      tracking: "788899990000",
      quantity: "1",
    });
  });

  test("renders ManualInboundExportForm with direct ShopMell Excel import enabled by default", async () => {
    const { ManualInboundExportForm } = await import("../../../src/components/manual-inbound-export-form.js");
    const html = renderToStaticMarkup(
      <ManualInboundExportForm onCreated={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(html).toContain("仅用于新增未录入的订单并生成标准 4 列建单 Excel");
    expect(html).toContain("生成 Excel 后直接导入 ShopMell 建立入库单（不走同步与商品绑定流程）");
    expect(html).toContain("生成 Excel 并直接导入 ShopMell");
    expect(html).toContain("checked");
  });

  test("renders update-only logistics actions without import controls", async () => {
    const { ManualInboundExportForm } = await import("../../../src/components/manual-inbound-export-form.js");
    const html = renderToStaticMarkup(<ManualInboundExportForm mode="update" onCreated={vi.fn()} onCancel={vi.fn()} />);
    expect(html).toContain("更新已有订单物流");
    expect(html).toContain(">更新物流</button>");
    expect(html).not.toContain("生成 Excel 并直接导入 ShopMell");
  });

  test("labels imported rows with official waybill vs placeholder awaiting writeback", async () => {
    loadLogisticsDashboard.mockResolvedValue({
      available: true,
      connections: [
        { system: "miaoshou", status: "connected", lastVerifiedAt: "2026-12-09T08:00:00.000Z" },
        { system: "shopmell", status: "connected", lastVerifiedAt: "2026-12-09T08:00:00.000Z" },
      ],
      runs: [],
      inboundExports: [
        {
          exportId: "exp-waybill-labels",
          runId: "run-waybill-labels",
          fileName: "shopmell-inbound-16241075.xlsx",
          rowCount: 2,
          rows: [
            {
              orderNo: "GSU1OFFICIAL01",
              purchaseOrderNo: "3316616006270257052",
              carrier: "韵达快递",
              tracking: "435477538389305",
              quantity: 1,
            },
            {
              orderNo: "GSU1PLACEHOLDER01",
              purchaseOrderNo: "3317046997276010277",
              carrier: "xxx",
              tracking: "3317046997276010277",
              quantity: 1,
            },
          ],
          importStatus: "imported",
          importDetail: "2个入库单创建成功",
          createdAt: "2026-12-08T08:07:23.000Z",
          importedAt: "2026-12-08T13:53:33.000Z",
        },
        {
          exportId: "exp-all-filled",
          runId: "run-all-filled",
          fileName: "shopmell-inbound-allfilled.xlsx",
          rowCount: 2,
          rows: [
            {
              orderNo: "GSU1ALL01",
              purchaseOrderNo: "3316616006270257052",
              carrier: "韵达快递",
              tracking: "435477538389305",
              quantity: 1,
            },
            {
              orderNo: "GSU1ALL02",
              purchaseOrderNo: "3317046097277001095",
              carrier: "韵达快递",
              tracking: "435477974845604",
              quantity: 1,
              shopmellPlanNo: "SPF261208750104",
              shopmellSyncStatus: "synced",
              shopmellSyncDetail: "已回写 ShopMell（SPF261208750104）",
            },
          ],
          importStatus: "imported",
          importDetail: "2个入库单创建成功",
          createdAt: "2026-12-08T09:07:23.000Z",
          importedAt: "2026-12-08T14:53:33.000Z",
        },
      ],
    });

    const html = renderToStaticMarkup(<QueryProvider>{await LogisticsPage({})}</QueryProvider>);
    expect(html).toContain("已全部回填 ShopMell");
    expect(html).toContain("待回填 ShopMell（1/2）");
    expect(html).toContain("已有正式单号");
    expect(html).toContain("导入时已是正式运单号");
    expect(html).toContain("待回写正式单号");
    expect(html).toContain("当前为占位单号，待采购发货后自动回写");
  });

  test("paginates ShopMell inbound export records with 10 items per page by default", async () => {
    const exportsList = Array.from({ length: 12 }, (_, index) => {
      const num = String(index + 1).padStart(2, "0");
      return {
        exportId: `exp-${num}`,
        runId: `run-${num}`,
        fileName: `shopmell-inbound-${num}.xlsx`,
        rowCount: 1,
        rows: [],
        importStatus: "imported" as const,
        importedAt: "2026-12-28T10:00:00.000Z",
        importDetail: "1个入库单创建成功",
        createdAt: "2026-12-28T09:00:00.000Z",
      };
    });
    loadLogisticsDashboard.mockResolvedValue({
      available: true,
      connections: [],
      runs: [],
      inboundExports: exportsList,
    });

    const html = renderToStaticMarkup(<QueryProvider>{await LogisticsPage({})}</QueryProvider>);
    expect(html).toContain("入库单任务记录分页");
    expect(html).toContain("第 1 / 2 页，共 12 条");
    expect(html).toContain("shopmell-inbound-01.xlsx");
    expect(html).toContain("shopmell-inbound-10.xlsx");
    expect(html).not.toContain("shopmell-inbound-11.xlsx");
  });
});
