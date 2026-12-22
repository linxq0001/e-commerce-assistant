import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { addAsyncColumnIfMissing, openAsyncServiceDatabase } from "../src/async-database.js";
import { redactSensitiveFields } from "../src/sensitive-fields.js";
import {
  DEFAULT_PINNED_CHROMIUM_VERSION,
  resolvePinnedChromiumVersion,
} from "../src/browser-config.js";
import { resolveServiceHost } from "../src/process.js";

describe("shared service helpers", () => {
  test("redacts sensitive keys without changing ordinary details", () => {
    expect(redactSensitiveFields({ token: "secret", reason: "timeout" })).toEqual({
      token: "[REDACTED]",
      reason: "timeout",
    });
  });

  test("adds a PostgreSQL column only when it is missing", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "pg-col-test-"));
    const database = await openAsyncServiceDatabase(
      { serviceName: "pg-col-test", apiTitle: "PG Column Test" },
      { dataDir },
    );
    try {
      await database.exec("CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY)");
      await addAsyncColumnIfMissing(database, "records", "result", "TEXT NOT NULL DEFAULT 'ok'");
      await addAsyncColumnIfMissing(database, "records", "result", "TEXT NOT NULL DEFAULT 'ok'");
      const columns = await database.query<{ name: string }>(
        `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'records' ORDER BY ordinal_position`,
      );
      expect(columns.map(({ name }) => name)).toEqual(["id", "result"]);
    } finally {
      await database.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  test("resolves pinned chromium version with optional env override", () => {
    expect(resolvePinnedChromiumVersion({})).toBe(DEFAULT_PINNED_CHROMIUM_VERSION);
    expect(resolvePinnedChromiumVersion({ CLOAK_BROWSER_VERSION: "  146.0.1.0  " })).toBe("146.0.1.0");
  });

  test("resolves service host with optional SERVICE_HOST override", () => {
    expect(resolveServiceHost("127.0.0.1", {})).toBe("127.0.0.1");
    expect(resolveServiceHost("127.0.0.1", { SERVICE_HOST: "   " })).toBe("127.0.0.1");
    expect(resolveServiceHost("127.0.0.1", { SERVICE_HOST: "0.0.0.0" })).toBe("0.0.0.0");
  });
});
