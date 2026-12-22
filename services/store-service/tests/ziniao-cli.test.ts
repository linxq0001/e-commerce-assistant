import { describe, expect, test } from "vitest";
import { resolveZiniaoCliArgs, resolveZiniaoCliTimeoutMs } from "../src/ziniao-cli.js";

describe("ziniao cli timeout and args resolution", () => {
  test("prepends --request-timeout when --timeout exceeds ziniao-cli 60s default", () => {
    const args = ["page", "exec", "--store-id", "s-1", "--timeout", "180000"];
    expect(resolveZiniaoCliArgs(args)).toEqual([
      "--request-timeout",
      "195s",
      "page",
      "exec",
      "--store-id",
      "s-1",
      "--timeout",
      "180000",
    ]);
  });

  test("caps --request-timeout at ziniao-cli maximum of 300s (5m)", () => {
    const args = ["page", "exec", "--timeout", "360000"];
    expect(resolveZiniaoCliArgs(args)).toEqual([
      "--request-timeout",
      "300s",
      "page",
      "exec",
      "--timeout",
      "360000",
    ]);
  });

  test("leaves args untouched when --timeout is <= 60s or --request-timeout is already provided", () => {
    const shortArgs = ["page", "exec", "--timeout", "45000"];
    expect(resolveZiniaoCliArgs(shortArgs)).toEqual(shortArgs);

    const explicitArgs = ["--request-timeout", "120s", "page", "exec", "--timeout", "180000"];
    expect(resolveZiniaoCliArgs(explicitArgs)).toEqual(explicitArgs);

    const equalsArgs = ["--request-timeout=2m", "page", "exec", "--timeout", "180000"];
    expect(resolveZiniaoCliArgs(equalsArgs)).toEqual(equalsArgs);
  });

  test("computes execFile timeout with 30s buffer above --timeout", () => {
    expect(resolveZiniaoCliTimeoutMs(["page", "exec", "--timeout", "180000"], 90_000)).toBe(210_000);
    expect(resolveZiniaoCliTimeoutMs(["store", "list"], 90_000)).toBe(90_000);
    expect(resolveZiniaoCliTimeoutMs(["page", "exec", "--timeout", "180000"], 90_000, 120_000)).toBe(120_000);
  });
});
