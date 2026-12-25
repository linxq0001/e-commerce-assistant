import { describe, expect, test } from "vitest";
import { CliZiniaoBridge, resolveZiniaoCliArgs } from "../src/browser/ziniao-client.js";

describe("CliZiniaoBridge", () => {
  test("resolveZiniaoCliArgs injects --request-timeout for long page timeouts", () => {
    expect(resolveZiniaoCliArgs(["page", "exec", "--timeout", "180000"])).toEqual([
      "--request-timeout",
      "195s",
      "page",
      "exec",
      "--timeout",
      "180000",
    ]);
    expect(resolveZiniaoCliArgs(["page", "exec", "--timeout", "30000"])).toEqual([
      "page",
      "exec",
      "--timeout",
      "30000",
    ]);
  });

  test("openStore invokes ziniao-cli store open --id --expected-name --url and detects login challenge", async () => {
    const calls: string[][] = [];
    const bridge = new CliZiniaoBridge({
      bin: "ziniao-cli",
      execCommand: async (_bin, args) => {
        calls.push(args);
        if (calls.length === 1) {
          return {
            stdout: JSON.stringify({
              ok: true,
              cdpUrl: "http://127.0.0.1:9222",
              url: "https://sellerhub.shein.com/",
            }),
            stderr: "",
          };
        }
        return {
          stdout: JSON.stringify({
            ok: true,
            url: "https://sso.geiwohuo.com/login",
          }),
          stderr: "",
        };
      },
    });

    const connected = await bridge.openStore({
      externalStoreId: "ext-1",
      storeId: "store-1",
      externalStoreName: "US-Shoes-01",
    });
    expect(connected).toMatchObject({
      externalStoreId: "ext-1",
      connected: true,
      cdpUrl: "http://127.0.0.1:9222",
    });
    expect(calls[0]).toEqual([
      "store",
      "open",
      "--id",
      "ext-1",
      "--expected-name",
      "US-Shoes-01",
      "--url",
      "https://sso.geiwohuo.com/",
    ]);

    const needsLogin = await bridge.openStore({
      externalStoreId: "ext-1",
      storeId: "store-1",
    });
    expect(needsLogin).toMatchObject({
      externalStoreId: "ext-1",
      connected: false,
      detailCode: "ziniao_login_required",
    });
  });

  test("verifyStoreConnection probes page exec and falls back to store list when closed", async () => {
    const calls: string[][] = [];
    let mode: "ok" | "sso" | "closed" = "ok";

    const bridge = new CliZiniaoBridge({
      bin: "ziniao-cli",
      execCommand: async (_bin, args) => {
        calls.push(args);
        if (args[0] === "page" && args[1] === "exec") {
          if (mode === "closed") {
            throw new Error("Store browser is not open");
          }
          const href =
            mode === "sso"
              ? "https://sso.geiwohuo.com/login"
              : "https://sellerhub.shein.com/";
          return {
            stdout: JSON.stringify({
              ok: true,
              data: { result: JSON.stringify({ href, title: "SHEIN" }) },
            }),
            stderr: "",
          };
        }
        return {
          stdout: JSON.stringify({ ok: true, data: { stores: [] } }),
          stderr: "",
        };
      },
    });

    const ok = await bridge.verifyStoreConnection({ externalStoreId: "ext-1", storeId: "store-1" });
    expect(ok.connected).toBe(true);
    expect(calls[0]?.slice(0, 4)).toEqual(["page", "exec", "--store-id", "ext-1"]);

    mode = "sso";
    const sso = await bridge.verifyStoreConnection({ externalStoreId: "ext-1", storeId: "store-1" });
    expect(sso).toMatchObject({ connected: false, detailCode: "ziniao_login_required" });

    mode = "closed";
    const closed = await bridge.verifyStoreConnection({ externalStoreId: "ext-1", storeId: "store-1" });
    expect(closed).toMatchObject({ connected: false, detailCode: "ziniao_store_not_open" });
    expect(calls.at(-1)).toEqual(["store", "list"]);
  });

  test("openPublishingPage and confirmAuthorization invoke real store/page subcommands", async () => {
    const calls: string[][] = [];
    const bridge = new CliZiniaoBridge({
      bin: "ziniao-cli",
      execCommand: async (_bin, args) => {
        calls.push(args);
        if (args[0] === "page" && args[1] === "exec") {
          return {
            stdout: JSON.stringify({
              result: { href: "https://sellerhub.shein.com/#/product/add", title: "Publish" },
            }),
            stderr: "",
          };
        }
        return { stdout: JSON.stringify({ ok: true }), stderr: "" };
      },
    });

    const pub = await bridge.openPublishingPage({
      externalStoreId: "ext-1",
      storeId: "store-1",
      title: "Test Shoe",
    });
    expect(pub.opened).toBe(true);
    expect(calls[0]?.slice(0, 4)).toEqual(["store", "open", "--id", "ext-1"]);
    expect(calls[1]?.slice(0, 4)).toEqual(["page", "visit", "--store-id", "ext-1"]);

    const auth = await bridge.confirmAuthorization({
      externalStoreId: "ext-1",
      storeId: "store-1",
      challengeId: "ch-1",
    });
    expect(auth.confirmed).toBe(true);
  });

  test("execPageScript encodes script as base64 and parses page exec JSON result", async () => {
    const calls: string[][] = [];
    const bridge = new CliZiniaoBridge({
      bin: "ziniao-cli",
      execCommand: async (_bin, args) => {
        calls.push(args);
        return {
          stdout: JSON.stringify({
            ok: true,
            data: { result: JSON.stringify({ authRequired: false, step: "basic_information" }) },
          }),
          stderr: "",
        };
      },
    });

    const res = await bridge.execPageScript({
      externalStoreId: "ext-2",
      script: "JSON.stringify({ ok: true })",
      timeoutMs: 30_000,
    });
    expect(res).toEqual({ authRequired: false, step: "basic_information" });
    expect(calls[0]?.slice(0, 5)).toEqual(["page", "exec", "--store-id", "ext-2", "--base64"]);
  });
});
