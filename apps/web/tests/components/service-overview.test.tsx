import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { ServiceOverview } from "../../src/components/service-overview.js";

describe("service overview", () => {
  test("keeps collection available when publishing is offline", () => {
    const html = renderToStaticMarkup(
      <ServiceOverview
        collection={{ status: "available" }}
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
    );
    expect(collectionPanel).not.toContain('disabled=""');
    expect(publishingPanel).toContain('disabled=""');
  });
});
