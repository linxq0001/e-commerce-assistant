import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { PaginationNav } from "../../src/components/ui/pagination-nav.js";

describe("pagination nav", () => {
  test("links to the adjacent pages and keeps filters in the page-size form", () => {
    const html = renderToStaticMarkup(
      <PaginationNav
        ariaLabel="商品池分页"
        page={2}
        pageCount={4}
        pageSize={50}
        hrefForPage={(page) => `/shared-products?page=${page}&limit=50`}
        formAction="/shared-products"
        sizeSelectId="shared-pool-page-size"
        hiddenFields={[{ name: "platform", value: "1688" }]}
      />,
    );

    expect(html).toContain('nav aria-label="商品池分页"');
    expect(html).toContain('href="/shared-products?page=1&amp;limit=50"');
    expect(html).toContain('href="/shared-products?page=3&amp;limit=50"');
    expect(html).toContain("第 2 / 4 页");
    expect(html).toContain('action="/shared-products"');
    expect(html).toContain('<input type="hidden" name="page" value="1"/>');
    expect(html).toContain('<input type="hidden" name="platform" value="1688"/>');
    expect(html).toContain('id="shared-pool-page-size"');
    expect(html).toContain('<option value="50" selected="">50 条</option>');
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
    expect(first).toContain('class="inline-flex min-h-9 items-center rounded-md border border-stone-200 px-3 text-sm text-stone-400">上一页</span>');
    expect(first).toContain('>下一页</a>');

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
    expect(last).toContain('>上一页</a>');
    expect(last).toContain('class="inline-flex min-h-9 items-center rounded-md border border-stone-200 px-3 text-sm text-stone-400">下一页</span>');
  });
});
