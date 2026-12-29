import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { Button, buttonVariants } from "@/components/ui/button";

describe("shadcn/ui Button", () => {
  test("supports loading state with disabled and aria-busy", () => {
    const html = renderToStaticMarkup(
      <Button variant="primary" size="xs" loading>
        保存中
      </Button>,
    );

    expect(html).toContain('disabled=""');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("animate-spin");
    expect(html).toContain("保存中");
  });

  test("supports asChild via Radix Slot", () => {
    const html = renderToStaticMarkup(
      <Button variant="outline" size="sm" asChild>
        <a href="/publishing/history">查看记录</a>
      </Button>,
    );

    expect(html).toContain("<a ");
    expect(html).not.toContain("<button");
    expect(html).toContain('href="/publishing/history"');
    expect(html).toContain('data-slot="button"');
  });

  test("exposes shadcn/ui variants and sizes without hardcoded hex colors", () => {
    const variants = ["default", "primary", "secondary", "outline", "ghost", "danger", "destructive", "link"] as const;
    const sizes = ["xs", "sm", "md", "lg", "icon", "icon-sm"] as const;

    for (const variant of variants) {
      for (const size of sizes) {
        expect(buttonVariants({ variant, size })).not.toMatch(/#[0-9a-f]{6}/i);
      }
    }
  });
});
