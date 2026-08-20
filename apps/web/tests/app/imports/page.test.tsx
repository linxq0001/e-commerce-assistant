import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test } from "vitest";
import ImportsPage from "../../../src/app/imports/page.js";

const originalPublishingServiceUrl = process.env.PUBLISHING_SERVICE_URL;

afterEach(() => {
  if (originalPublishingServiceUrl === undefined) {
    delete process.env.PUBLISHING_SERVICE_URL;
  } else {
    process.env.PUBLISHING_SERVICE_URL = originalPublishingServiceUrl;
  }
});

describe("imports page", () => {
  test("renders the import workspace when publishing service is unavailable", async () => {
    process.env.PUBLISHING_SERVICE_URL = "http://127.0.0.1:1";

    const html = renderToStaticMarkup(
      await ImportsPage({ searchParams: Promise.resolve({}) }),
    );

    expect(html).toContain("等待第一份档案");
    expect(html).toContain('action="/api/imports/snapshot-packages"');
  });
});
