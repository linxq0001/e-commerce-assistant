import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  buildServiceEnvironment,
  isLoopbackUrl,
  isRemoteApiConfigured,
  selectLocalDevCommands,
} from "../scripts/local-environment.mjs";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("modular-monolith local environment", () => {
  test("detects loopback vs remote API URLs", () => {
    const localHost = "127.0.0.1";
    expect(isLoopbackUrl(`http://${localHost}:4000`)).toBe(true);
    expect(isLoopbackUrl("http://localhost:4000")).toBe(true);
    expect(isLoopbackUrl("https://app.ecacloudlocal.dpdns.org")).toBe(false);
    expect(isRemoteApiConfigured({ API_BASE_URL: "https://app.ecacloudlocal.dpdns.org" })).toBe(true);
    expect(isRemoteApiConfigured({ API_BASE_URL: `http://${localHost}:4000` })).toBe(false);
  });

  test("selects api + web by default and local-agent when requested", () => {
    const localHost = "127.0.0.1";
    const defaultCmds = selectLocalDevCommands({ API_BASE_URL: `http://${localHost}:4000` });
    expect(defaultCmds.map((c) => c.name)).toEqual(["api", "web"]);

    const withAgent = selectLocalDevCommands(
      { API_BASE_URL: `http://${localHost}:4000` },
      { includeLocalAgent: true },
    );
    expect(withAgent.map((c) => c.name)).toEqual(["api", "web", "local-agent"]);

    const agentOnly = selectLocalDevCommands(
      { API_BASE_URL: "https://app.ecacloudlocal.dpdns.org" },
      { localAgentOnly: true },
    );
    expect(agentOnly.map((c) => c.name)).toEqual(["local-agent"]);

    const remoteApiCmds = selectLocalDevCommands({
      API_BASE_URL: "https://app.ecacloudlocal.dpdns.org",
    });
    expect(remoteApiCmds.map((c) => c.name)).toEqual(["web"]);
  });

  test("loads .env and normalizes API_BASE_URL without requiring DATABASE_URL for remote API", () => {
    const rootDir = mkdtempSync(join(tmpdir(), "eca-env-test-"));
    tempDirs.push(rootDir);
    writeFileSync(
      join(rootDir, ".env"),
      [
        'API_BASE_URL="https://app.ecacloudlocal.dpdns.org/"',
        'INTERNAL_API_TOKEN="secret-token"',
      ].join("\n"),
      "utf8",
    );

    const env = buildServiceEnvironment({
      rootDirectory: rootDir,
      envOverrides: { DATABASE_URL: "" },
    });
    expect(env.API_BASE_URL).toBe("https://app.ecacloudlocal.dpdns.org");
    expect(env.INTERNAL_API_TOKEN).toBe("secret-token");
  });
});
