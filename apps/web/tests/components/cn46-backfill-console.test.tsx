import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { Cn46BackfillConsole } from "../../src/components/cn46-backfill-console.js";

describe("CN46 backfill console", () => {
  test("requires an explicit confirmation and shows the exact batch rules before starting", () => {
    const html = renderToStaticMarkup(<Cn46BackfillConsole />);

    expect(html).toContain("鞋05、鞋04、鞋03、鞋02、鞋01");
    expect(html).toContain("复制同颜色 CN32");
    expect(html).toContain("复制含包装重量和长宽高");
    expect(html).toContain("CN32 库存最多仓，并列取首个");
    expect(html).toContain("允许系统逐款提交符合条件的 CN46");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>开始补码<\/button>/);
  });
});
