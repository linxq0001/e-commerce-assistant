import { afterEach, describe, expect, test, vi } from "vitest";
import { readServiceConnection, serviceFetch } from "../../src/lib/service-client.js";

describe("shared web service client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  test("normalizes trailing slash and reads API_BASE_URL connection", () => {
    const localHost = "127.0.0.1";
    vi.stubEnv("API_BASE_URL", `http://${localHost}:4999/`);
    vi.stubEnv("INTERNAL_API_TOKEN", "svc-token");

    expect(readServiceConnection({ apiPrefix: "/api/collection" })).toEqual({
      baseUrl: `http://${localHost}:4999/api/collection`,
      token: "svc-token",
    });
  });

  test("attaches bearer token, no-store cache, and default timeout signal", async () => {
    const localHost = "127.0.0.1";
    vi.stubEnv("API_BASE_URL", `http://${localHost}:4100`);
    vi.stubEnv("INTERNAL_API_TOKEN", "svc-token");
    const fetchMock = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    await serviceFetch({ apiPrefix: "/api/collection" }, "/v1/items");

    expect(fetchMock).toHaveBeenCalledWith(
      `http://${localHost}:4100/api/collection/items`,
      expect.objectContaining({
        cache: "no-store",
        headers: expect.objectContaining({
          authorization: "Bearer svc-token",
          "x-internal-token": "svc-token",
        }),
        signal: expect.any(AbortSignal),
      }),
    );
  });
});
