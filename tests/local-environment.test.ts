import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  buildServiceEnvironment,
  isLoopbackUrl,
  isRemoteServiceConfigured,
  selectLocalDevCommands,
} from "../scripts/local-environment.mjs";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("local-environment hybrid routing", () => {
  test("isLoopbackUrl identifies loopback hosts vs remote servers", () => {
    expect(isLoopbackUrl("http://127.0.0.1:4102")).toBe(true);
    expect(isLoopbackUrl("http://localhost:4104")).toBe(true);
    expect(isLoopbackUrl("http://[::1]:4104")).toBe(true);
    expect(isLoopbackUrl("https://api.example.com/internal/publishing")).toBe(false);
    expect(isLoopbackUrl("https://43.133.218.253/internal/store")).toBe(false);
  });

  test("buildServiceEnvironment preserves remote URLs/tokens from .env and forces STORE_SERVICE_MODE=local", async () => {
    const dir = await mkdtemp(join(tmpdir(), "local-env-hybrid-"));
    tempDirs.push(dir);
    await writeFile(
      join(dir, ".env"),
      [
        "COLLECTION_SERVICE_DATABASE_URL=\"postgresql://user:pass@127.0.0.1:5432/collection\"",
        "SELECTION_SERVICE_DATABASE_URL=\"postgresql://user:pass@127.0.0.1:5432/selection\"",
        "STORE_SERVICE_DATABASE_URL=\"postgresql://user:pass@127.0.0.1:5432/store\"",
        "SHEIN_OPENAPI_SERVICE_URL=\"https://api.example.com/internal/store\"",
        "PUBLISHING_SERVICE_URL=\"https://api.example.com/internal/publishing\"",
        "PUBLISHING_SERVICE_TOKEN=\"cloud-pub-token\"",
        "SETTLEMENT_SERVICE_URL=\"https://api.example.com/internal/settlement\"",
        "SETTLEMENT_SERVICE_TOKEN=\"cloud-set-token\"",
        "MAINTENANCE_SERVICE_URL=\"https://api.example.com/internal/maintenance\"",
        "MAINTENANCE_SERVICE_TOKEN=\"cloud-mnt-token\"",
        "LOGISTICS_SERVICE_URL=\"https://api.example.com/internal/logistics\"",
        "LOGISTICS_SERVICE_TOKEN=\"cloud-log-token\"",
      ].join("\n"),
    );

    const env = buildServiceEnvironment({
      rootDirectory: dir,
      preserveExistingTokensAndUrls: true,
    });

    expect(env.PUBLISHING_SERVICE_URL).toBe("https://api.example.com/internal/publishing");
    expect(env.PUBLISHING_SERVICE_TOKEN).toBe("cloud-pub-token");
    expect(env.SETTLEMENT_SERVICE_URL).toBe("https://api.example.com/internal/settlement");
    expect(env.SETTLEMENT_SERVICE_TOKEN).toBe("cloud-set-token");
    expect(env.MAINTENANCE_SERVICE_URL).toBe("https://api.example.com/internal/maintenance");
    expect(env.LOGISTICS_SERVICE_URL).toBe("https://api.example.com/internal/logistics");
    expect(env.STORE_SERVICE_MODE).toBe("local");
    expect(isRemoteServiceConfigured(env, "PUBLISHING_SERVICE_URL")).toBe(true);
    expect(isRemoteServiceConfigured(env, "COLLECTION_SERVICE_URL")).toBe(false);
  });

  test("selectLocalDevCommands skips remote HTTP services and keeps local scraper + store", () => {
    const commands = selectLocalDevCommands({
      PUBLISHING_SERVICE_URL: "https://api.example.com/internal/publishing",
      SETTLEMENT_SERVICE_URL: "https://api.example.com/internal/settlement",
      MAINTENANCE_SERVICE_URL: "https://api.example.com/internal/maintenance",
      LOGISTICS_SERVICE_URL: "https://api.example.com/internal/logistics",
    });

    expect(commands.map((item) => item.name)).toEqual([
      "collection-service",
      "collection-service:worker",
      "selection-service",
      "selection-service:worker",
      "store-service",
      "web",
    ]);
  });

  test("selectLocalDevCommands with localScraperOnly returns only collection-service and store-service", () => {
    const commands = selectLocalDevCommands({}, { localScraperOnly: true });

    expect(commands.map((item) => item.name)).toEqual([
      "collection-service",
      "collection-service:worker",
      "store-service",
    ]);
  });
});
