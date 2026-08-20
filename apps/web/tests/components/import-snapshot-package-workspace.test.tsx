import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { ImportSnapshotPackageWorkspace } from "../../src/components/import-snapshot-package-workspace.js";

describe("snapshot package import workspace", () => {
  test("renders the offline package upload and imported product details", () => {
    const html = renderToStaticMarkup(
      <ImportSnapshotPackageWorkspace
        importedProducts={[
          {
            importedProductId: "snapshot-1",
            schemaVersion: "1.0.0",
            source: { platform: "1688", productId: "offer-1" },
            mediaCount: 1,
            verification: "verified",
            assets: [
              {
                assetRef: "media/main.jpg",
                kind: "original-media",
                sha256: "a".repeat(64),
                byteSize: 1200,
                mimeType: "image/jpeg",
              },
            ],
          },
        ]}
        selectedProduct={{
          importedProductId: "snapshot-1",
          schemaVersion: "1.0.0",
          source: { platform: "1688", productId: "offer-1" },
          mediaCount: 1,
          verification: "verified",
          assets: [
            {
              assetRef: "media/main.jpg",
              kind: "original-media",
              sha256: "a".repeat(64),
              byteSize: 1200,
              mimeType: "image/jpeg",
            },
          ],
        }}
        error={undefined}
      />,
    );

    expect(html).toContain('action="/api/imports/snapshot-packages"');
    expect(html).toContain('encType="multipart/form-data"');
    expect(html).toContain('name="snapshotPackage"');
    expect(html).toContain("schema version 1.0.0");
    expect(html).toContain("1688 · offer-1");
    expect(html).toContain("验证通过");
    expect(html).toContain(
      "/api/imported-products/snapshot-1/assets?ref=media%2Fmain.jpg",
    );
  });
});
