import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { buildPageTokens, PaginationNav } from "../../src/components/ui/pagination-nav.js";

describe("pagination nav", () => {
  test("links to the adjacent pages and keeps filters in the page-size form", () => {
    const html = renderToStaticMarkup(
      <PaginationNav
        ariaLabel="商品池分页"
        page={2}
        pageCount={4}
        pageSize={50}
        totalCount={180}
        hrefForPage={(page) => `/shared-products?page=${page}&limit=50`}
        formAction="/shared-products"
        sizeSelectId="shared-pool-page-size"
        hiddenFields={[{ name: "platform", value: "1688" }]}
      />,
    );

    expect(html).toContain('nav aria-label="商品池分页"');
    expect(html).toContain('href="/shared-products?page=1&amp;limit=50"');
    expect(html).toContain('href="/shared-products?page=3&amp;limit=50"');
    expect(html).toContain("第 2 / 4 页，共 180 条");
    expect(html).toContain('action="/shared-products"');
    expect(html).toContain('<input type="hidden" name="page" value="1"/>');
    expect(html).toContain('<input type="hidden" name="platform" value="1688"/>');
    expect(html).toContain('id="shared-pool-page-size"');
    expect(html).toContain('aria-label="每页显示"');
    expect(html).toContain('<option value="50" selected="">50 条 / 页</option>');
    expect(html).toContain('aria-current="page"');
  });

  test("disables the directions without a page", () => {
    const first = renderToStaticMarkup(
      <PaginationNav
        ariaLabel="选品记录分页"
        page={1}
        pageCount={3}
        pageSize={10}
        hrefForPage={(page) => `/selections?page=${page}`}
        formAction="/selections"
        sizeSelectId="selection-page-size"
      />,
    );
    expect(first).toContain('<span aria-disabled="true"');
    expect(first).toContain("<span>上一页</span>");
    expect(first).toContain("<span>下一页</span>");
    expect(first).toMatch(/<span aria-disabled="true"[\s\S]*?<span>上一页<\/span>/);
    expect(first).toMatch(/<a[^>]*href="\/selections\?page=2"[\s\S]*?<span>下一页<\/span>/);

    const last = renderToStaticMarkup(
      <PaginationNav
        ariaLabel="选品记录分页"
        page={3}
        pageCount={3}
        pageSize={10}
        hrefForPage={(page) => `/selections?page=${page}`}
        formAction="/selections"
        sizeSelectId="selection-page-size"
      />,
    );
    expect(last).toMatch(/<a[^>]*href="\/selections\?page=2"[\s\S]*?<span>上一页<\/span>/);
    expect(last).toMatch(/<span aria-disabled="true"[\s\S]*?<span>下一页<\/span>/);
  });

  test("renders compact page numbers with ellipsis for long lists", () => {
    expect(buildPageTokens(1, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(buildPageTokens(2, 12)).toEqual([1, 2, 3, 4, "ellipsis", 12]);
    expect(buildPageTokens(5, 12)).toEqual([1, "ellipsis", 4, 5, 6, "ellipsis", 12]);
    expect(buildPageTokens(11, 12)).toEqual([1, "ellipsis", 9, 10, 11, 12]);

    const html = renderToStaticMarkup(
      <PaginationNav
        ariaLabel="长列表分页"
        page={5}
        pageCount={12}
        hrefForPage={(page) => `/items?page=${page}`}
      />,
    );

    expect(html).toContain(">1</a>");
    expect(html).toContain(">…</span>");
    expect(html).toContain(">4</a>");
    expect(html).toMatch(/<span aria-current="page"[^>]*>5<\/span>/);
    expect(html).toContain(">6</a>");
    expect(html).toContain(">12</a>");
  });

  test("supports client-state pagination with selection summary", () => {
    const html = renderToStaticMarkup(
      <PaginationNav
        ariaLabel="发布草稿分页"
        page={1}
        pageCount={2}
        pageSize={20}
        pageSizes={[20, 50, 100]}
        totalCount={21}
        selectedCount={2}
        itemUnit="件"
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />,
    );

    expect(html).toContain("已选 2 件");
    expect(html).toContain("第 1 / 2 页，共 21 件");
    expect(html).toContain('<option value="20" selected="">20 条 / 页</option>');
    expect(html).toMatch(/<button type="button" disabled=""[\s\S]*?<span>上一页<\/span>/);
    expect(html).toMatch(/<button type="button"[\s\S]*?<span>下一页<\/span>/);
  });

  test("supports server-component hasMore mode with string hrefs", () => {
    const html = renderToStaticMarkup(
      <PaginationNav
        variant="standalone"
        ariaLabel="发布管理分页"
        page={2}
        prevHref="/publishing/history?page=1"
        nextHref="/publishing/history?page=3"
        totalCount={55}
        itemUnit="条"
      />,
    );

    expect(html).toContain('nav aria-label="发布管理分页"');
    expect(html).toContain("rounded-xl border");
    expect(html).toContain("第 2 页，共 55 条");
    expect(html).toContain('href="/publishing/history?page=1"');
    expect(html).toContain('href="/publishing/history?page=3"');
    expect(html).not.toContain('aria-label="每页显示"');
  });
});
