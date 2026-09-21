import { beforeEach, describe, expect, test, vi } from "vitest";

const selectionServiceFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/selection-service-client", () => ({ selectionServiceFetch }));

import { GET as listForwarders, POST as createForwarder } from "../../src/app/api/selection/forwarders/route.js";
import { POST as updateForwarder } from "../../src/app/api/selection/forwarders/[forwarderId]/route.js";
import { POST as setPrimaryForwarder } from "../../src/app/api/selection/forwarders/[forwarderId]/primary/route.js";

beforeEach(() => {
  selectionServiceFetch.mockReset();
});

function form(...pairs: Array<[string, string]>): FormData {
  const data = new FormData();
  for (const [name, value] of pairs) data.set(name, value);
  return data;
}

describe("forwarder web route handlers", () => {
  test("proxies the directory as JSON", async () => {
    selectionServiceFetch.mockResolvedValue(new Response(JSON.stringify({ items: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));

    const response = await listForwarders();

    expect(response.status).toBe(200);
    expect(selectionServiceFetch).toHaveBeenCalledWith("/v1/forwarders");
  });

  test("maps the create form to a create request and redirects with a notice", async () => {
    selectionServiceFetch.mockResolvedValue(new Response("{}", { status: 201 }));

    const response = await createForwarder(new Request("http://web.local/api/selection/forwarders", {
      method: "POST",
      body: form(
        ["name", "林小姐"],
        ["internationalFreightCnyPerKg", "118"],
        ["packingFeeCny", "5"],
        ["operationFeeCny", "2"],
        ["lastMileFeeCny", "45"],
      ),
    }));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("http://web.local/forwarders?notice=%E8%B4%A7%E4%BB%A3%E6%8A%A5%E4%BB%B7%E5%B7%B2%E5%88%9B%E5%BB%BA%E3%80%82");
    expect(selectionServiceFetch).toHaveBeenCalledWith("/v1/forwarders", expect.objectContaining({ method: "POST" }));
    const [, init] = selectionServiceFetch.mock.calls[0]!;
    expect(JSON.parse(String(init.body))).toEqual({
      name: "林小姐",
      internationalFreightCnyPerKg: 118,
      packingFeeCny: 5,
      operationFeeCny: 2,
      lastMileFeeCny: 45,
    });
  });

  test("maps an edit form without the enabled checkbox to a disable request", async () => {
    selectionServiceFetch.mockResolvedValue(new Response("{}", { status: 200 }));

    const response = await updateForwarder(new Request("http://web.local/api/selection/forwarders/forwarder-b", {
      method: "POST",
      body: form(
        ["enabledPresent", "1"],
        ["name", "林小姐"],
        ["internationalFreightCnyPerKg", "118"],
        ["packingFeeCny", "5"],
        ["operationFeeCny", "2"],
        ["lastMileFeeCny", "45"],
      ),
    }), { params: Promise.resolve({ forwarderId: "forwarder-b" }) });

    expect(response.status).toBe(303);
    expect(selectionServiceFetch).toHaveBeenCalledWith("/v1/forwarders/forwarder-b", expect.objectContaining({ method: "PATCH" }));
    const [, init] = selectionServiceFetch.mock.calls[0]!;
    expect(JSON.parse(String(init.body))).toMatchObject({ enabled: false });
  });

  test("keeps an enabled forwarder enabled when the checkbox stays checked", async () => {
    selectionServiceFetch.mockResolvedValue(new Response("{}", { status: 200 }));

    await updateForwarder(new Request("http://web.local/api/selection/forwarders/forwarder-b", {
      method: "POST",
      body: form(
        ["enabledPresent", "1"],
        ["enabled", "true"],
        ["name", "林小姐"],
        ["internationalFreightCnyPerKg", "118"],
        ["packingFeeCny", "5"],
        ["operationFeeCny", "2"],
        ["lastMileFeeCny", "45"],
      ),
    }), { params: Promise.resolve({ forwarderId: "forwarder-b" }) });

    const [, init] = selectionServiceFetch.mock.calls[0]!;
    expect(JSON.parse(String(init.body))).toMatchObject({ enabled: true });
  });

  test("maps the primary form to the primary-forwarder endpoint", async () => {
    selectionServiceFetch.mockResolvedValue(new Response("{}", { status: 200 }));

    const response = await setPrimaryForwarder(new Request("http://web.local/api/selection/forwarders/forwarder-b/primary", {
      method: "POST",
      body: form(),
    }), { params: Promise.resolve({ forwarderId: "forwarder-b" }) });

    expect(response.status).toBe(303);
    expect(selectionServiceFetch).toHaveBeenCalledWith("/v1/primary-forwarder", expect.objectContaining({ method: "PUT" }));
    const [, init] = selectionServiceFetch.mock.calls[0]!;
    expect(JSON.parse(String(init.body))).toEqual({ forwarderId: "forwarder-b" });
  });
});
