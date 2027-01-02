import { runInNewContext } from "node:vm";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  buildSheinAutoLoginScript,
  CliZiniaoBridge,
  isAuthChallengePage,
  resolveZiniaoCliArgs,
} from "../src/browser/ziniao-client.js";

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
      "--request-timeout",
      "120s",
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
    expect(calls[0]).toEqual(["page", "list", "--store-id", "ext-1"]);
    expect(calls[1]?.slice(0, 4)).toEqual(["page", "exec", "--store-id", "ext-1"]);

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
    expect(calls[0]).toContain("--timeout");
    expect(calls[0]).toContain("30000");
    expect(calls[0]).toContain("--request-timeout");
  });

  test("isAuthChallengePage allows logged-in sso.geiwohuo.com market-analysis routes and rejects login pages", () => {
    expect(
      isAuthChallengePage(
        "https://sso.geiwohuo.com/#/sbn/market-analysis?activity=MarketingSearchRank",
        "市场分析",
      ),
    ).toBe(false);
    expect(isAuthChallengePage("https://sso.geiwohuo.com/#/login", "登录")).toBe(true);
    expect(isAuthChallengePage("https://sso.geiwohuo.com/", "SHEIN")).toBe(true);
  });

  test("runMarketAnalysis reuses existing tab with --target-id and passes both --timeout and --request-timeout", async () => {
    const calls: string[][] = [];
    const bridge = new CliZiniaoBridge({
      bin: "ziniao-cli",
      execCommand: async (_bin, args) => {
        calls.push(args);
        if (args[0] === "page" && args[1] === "list") {
          return {
            stdout: JSON.stringify({
              ok: true,
              data: {
                data: {
                  pages: [
                    {
                      targetId: "TAB-1",
                      selected: false,
                      url: "https://sso.geiwohuo.com/#/sbn/market-analysis?activity=MarketingSearchRank",
                      title: "市场分析",
                    },
                  ],
                },
              },
            }),
            stderr: "",
          };
        }
        return {
          stdout: JSON.stringify({
            ok: true,
            data: {
              data: {
                result: JSON.stringify({
                  ok: true,
                  site: "US",
                  categoryLabel: "女士鞋子",
                  statisticsPeriod: "2026-12-01 ~ 2026-12-07",
                  collectedAt: "2026-12-26T00:00:00.000Z",
                  popularRows: [{ rank: 1, keyword: "boots", translation: "靴子", category: "鞋子/女士鞋子", searchPopularity: "100", searchGrowthRate: "10%" }],
                  fastGrowingRows: [{ rank: 1, keyword: "flats", translation: "平底鞋", category: "鞋子/女士鞋子", searchPopularity: "80", searchGrowthRate: "50%" }],
                }),
              },
            },
          }),
          stderr: "",
        };
      },
    });

    const result = await bridge.runMarketAnalysis({
      externalStoreId: "27931722547941",
      storeId: "store-1",
      mode: "keywords",
      query: { category: "women_shoes", site: "US", limit: 10 },
    });
    expect(result.categoryLabel).toBe("女士鞋子");
    expect(calls.some((c) => c[0] === "store" && c[1] === "open")).toBe(false);
    expect(calls.some((c) => c[0] === "page" && c[1] === "visit")).toBe(false);
    const execCall = calls.find((c) => c[0] === "page" && c[1] === "exec");
    expect(execCall).toBeDefined();
    expect(execCall).toContain("--target-id");
    expect(execCall).toContain("TAB-1");
    expect(execCall).toContain("--timeout");
    expect(execCall).toContain("180000");
    expect(execCall).toContain("--request-timeout");
    expect(execCall).toContain("195s");
  });

  test("runCli formats ZClaw JSON error messages concisely without base64 dumps", async () => {
    const bridge = new CliZiniaoBridge({
      bin: "ziniao-cli",
      execCommand: async () => {
        const err = new Error("Command failed: ziniao-cli page exec --base64 SUPER_LONG_SCRIPT") as Error & {
          stdout?: string;
        };
        err.stdout = JSON.stringify({
          ok: false,
          error: { type: "zclaw", message: "ZClaw 工具调用失败 [TIMEOUT]: ZClaw request timed out" },
        });
        throw err;
      },
    });

    await expect(
      bridge.execPageScript({ externalStoreId: "ext-1", script: "1+1" }),
    ).rejects.toThrow("ziniao-cli page exec failed: ZClaw 工具调用失败 [TIMEOUT]: ZClaw request timed out");
  });

  test("lazily starts a CLI session on CLI_SESSION_REQUIRED stderr JSON and reuses it for subsequent calls", async () => {
    const calls: string[][] = [];
    const bridge = new CliZiniaoBridge({
      bin: "ziniao-cli",
      execCommand: async (_bin, args) => {
        calls.push(args);
        if (args[0] === "session" && args[1] === "start") {
          return {
            stdout: JSON.stringify({
              ok: true,
              data: { cli_session_id: "zas_test_123" },
            }),
            stderr: "",
          };
        }
        if (!args.includes("--session")) {
          const err = new Error("Command failed") as Error & { stderr?: string };
          err.stderr = JSON.stringify({
            ok: false,
            error: {
              type: "session_required",
              reasonCode: "CLI_SESSION_REQUIRED",
              message: "本次操作未执行，需要 CLI 任务会话。",
            },
          });
          throw err;
        }
        return {
          stdout: JSON.stringify({
            ok: true,
            url: "https://sellerhub.shein.com/",
          }),
          stderr: "",
        };
      },
    });

    const first = await bridge.openStore({ externalStoreId: "ext-1", storeId: "store-1" });
    expect(first.connected).toBe(true);
    const second = await bridge.openStore({ externalStoreId: "ext-2", storeId: "store-2" });
    expect(second.connected).toBe(true);

    const sessionStarts = calls.filter((c) => c[0] === "session" && c[1] === "start");
    expect(sessionStarts).toHaveLength(1);
    expect(sessionStarts[0]).toEqual([
      "session",
      "start",
      "--agent",
      "e-commerce-assistant",
      "--model",
      "other",
      "--summary",
      "local-agent ziniao browser automation",
    ]);
    expect(calls[0]).not.toContain("--session");
    expect(calls[2]).toContain("--session");
    expect(calls[2]).toContain("zas_test_123");
    // Second call uses cached session directly without a failed attempt.
    expect(calls[3]).toContain("--session");
    expect(calls[3]).toContain("zas_test_123");
    expect(calls).toHaveLength(4);
  });

  test("refreshes cached CLI session when it becomes invalid and returns CLI_SESSION_REQUIRED", async () => {
    const calls: string[][] = [];
    let sessionCounter = 0;
    const bridge = new CliZiniaoBridge({
      bin: "ziniao-cli",
      sessionId: "zas_stale",
      execCommand: async (_bin, args) => {
        calls.push(args);
        if (args[0] === "session" && args[1] === "start") {
          sessionCounter += 1;
          return {
            stdout: JSON.stringify({
              ok: true,
              data: { cli_session_id: `zas_fresh_${sessionCounter}` },
            }),
            stderr: "",
          };
        }
        const sessionIdx = args.indexOf("--session");
        if (sessionIdx >= 0 && args[sessionIdx + 1] === "zas_stale") {
          const err = new Error("Command failed") as Error & { stderr?: string };
          err.stderr = JSON.stringify({
            ok: false,
            error: {
              type: "session_required",
              reasonCode: "CLI_SESSION_REQUIRED",
              message: "本次操作未执行，需要 CLI 任务会话。",
            },
          });
          throw err;
        }
        return {
          stdout: JSON.stringify({
            ok: true,
            url: "https://sellerhub.shein.com/",
          }),
          stderr: "",
        };
      },
    });

    const result = await bridge.openStore({ externalStoreId: "ext-1", storeId: "store-1" });
    expect(result.connected).toBe(true);
    expect(sessionCounter).toBe(1);
    expect(calls.at(-1)).toContain("zas_fresh_1");
  });

  test("deduplicates concurrent session start calls (single-flight)", async () => {
    let sessionStarts = 0;
    const bridge = new CliZiniaoBridge({
      bin: "ziniao-cli",
      execCommand: async (_bin, args) => {
        if (args[0] === "session" && args[1] === "start") {
          sessionStarts += 1;
          await new Promise((resolve) => setTimeout(resolve, 20));
          return {
            stdout: JSON.stringify({
              ok: true,
              data: { cli_session_id: "zas_shared" },
            }),
            stderr: "",
          };
        }
        if (!args.includes("--session")) {
          const err = new Error("Command failed") as Error & { stderr?: string };
          err.stderr = JSON.stringify({
            ok: false,
            error: {
              type: "session_required",
              reasonCode: "CLI_SESSION_REQUIRED",
              message: "本次操作未执行，需要 CLI 任务会话。",
            },
          });
          throw err;
        }
        return {
          stdout: JSON.stringify({
            ok: true,
            url: "https://sellerhub.shein.com/",
          }),
          stderr: "",
        };
      },
    });

    const [r1, r2] = await Promise.all([
      bridge.openStore({ externalStoreId: "ext-1", storeId: "store-1" }),
      bridge.openStore({ externalStoreId: "ext-2", storeId: "store-2" }),
    ]);
    expect(r1.connected).toBe(true);
    expect(r2.connected).toBe(true);
    expect(sessionStarts).toBe(1);
  });

  test("close ends cached CLI session and is a no-op when no session exists", async () => {
    const calls: string[][] = [];
    const emptyBridge = new CliZiniaoBridge({
      bin: "ziniao-cli",
      execCommand: async (_bin, args) => {
        calls.push(args);
        return { stdout: "{}", stderr: "" };
      },
    });
    await emptyBridge.close();
    expect(calls).toHaveLength(0);

    const activeBridge = new CliZiniaoBridge({
      bin: "ziniao-cli",
      sessionId: "zas_to_end",
      execCommand: async (_bin, args) => {
        calls.push(args);
        return { stdout: JSON.stringify({ ok: true }), stderr: "" };
      },
    });
    await activeBridge.close();
    await activeBridge.close();
    expect(calls).toEqual([["session", "end", "zas_to_end"]]);
  });

  test("buildSheinAutoLoginScript produces syntactically valid JavaScript", () => {
    const script = buildSheinAutoLoginScript();
    expect(() => new Function(`return (${script});`)).not.toThrow();
    expect(script).toContain("/#\\/login\\b|\\/login\\b|passport/i");
    expect(script).toContain(".replace(/\\s+/g, \"\")");
  });

  test.each([
    ["sso.geiwohuo.com", "登录", 1],
    ["sso.geiwohuo.com", "登录 登录", 1],
    ["sso.geiwohuo.com", "扫码登录", 0],
    ["other.example", "登录", 0],
  ] as const)("SSO %s button %s receives %i clicks", async (host, textContent, expected) => {
    const origin = `https://${host}`;
    const location = { origin, href: `${origin}/#/login/GMPSSO/test` };
    let clicks = 0;
    const visible = { getBoundingClientRect: () => ({ width: 100, height: 30 }) };
    const input = { ...visible, value: "fixture", closest: () => null };
    const button = {
      ...visible,
      textContent,
      getAttribute: () => null,
      click() {
        clicks++;
        location.href = `${origin}/#/sbn/merchandise/details`;
      },
    };
    const result = await runInNewContext(buildSheinAutoLoginScript(), {
      location,
      window: {},
      document: {
        querySelector: () => null,
        querySelectorAll: (selector: string) => selector.startsWith("button") ? [button] : [{ ...input }],
      },
      setTimeout: (resolve: () => void) => resolve(),
    });
    expect(clicks).toBe(expected);
    expect(result.loggedIn).toBe(expected === 1);
  });

  test("openStore auto-submits SHEIN SSO login when autofilled credentials succeed", async () => {
    const ssoOrigin = ["https:", "", "sso.geiwohuo.com"].join("/");
    const loginUrl = `${ssoOrigin}/#/login/GMPSSO/abc`;
    const detailsUrl = `${ssoOrigin}/#/sbn/merchandise/details`;
    const calls: string[][] = [];
    const bridge = new CliZiniaoBridge({
      bin: "ziniao-cli",
      execCommand: async (_bin, args) => {
        calls.push(args);
        if (args[0] === "store" && args[1] === "open") {
          return {
            stdout: JSON.stringify({ ok: true, url: loginUrl }),
            stderr: "",
          };
        }
        if (args[0] === "page" && args[1] === "list") {
          return {
            stdout: JSON.stringify({
              ok: true,
              data: { data: { pages: [{ targetId: "TAB-SSO", selected: true, url: loginUrl }] } },
            }),
            stderr: "",
          };
        }
        return {
          stdout: JSON.stringify({
            ok: true,
            data: {
              result: JSON.stringify({
                attempted: true,
                loggedIn: true,
                reason: "auto_login_succeeded",
                href: detailsUrl,
                title: "SHEIN全球商家中心",
              }),
            },
          }),
          stderr: "",
        };
      },
    });

    const result = await bridge.openStore({
      externalStoreId: "ext-sso",
      storeId: "store-sso",
    });
    expect(result.connected).toBe(true);
    expect(calls.some((c) => c[0] === "page" && c[1] === "exec" && c.includes("--base64"))).toBe(true);
  });

  test("marketing leaves the dedicated analytics tab in place", async () => {
    const dir = await mkdtemp(join(tmpdir(), "marketing-"));
    const file = join(dir, "tabs.json");
    try {
      await writeFile(file, JSON.stringify({ shop: { externalStoreId: "external", targetId: "PIN", seller: "s" } }));
      const calls: string[][] = [];
      const pinned = { targetId: "PIN", selected: true };
      const pages = [pinned];
      const bridge = new CliZiniaoBridge({
        bin: "ziniao-cli",
        analyticsTabsFile: file,
        execCommand: async (_bin, args) => {
          calls.push(args);
          const data = args[1] === "list" ? { pages } : { result: { blockedCaptcha: false } };
          return { stdout: JSON.stringify({ ok: true, data }), stderr: "" };
        },
      });
      const driver = bridge.createPageDriver("external");
      const shop = { storeId: "shop", externalStoreId: "external" };
      await expect(driver.ensureStoreReady(shop)).resolves.toMatchObject({ connected: false });
      expect(calls.map((args) => args[1])).toEqual(["list"]);
      pages.push({ targetId: "MARKETING", selected: false });
      await expect(driver.ensureStoreReady(shop)).resolves.toMatchObject({ connected: true });
      expect(calls.at(-1)).toContain("MARKETING");
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  test("analytics uses only a unique pinned shop tab and checks both CLI receipts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "analytics-"));
    const file = join(dir, "tabs.json");
    const url = "https://sso.geiwohuo.com/#/sbn/merchandise/details";
    const tab = { url, targetId: "PIN" };
    const input = { storeId: "shop", externalStoreId: "external", dateUs: "2026-12-29" };
    const calls: string[] = [];
    let pages = [tab];
    let storeId = "external";
    let targetId = "PIN";
    let redirect = false;
    let stale = false;
    const bridge = new CliZiniaoBridge({
      bin: "ziniao-cli", sessionId: "test", analyticsTabsFile: file,
      execCommand: async (_bin, args) => {
        calls.push(args[1]!);
        expect(args[args.indexOf("--store-id") + 1]).toBe("external");
        if (args[1] === "exec") expect(args[args.indexOf("--target-id") + 1]).toBe("PIN");
        if (redirect && args[1] === "exec") {
          pages = [{ targetId, url: "https://sso.geiwohuo.com/#/login/SBN/" }];
          if (stale) {
            return { stdout: JSON.stringify({ ok: true, data: { storeId, data: {
              targetId, result: { ok: false, code: "traffic_date_not_ready" },
            } } }), stderr: "" };
          }
          throw new Error("Execution context destroyed");
        }
        const data = args[1] === "list" ? { pages } : { targetId, result: { ok: false, code: "needs_login" } };
        return { stdout: JSON.stringify({ ok: true, data: { storeId, data } }), stderr: "" };
      },
    });
    try {
      await expect(bridge.runProductAnalytics(input)).rejects.toMatchObject({ code: "traffic_tab_unbound" });
      await writeFile(file, JSON.stringify({ shop: { externalStoreId: "external", targetId, seller: "s" } }));
      await expect(bridge.runProductAnalytics({ ...input, externalStoreId: "other" })).rejects.toThrow("跳过");
      expect(calls).toEqual([]);
      for (pages of [[], [{ ...tab, targetId: "USER" }], [tab, { ...tab, targetId: "USER" }], [{ ...tab, url: url + "?other" }]]) {
        await expect(bridge.runProductAnalytics(input)).rejects.toThrow("跳过");
      }
      pages = [tab];
      storeId = "other";
      await expect(bridge.runProductAnalytics(input)).rejects.toThrow("跳过");
      storeId = "external";
      targetId = "USER";
      await expect(bridge.runProductAnalytics(input)).rejects.toThrow("回执身份");
      targetId = "PIN";
      await expect(bridge.runProductAnalytics(input)).resolves.toMatchObject({ needsLogin: true });
      expect(calls).toEqual(["list", "list", "list", "list", "list", "list", "exec", "list", "exec"]);
      redirect = true;
      await expect(bridge.runProductAnalytics(input)).resolves.toMatchObject({ needsLogin: true });
      await expect(bridge.runProductAnalytics(input)).resolves.toMatchObject({ needsLogin: true });
      expect(calls.slice(-4)).toEqual(["list", "exec", "list", "list"]);
      stale = true;
      pages = [tab];
      await expect(bridge.runProductAnalytics(input)).resolves.toMatchObject({ needsLogin: true });
      expect(calls.slice(-3)).toEqual(["list", "exec", "list"]);
    } finally {
      await rm(dir, { recursive: true });
    }
  });
});
