import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";

const ROOT = resolve(import.meta.dirname, "..");
const TEST_DB_URL =
  process.env.COMMERCE_TEST_POSTGRES_URL?.trim()
  || "postgresql://commerce:commerce@127.0.0.1:5432/commerce_test";
const API_PORT = Number(process.env.SMOKE_API_PORT ?? 4000);
const WEB_PORT = Number(process.env.SMOKE_WEB_PORT ?? 3100);
const API_ORIGIN = `http://127.0.0.1:${API_PORT}`;
const WEB_ORIGIN = `http://127.0.0.1:${WEB_PORT}`;
const CP_TOKEN = "smoke-control-plane-token";
const INTERNAL_TOKEN = "smoke-internal-token";

const ROUTES = [
  "/",
  "/collection",
  "/shared-products",
  "/selection",
  "/selections",
  "/selection/auto",
  "/selection-radar",
  "/forwarders",
  "/publishing",
  "/publishing/drafts",
  "/publishing/history",
  "/stores",
  "/settings",
  "/control-plane",
  "/logistics",
  "/maintenance/cn46",
  "/orders",
  "/orders/imports",
  "/orders/official-orders",
  "/orders/receipts",
  "/orders/returns",
  "/orders/invalid",
];

const ERROR_PATTERNS = [
  "__next_error__",
  "NEXT_HTTP_ERROR_FALLBACK",
  "Unhandled Runtime Error",
  "This page could not be found",
  "500: Internal Server Error",
];

async function waitForUrl(url, timeoutMs = 45_000, acceptAnyNon5xx = false) {
  const start = Date.now();
  let lastStatus = 0;
  let lastErr = "";
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(3_000) });
      lastStatus = res.status;
      if (res.ok || (acceptAnyNon5xx && res.status < 500)) return;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url} (lastStatus=${lastStatus}, lastErr=${lastErr})`);
}

function startProcess(cmd, args, opts) {
  const child = spawn(cmd, args, {
    cwd: opts.cwd,
    env: opts.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
    if (stderr.length > 8000) stderr = stderr.slice(-8000);
  });
  return { child, getStderr: () => stderr };
}

async function stopProcess(proc) {
  if (!proc?.child || proc.child.killed || proc.child.exitCode !== null) return;
  proc.child.kill("SIGTERM");
  await new Promise((resolveDone) => {
    const timer = setTimeout(() => {
      try {
        proc.child.kill("SIGKILL");
      } catch {
        // ignore
      }
      resolveDone();
    }, 3_000);
    proc.child.once("exit", () => {
      clearTimeout(timer);
      resolveDone();
    });
  });
}

async function main() {
  const mediaDir = await mkdtemp(join(tmpdir(), "eca-smoke-media-"));
  let apiProc;
  let webProc;
  let browser;

  try {
    console.log(`[smoke] Starting @commerce/api on ${API_ORIGIN} ...`);
    apiProc = startProcess("node", ["apps/api/dist/index.js"], {
      cwd: ROOT,
      env: {
        ...process.env,
        DATABASE_URL: TEST_DB_URL,
        API_PORT: String(API_PORT),
        API_HOST: "127.0.0.1",
        MEDIA_DATA_DIR: mediaDir,
        CONTROL_PLANE_ACCESS_TOKEN: CP_TOKEN,
        INTERNAL_API_TOKEN: INTERNAL_TOKEN,
        AUTO_SELECTION_SCHEDULER_ENABLED: "false",
        LOGISTICS_SCHEDULER_ENABLED: "false",
        STORE_PUBLISH_QUOTA_SYNC_INTERVAL_MS: "0",
      },
    });
    await waitForUrl(`${API_ORIGIN}/api/health`);

    console.log(`[smoke] Starting @commerce/web on ${WEB_ORIGIN} ...`);
    webProc = startProcess(
      "npx",
      ["next", "start", "-H", "127.0.0.1", "-p", String(WEB_PORT)],
      {
        cwd: join(ROOT, "apps/web"),
        env: {
          ...process.env,
          API_BASE_URL: API_ORIGIN,
          NEXT_PUBLIC_API_BASE_URL: "",
          CONTROL_PLANE_ACCESS_TOKEN: CP_TOKEN,
          INTERNAL_API_TOKEN: INTERNAL_TOKEN,
        },
      },
    );
    await waitForUrl(`${WEB_ORIGIN}/`, 45_000, true);

    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();
    await context.addCookies([
      {
        name: "eca_control_token",
        value: CP_TOKEN,
        domain: "127.0.0.1",
        path: "/",
      },
    ]);

    const failures = [];
    for (const route of ROUTES) {
      const page = await context.newPage();
      const pageErrors = [];
      const consoleErrors = [];
      const apiFailures = [];

      page.on("pageerror", (err) => pageErrors.push(err.message));
      page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      });
      page.on("response", (res) => {
        const url = res.url();
        if (url.includes("/api/") && res.status() >= 400) {
          apiFailures.push(`${res.status()} ${res.request().method()} ${url.replace(WEB_ORIGIN, "")}`);
        }
      });

      try {
        const response = await page.goto(`${WEB_ORIGIN}${route}`, {
          waitUntil: "networkidle",
          timeout: 20_000,
        });
        const status = response?.status() ?? 0;
        const bodyText = await page.evaluate(() => document.body?.innerText ?? "");
        const hitErrorPattern = ERROR_PATTERNS.find((pat) => bodyText.includes(pat));

        const routeIssues = [];
        if (status !== 200) routeIssues.push(`HTTP ${status}`);
        if (hitErrorPattern) routeIssues.push(`error text "${hitErrorPattern}"`);
        if (pageErrors.length) routeIssues.push(`pageerror: ${pageErrors.join(" | ")}`);
        if (consoleErrors.length) routeIssues.push(`console.error: ${consoleErrors.join(" | ")}`);
        if (apiFailures.length) routeIssues.push(`api>=400: ${apiFailures.join(" | ")}`);

        if (routeIssues.length > 0) {
          console.error(`[FAIL] ${route} -> ${routeIssues.join("; ")}`);
          failures.push({ route, issues: routeIssues });
        } else {
          console.log(`[PASS] ${route} (200)`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[FAIL] ${route} -> navigation error: ${msg}`);
        failures.push({ route, issues: [msg] });
      } finally {
        await page.close();
      }
    }

    if (failures.length > 0) {
      console.error(`\n[smoke] FAILED: ${failures.length}/${ROUTES.length} routes had errors.`);
      process.exitCode = 1;
    } else {
      console.log(`\n[smoke] PASSED: All ${ROUTES.length}/${ROUTES.length} routes rendered cleanly.`);
    }
  } catch (err) {
    console.error("[smoke] Fatal error:", err);
    if (apiProc?.getStderr()) console.error("[api stderr]\n" + apiProc.getStderr());
    if (webProc?.getStderr()) console.error("[web stderr]\n" + webProc.getStderr());
    process.exitCode = 1;
  } finally {
    await browser?.close().catch(() => undefined);
    await stopProcess(webProc);
    await stopProcess(apiProc);
    await rm(mediaDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

await main();
