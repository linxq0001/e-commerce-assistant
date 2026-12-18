import { afterEach, describe, expect, test, vi } from "vitest";
import { readServiceConnection, serviceFetch } from "../../src/lib/service-client.js";

describe("shared web service client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  test("normalizes trailing slash and reads env connection", () => {
    vi.stubEnv("TEST_SVC_URL", "http://127.0.0.1:4999/");
    vi.stubEnv("TEST_SVC_TOKEN", "svc-token");

    expect(readServiceConnection({
      urlEnv: "TEST_SVC_URL",
      tokenEnv: "TEST_SVC_TOKEN",
      defaultUrl: "http://127.0.0.1:4100",
    })).toEqual({
      baseUrl: "http://127.0.0.1:4999",
      token: "svc-token",
    });
  });

  test("attaches bearer token, no-store cache, and default timeout signal", async () => {
    vi.stubEnv("TEST_SVC_TOKEN", "svc-token");
    const fetchMock = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    await serviceFetch(
      { urlEnv: "TEST_SVC_URL", tokenEnv: "TEST_SVC_TOKEN", defaultUrl: "http://127.0.0.1:4100" },
      "/v1/items",
    );

    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:4100/v1/items",
      expect.objectContaining({
        cache: "no-store",
        headers: expect.objectContaining({
          authorization: "Bearer svc-token",
        }),
        signal: expect.any(AbortSignal),
      }),
    );
  });
});
