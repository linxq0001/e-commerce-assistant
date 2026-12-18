import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { ServiceOverview } from "../../src/components/service-overview.js";

describe("service overview", () => {
  test("keeps collection available when publishing is offline", () => {
    const html = renderToStaticMarkup(
      <ServiceOverview
        collection={{ status: "available" }}
        selection={{ status: "available" }}
        publishing={{
          status: "unavailable",
          reason: "Publishing service did not respond.",
        }}
      />,
    );

    expect(html).toContain('data-service="collection-service"');
    expect(html).toContain('data-availability="available"');
    expect(html).toContain('data-service="publishing-service"');
    expect(html).toContain('data-availability="unavailable"');
    expect(html).toContain("采集服务可用");
    expect(html).toContain("发布服务不可用");

    const collectionPanel = html.slice(
      html.indexOf('data-service="collection-service"'),
      html.indexOf('data-service="publishing-service"'),
    );
    const publishingPanel = html.slice(
      html.indexOf('data-service="publishing-service"'),
      html.indexOf('data-service="store-service"'),
    );
    expect(collectionPanel).not.toContain('disabled=""');
    expect(collectionPanel).toContain('href="/collection#collection-tasks"');
    expect(collectionPanel).toContain('href="/shared-products"');
    expect(publishingPanel).toContain('disabled=""');
  });

  test("links every available workspace across all seven services", () => {
    const html = renderToStaticMarkup(
      <ServiceOverview
        collection={{ status: "available" }}
        selection={{ status: "available" }}
        publishing={{ status: "available" }}
        store={{ status: "available" }}
        settlement={{ status: "available" }}
        maintenance={{ status: "available" }}
        logistics={{ status: "available" }}
      />,
    );

    for (const href of [
      "/selection",
      "/selections",
      "/forwarders",
      "/collection#collection-tasks",
      "/shared-products",
      "/publishing",
      "/publishing/drafts",
      "/stores",
      "/settings",
      "/orders",
      "/orders/imports",
      "/logistics",
    ]) expect(html).toContain(`href="${href}"`);
    expect(html).not.toContain("补齐 CN46");
    expect(html).not.toContain("/maintenance/cn46");
  });

  test("keeps every service status badge in the title row", () => {
    const html = renderToStaticMarkup(
      <ServiceOverview
        collection={{ status: "available" }}
        selection={{ status: "available" }}
        publishing={{ status: "available" }}
        store={{ status: "available" }}
        settlement={{ status: "available" }}
        maintenance={{ status: "available" }}
        logistics={{ status: "available" }}
      />,
    );

    expect(html.match(/class="flex items-start justify-between gap-4"/g)).toHaveLength(7);
    expect(html).not.toContain("flex flex-wrap items-start justify-between gap-4");
  });
});
