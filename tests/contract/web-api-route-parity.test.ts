import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApiApp } from "../../apps/api/src/app.js";
import { createIsolatedTestDatabase } from "../../apps/api/tests/helpers/test-db.js";

const WEB_SRC_DIR = resolve(import.meta.dirname, "../../apps/web/src");

interface RouteEntry {
  method: string;
  path: string;
  regex: RegExp;
}

interface DiscoveredCall {
  file: string;
  line: number;
  kind: "fetch" | "form-action" | "anchor-href";
  method: string;
  rawPath: string;
  normalizedPath: string;
}

function routePathToRegex(path: string): RegExp {
  const escaped = path
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace(/:[^/]+/g, "[^/]+")
    .replace(/\\\*/g, ".*");
  return new RegExp(`^${escaped}$`);
}

function normalizeSamplePath(raw: string): string {
  return raw
    .split("?")[0]!
    .split("#")[0]!
    .replace(/\$\{[^}]+\}/g, "sample-id")
    .replace(/\/+$/, "") || "/";
}

async function walkFiles(dir: string, out: string[] = []): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkFiles(full, out);
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

function inferFetchMethod(source: string, matchIndex: number): string {
  const snippet = source.slice(matchIndex, matchIndex + 400);
  const m = /method\s*:\s*["'`](GET|POST|PUT|PATCH|DELETE|HEAD)["'`]/i.exec(snippet);
  return m?.[1]?.toUpperCase() ?? "GET";
}

function inferFormMethod(source: string, matchIndex: number): string {
  const windowStart = Math.max(0, matchIndex - 200);
  const windowEnd = Math.min(source.length, matchIndex + 250);
  const snippet = source.slice(windowStart, windowEnd);
  const m = /method\s*=\s*["'](get|post|put|patch|delete)["']/i.exec(snippet);
  return m?.[1]?.toUpperCase() ?? "POST";
}

async function discoverWebApiCalls(): Promise<DiscoveredCall[]> {
  const files = await walkFiles(WEB_SRC_DIR);
  const calls: DiscoveredCall[] = [];

  for (const file of files) {
    const rel = relative(resolve(import.meta.dirname, "../.."), file);
    const content = await readFile(file, "utf8");

    const fetchRe = /\bfetch\(\s*["'`](\/api\/[^"'`]+)["'`]/g;
    for (const match of content.matchAll(fetchRe)) {
      const rawPath = match[1]!;
      if (rawPath.includes("${path}") || rawPath.includes("${normalizedPath}")) continue;
      // Skip paths whose trailing segment is a dynamic action/kind enum (validated separately by module tests).
      if (/\/\$\{(kind|action|command)\}$/.test(rawPath)) continue;
      const idx = match.index ?? 0;
      const line = content.slice(0, idx).split("\n").length;
      calls.push({
        file: rel,
        line,
        kind: "fetch",
        method: inferFetchMethod(content, idx),
        rawPath,
        normalizedPath: normalizeSamplePath(rawPath),
      });
    }

    const actionRe = /\baction\s*=\s*["'`](\/api\/[^"'`]+)["'`]/g;
    for (const match of content.matchAll(actionRe)) {
      const rawPath = match[1]!;
      const idx = match.index ?? 0;
      const line = content.slice(0, idx).split("\n").length;
      calls.push({
        file: rel,
        line,
        kind: "form-action",
        method: inferFormMethod(content, idx),
        rawPath,
        normalizedPath: normalizeSamplePath(rawPath),
      });
    }

    const hrefRe = /\bhref\s*=\s*["'`](\/api\/[^"'`]+)["'`]/g;
    for (const match of content.matchAll(hrefRe)) {
      const rawPath = match[1]!;
      const idx = match.index ?? 0;
      const line = content.slice(0, idx).split("\n").length;
      calls.push({
        file: rel,
        line,
        kind: "anchor-href",
        method: "GET",
        rawPath,
        normalizedPath: normalizeSamplePath(rawPath),
      });
    }
  }

  return calls;
}

async function discoverNextApiRoutes(): Promise<RouteEntry[]> {
  const apiDir = join(WEB_SRC_DIR, "app", "api");
  let files: string[] = [];
  try {
    files = await walkFiles(apiDir);
  } catch {
    return [];
  }
  const appRoot = join(WEB_SRC_DIR, "app");
  const nextRoutes: RouteEntry[] = [];
  for (const file of files) {
    if (!/\/route\.tsx?$/.test(file)) continue;
    const rel = relative(appRoot, file)
      .replace(/\\/g, "/")
      .replace(/\/route\.tsx?$/, "")
      .replace(/\[\.\.\.([^\]]+)\]/g, "*")
      .replace(/\[([^\]]+)\]/g, ":$1");
    const routePath = `/${rel}`;
    const content = await readFile(file, "utf8");
    const methodRe = /\bexport\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE|HEAD)\b/g;
    for (const match of content.matchAll(methodRe)) {
      const method = match[1]!.toUpperCase();
      nextRoutes.push({
        method,
        path: routePath,
        regex: routePathToRegex(routePath),
      });
    }
  }
  return nextRoutes;
}

describe("Web <-> API route & contract parity", () => {
  let mediaDir = "";
  let dbHandle: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
  let app: ReturnType<typeof createApiApp>;
  let routes: RouteEntry[] = [];

  beforeAll(async () => {
    mediaDir = await mkdtemp(join(tmpdir(), "eca-parity-media-"));
    dbHandle = await createIsolatedTestDatabase("eca_parity_test");
    app = createApiApp({
      dbCtx: dbHandle.ctx,
      mediaDir,
    });

    const apiRoutes = app.routes
      .filter((r) => r.method !== "ALL")
      .map((r) => ({
        method: r.method.toUpperCase(),
        path: r.path,
        regex: routePathToRegex(r.path),
      }));
    const nextRoutes = await discoverNextApiRoutes();
    routes = [...apiRoutes, ...nextRoutes];
  });

  afterAll(async () => {
    await dbHandle?.cleanup();
    if (mediaDir) {
      await rm(mediaDir, { recursive: true, force: true });
    }
  });

  function hasRoute(method: string, path: string): boolean {
    return routes.some(
      (r) => (r.method === method || r.method === "USE") && r.regex.test(path),
    );
  }

  test("every literal /api/... call in apps/web/src matches a mounted apps/api route", async () => {
    const calls = await discoverWebApiCalls();
    expect(calls.length).toBeGreaterThan(20);

    const missing = calls.filter((c) => !hasRoute(c.method, c.normalizedPath));
    if (missing.length > 0) {
      const report = missing
        .map((m) => `  [${m.kind}] ${m.method} ${m.normalizedPath}  <- ${m.file}:${m.line} (${m.rawPath})`)
        .join("\n");
      throw new Error(`Found ${missing.length} web -> api route mismatch(es):\n${report}`);
    }
  });

  test("no legacy raw <form action=\"/api/...\"> submissions bypass JSON API handlers", async () => {
    const calls = await discoverWebApiCalls();
    const rawForms = calls.filter((c) => c.kind === "form-action");
    if (rawForms.length > 0) {
      const report = rawForms
        .map((f) => `  [form-action] ${f.method} ${f.rawPath}  <- ${f.file}:${f.line}`)
        .join("\n");
      throw new Error(
        `Found ${rawForms.length} raw <form action="/api/..."> submission(s) that bypass JSON client handlers:\n${report}`,
      );
    }
  });

  test("read-only GET endpoints across all 7 modules return 200 JSON", async () => {
    const endpoints: Array<{ path: string; expectedKey?: string }> = [
      { path: "/api/health", expectedKey: "status" },
      { path: "/api/control-plane/health", expectedKey: "workers" },
      { path: "/api/control-plane/jobs", expectedKey: "jobs" },
      { path: "/api/browser-settings" },
      { path: "/api/stores", expectedKey: "items" },
      { path: "/api/stores/publish-quotas" },
      { path: "/api/collection/connections" },
      { path: "/api/collection/batches" },
      { path: "/api/collection/shared-products" },
      { path: "/api/collection/duplicate-hints" },
      { path: "/api/collection/operations" },
      { path: "/api/selection/forwarders" },
      { path: "/api/selection/product-selections" },
      { path: "/api/selection/selected-supplier-product-ids" },
      { path: "/api/selection/auto/keywords" },
      { path: "/api/selection/auto/runs" },
      { path: "/api/selection/auto/candidates" },
      { path: "/api/publishing/platform-drafts" },
      { path: "/api/publishing/platform-products" },
      { path: "/api/publishing/pad-library" },
      { path: "/api/publishing/target-stores" },
      { path: "/api/publishing/publication-tasks" },
      { path: "/api/publishing/publication-history" },
      { path: "/api/publishing/operations" },
      { path: "/api/logistics/settings" },
      { path: "/api/logistics/connections" },
      { path: "/api/logistics/sync-runs" },
      { path: "/api/logistics/inbound-exports" },
      { path: "/api/logistics/refresh-runs" },
      { path: "/api/logistics/bind-runs" },
      { path: "/api/maintenance/cn46-backfills" },
      { path: "/api/settlement/imports" },
      { path: "/api/settlement/order-sync-statuses" },
      { path: "/api/settlement/order-sync-runs" },
      { path: "/api/settlement/returns" },
      { path: "/api/settlement/order-profits" },
      { path: "/api/marketing/overview", expectedKey: "kpis" },
      { path: "/api/marketing/proposals", expectedKey: "items" },
    ];

    const failures: string[] = [];
    for (const ep of endpoints) {
      const res = await app.request(ep.path, { method: "GET" });
      if (res.status !== 200) {
        const body = await res.text();
        failures.push(`GET ${ep.path} -> ${res.status}: ${body.slice(0, 160)}`);
        continue;
      }
      const json = (await res.json()) as Record<string, unknown>;
      if (ep.expectedKey && !(ep.expectedKey in json)) {
        failures.push(`GET ${ep.path} missing key "${ep.expectedKey}" (keys: ${Object.keys(json).join(", ")})`);
      }
    }

    expect(failures, failures.join("\n")).toEqual([]);
  });
});
