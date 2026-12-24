import { describe, expect, test } from "vitest";
import {
  classifyCloudRadarCommand,
  inferCollectionCapabilities,
  shouldUseCloudQueue,
} from "../src/lib/cloud-business-dispatch";
import { readControlPlaneConfig } from "../src/lib/cloud-control-plane";

describe("cloud business dispatch helpers", () => {
  test("enables cloud queue only in cloud mode with control plane configured", () => {
    expect(
      shouldUseCloudQueue(readControlPlaneConfig({ DEPLOYMENT_MODE: "local" })),
    ).toBe(false);

    expect(
      shouldUseCloudQueue(readControlPlaneConfig({ DEPLOYMENT_MODE: "cloud" })),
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
});
