import { describe, expect, test } from "vitest";
import {
  classifyCloudRadarCommand,
  inferCollectionCapabilities,
  shouldUseCloudQueue,
} from "../src/lib/cloud-business-dispatch";
import { readCloudflareAccessHeaders } from "../src/lib/tunnel-auth-headers";

describe("cloud business dispatch helpers", () => {
  test("enables cloud queue only in cloud mode with Supabase configured", () => {
    expect(
      shouldUseCloudQueue({
        deploymentMode: "local",
        publicAppUrl: null,
        supabaseUrl: "supabase-mock",
        supabaseServiceRoleKey: "srv-key",
        accessToken: null,
      }),
    ).toBe(false);

    expect(
      shouldUseCloudQueue({
        deploymentMode: "cloud",
        publicAppUrl: null,
        supabaseUrl: "supabase-mock",
        supabaseServiceRoleKey: "srv-key",
        accessToken: null,
      }),
    ).toBe(true);
  });

  test("infers collection capabilities from product/list URLs", () => {
    expect(inferCollectionCapabilities({ urls: ["detail.1688/offer/1"] })).toEqual(["1688"]);
    expect(inferCollectionCapabilities({ listUrl: "us.shein/women-shoes" })).toEqual(["shein"]);
    expect(
      inferCollectionCapabilities({ urls: ["detail.1688/offer/1", "us.shein/item/2"] }),
    ).toEqual(["1688", "shein"]);
    expect(inferCollectionCapabilities({ urls: [] })).toEqual(["1688"]);
  });

  test("classifies async radar commands and enforces ziniao capability isolation", () => {
    expect(classifyCloudRadarCommand("POST", "signals/refresh")).toEqual({
      async: true,
      requiredCapabilities: ["ziniao"],
    });
    expect(classifyCloudRadarCommand("POST", "watchlist/inspect")).toEqual({
      async: true,
      requiredCapabilities: ["ziniao"],
    });
    expect(classifyCloudRadarCommand("POST", "niches/dispatch")).toEqual({
      async: true,
      requiredCapabilities: ["1688", "shein"],
    });
    expect(classifyCloudRadarCommand("POST", "runs/push")).toEqual({
      async: true,
      requiredCapabilities: ["shein"],
    });
    expect(classifyCloudRadarCommand("GET", "signals/refresh")).toEqual({ async: false });
    expect(classifyCloudRadarCommand("POST", "strategy-packs")).toEqual({ async: false });
  });

  test("attaches Cloudflare Access Service Token headers only when both values are set", () => {
    expect(readCloudflareAccessHeaders({})).toEqual({});
    expect(readCloudflareAccessHeaders({ CF_ACCESS_CLIENT_ID: "id-only" })).toEqual({});
    expect(
      readCloudflareAccessHeaders({
        CF_ACCESS_CLIENT_ID: "cf-id",
        CF_ACCESS_CLIENT_SECRET: "cf-secret",
      }),
    ).toEqual({
      "CF-Access-Client-Id": "cf-id",
      "CF-Access-Client-Secret": "cf-secret",
    });
  });
});
