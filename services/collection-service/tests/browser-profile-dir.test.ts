import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { collectionProfileDirectory } from "../src/browser-session.js";

describe("collectionProfileDirectory", () => {
  test("uses BROWSER_PROFILE_DIR when configured to preserve 1688 login across restarts", () => {
    const dir = collectionProfileDirectory("/tmp/data", "1688", {
      BROWSER_PROFILE_DIR: "/Users/operator/.e-commerce-assistant/browser-profile",
    });
    expect(dir).toBe(resolve("/Users/operator/.e-commerce-assistant/browser-profile", "1688"));
  });

  test("falls back to dataDir/profiles/<platform> when BROWSER_PROFILE_DIR is unset", () => {
    const dir = collectionProfileDirectory("/tmp/data", "shein", {});
    expect(dir).toBe(join("/tmp/data", "profiles", "shein"));
  });
});
