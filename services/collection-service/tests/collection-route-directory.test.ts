import { describe, expect, test } from "vitest";
import {
  collectionRoutes,
  matchCollectionRoute,
} from "../src/collection-route-directory.js";

describe("collection route directory", () => {
  test("matches every declared route and keeps route identities unique", () => {
    const identities = new Set<string>();
    for (const [id, method, path] of collectionRoutes) {
      expect(identities.has(id)).toBe(false);
      identities.add(id);

      const requestPath = path.replace(/\{[^}]+\}/g, "fixture-id");
      expect(matchCollectionRoute(method, requestPath)).toMatchObject({ id });
    }
  });

  test("does not normalize unmatched path segments", () => {
    expect(matchCollectionRoute("GET", "/v1/shared-products/")).toBeUndefined();
    expect(
      matchCollectionRoute("GET", "/v1/shared-products//assets"),
    ).toBeUndefined();
  });
});
