import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { AlertBanner } from "../../src/components/ui/alert-banner.js";
import { StatusBadge } from "../../src/components/ui/badge.js";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../../src/components/ui/card.js";
import { DataTableContainer, dataTableCellClass, dataTableHeadClass, dataTableRowClass } from "../../src/components/ui/data-table.js";
import { EmptyState } from "../../src/components/ui/empty-state.js";
import { FormField, inputControlClass } from "../../src/components/ui/form-field.js";
import { PageShell } from "../../src/components/ui/page-shell.js";
import { SegmentedControl } from "../../src/components/ui/segmented-control.js";
import { SlideOverDrawer } from "../../src/components/ui/slide-over-drawer.js";

describe("standardized UI primitives", () => {
  test("renders PageShell with compact header, actions, and alert banner slot", () => {
    const html = renderToStaticMarkup(
      <PageShell
        width="narrow"
        eyebrow="系统"
        title="应用设置"
        description="管理浏览器提供方与平台类目同步。"
        actions={<button type="button">保存</button>}
        banner={<AlertBanner tone="warning" title="需要注意">请重新连接店铺。</AlertBanner>}
      >
        <Card>
          <CardHeader>
            <div>
              <CardTitle>基础配置</CardTitle>
              <CardDescription>配置说明</CardDescription>
            </div>
            <StatusBadge tone="success">已连接</StatusBadge>
          </CardHeader>
          <CardContent>
            <FormField label="店铺名称" htmlFor="store-name" hint="用于界面识别">
              <input id="store-name" className={inputControlClass} />
            </FormField>
          </CardContent>
        </Card>
      </PageShell>,
    );

    expect(html).toContain("max-w-5xl");
    expect(html).toContain("应用设置");
    expect(html).toContain('role="alert"');
    expect(html).toContain("需要注意");
    expect(html).toContain("已连接");
    expect(html).toContain("用于界面识别");
  });

  test("renders EmptyState, DataTableContainer, and SlideOverDrawer", () => {
    const html = renderToStaticMarkup(
      <>
        <EmptyState title="暂无记录" description="等待首次同步完成后显示。" />
        <DataTableContainer>
          <table>
            <thead className={dataTableHeadClass}>
              <tr><th className="px-3 py-2">货号</th></tr>
            </thead>
            <tbody>
              <tr className={dataTableRowClass}><td className={dataTableCellClass}>SKU-1</td></tr>
            </tbody>
          </table>
        </DataTableContainer>
        <SegmentedControl
          ariaLabel="状态筛选"
          value="all"
          onChange={() => undefined}
          options={[["all", "全部"], ["active", "进行中"]]}
        />
        <SlideOverDrawer
          dialogRef={{ current: null }}
          ariaLabel="编辑抽屉"
          title="调整商品"
          subtitle="SKU-1"
          onClose={() => undefined}
          footer={<button type="button">保存</button>}
        >
          <p>正文内容</p>
        </SlideOverDrawer>
      </>,
    );

    expect(html).toContain("暂无记录");
    expect(html).toContain("SKU-1");
    expect(html).toContain('aria-label="状态筛选"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('aria-label="编辑抽屉"');
    expect(html).toContain("关闭面板");
  });
});
