import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import type { StoreAdapter } from "../src/store-browser.js";
import { createStoreService } from "../src/service.js";
import { createZiniaoStoreAdapter } from "../src/ziniao-browser.js";
import { StoreRequestError } from "../src/stores.js";

const resources: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("store service", () => {
  test("owns two SHEIN stores and opens each with its own persistent profile", async () => {
    const adapter: StoreAdapter = {
      connect: vi.fn(async () => "connected" as const),
      openPublishingPage: vi.fn(async () => ({ verified: true })),
    };
    const baseUrl = await startService(adapter);
    const stores = await Promise.all(["GS10001", "GS10002"].map(async (platformStoreId) => {
      const response = await request(baseUrl, "/v1/stores", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": platformStoreId },
        body: JSON.stringify({ name: `女鞋-${platformStoreId}`, platform: "shein-us-marketplace", platformStoreId }),
      });
      expect(response.status).toBe(201);
      return await response.json() as { storeId: string };
    }));

    const connected = await Promise.all(stores.map(({ storeId }) =>
      request(baseUrl, `/v1/stores/${storeId}/connect`, { method: "POST" }),
    ));

    expect(connected.every((response) => response.status === 200)).toBe(true);
    expect(adapter.connect).toHaveBeenCalledWith(expect.objectContaining({
      storeId: stores[0]!.storeId,
      platformStoreId: "GS10001",
      profileDirectory: expect.stringContaining("/profiles/shein-us-marketplace-GS10001"),
    }));
    expect(adapter.connect).toHaveBeenCalledWith(expect.objectContaining({
      storeId: stores[1]!.storeId,
      platformStoreId: "GS10002",
      profileDirectory: expect.stringContaining("/profiles/shein-us-marketplace-GS10002"),
    }));
  });

  test("stores one unique proxy per store and passes it to CloakBrowser actions", async () => {
    const cloak = adapter();
    const baseUrl = await startService(cloak);
    const first = await request(baseUrl, "/v1/stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "proxy-store-1" },
      body: JSON.stringify({
        name: "女鞋一店",
        platform: "shein-us-marketplace",
        platformStoreId: "GS-PROXY-1",
        proxyUrl: "http://127.0.0.1:7901",
      }),
    });
    expect(first.status).toBe(201);
    const { storeId } = await first.json() as { storeId: string };

    await request(baseUrl, `/v1/stores/${storeId}/connect`, { method: "POST" });
    expect(cloak.connect).toHaveBeenCalledWith(expect.objectContaining({
      storeId,
      proxyUrl: "http://127.0.0.1:7901",
    }));
    expect(await (await request(baseUrl, "/v1/stores")).json()).toMatchObject({
      items: [expect.objectContaining({ storeId, proxyUrl: "http://127.0.0.1:7901" })],
    });

    const updated = await request(baseUrl, `/v1/stores/${storeId}/proxy`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ proxyUrl: "socks5://127.0.0.1:7902" }),
    });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toEqual({ storeId, proxyUrl: "socks5://127.0.0.1:7902" });

    const invalid = await request(baseUrl, `/v1/stores/${storeId}/proxy`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ proxyUrl: "ftp://127.0.0.1:7903" }),
    });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ code: "invalid_store_proxy" });

    const duplicate = await request(baseUrl, "/v1/stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "proxy-store-2" },
      body: JSON.stringify({
        name: "女鞋二店",
        platform: "shein-us-marketplace",
        platformStoreId: "GS-PROXY-2",
        proxyUrl: "socks5://127.0.0.1:7902",
      }),
    });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ code: "store_proxy_already_bound" });
  });

  test("keeps CloakBrowser as the default and switches globally after every store is bound", async () => {
    const cloak = adapter();
    const ziniao = adapter({ externalStores: [
      { externalStoreId: "zn-1", name: "紫鸟女鞋一店" },
      { externalStoreId: "zn-2", name: "紫鸟女鞋二店" },
    ] });
    const baseUrl = await startService(cloak, ziniao);
    const stores = await Promise.all(([
      ["GS10001", "女鞋一店"],
      ["GS10002", "女鞋二店"],
    ] as const).map(async ([platformStoreId, name]) => {
      const response = await request(baseUrl, "/v1/stores", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": platformStoreId },
        body: JSON.stringify({ name, platform: "shein-us-marketplace", platformStoreId }),
      });
      return await response.json() as { storeId: string };
    }));

    expect(await (await request(baseUrl, "/v1/browser-settings")).json()).toMatchObject({
      activeProvider: "cloak",
      availableProviders: ["cloak", "ziniao"],
    });
    expect(await (await request(baseUrl, "/v1/browser-providers/ziniao/stores")).json()).toEqual({
      items: [
        { externalStoreId: "zn-1", name: "紫鸟女鞋一店" },
        { externalStoreId: "zn-2", name: "紫鸟女鞋二店" },
      ],
    });

    const premature = await request(baseUrl, "/v1/browser-settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ activeProvider: "ziniao" }),
    });
    expect(premature.status).toBe(409);
    expect(await premature.json()).toMatchObject({ code: "browser_binding_required" });

    for (let index = 0; index < stores.length; index += 1) {
      const response = await request(
        baseUrl,
        `/v1/stores/${stores[index]!.storeId}/browser-bindings/ziniao`,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ externalStoreId: `zn-${index + 1}` }),
        },
      );
      expect(response.status).toBe(200);
    }
    const switched = await request(baseUrl, "/v1/browser-settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ activeProvider: "ziniao" }),
    });
    expect(await switched.json()).toMatchObject({ activeProvider: "ziniao" });

    await request(baseUrl, `/v1/stores/${stores[0]!.storeId}/connect`, { method: "POST" });
    expect(ziniao.connect).toHaveBeenCalledWith(expect.objectContaining({
      externalStoreId: "zn-1",
      externalStoreName: "紫鸟女鞋一店",
    }));
    expect(cloak.connect).not.toHaveBeenCalled();

    const listed = await request(baseUrl, "/v1/stores");
    expect(await listed.json()).toMatchObject({ items: expect.arrayContaining([
      expect.objectContaining({ browserBindings: {
        ziniao: expect.objectContaining({ externalStoreId: "zn-2", externalStoreName: "紫鸟女鞋二店" }),
      } }),
      expect.objectContaining({ browserBindings: {
        ziniao: expect.objectContaining({ externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店" }),
      } }),
    ]) });

    const switchedBack = await request(baseUrl, "/v1/browser-settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ activeProvider: "cloak" }),
    });
    expect(await switchedBack.json()).toMatchObject({ activeProvider: "cloak" });
    await request(baseUrl, `/v1/stores/${stores[0]!.storeId}/connect`, { method: "POST" });
    expect(cloak.connect).toHaveBeenCalledOnce();
    expect((await (await request(baseUrl, "/v1/stores")).json() as {
      items: Array<{ browserBindings: Record<string, unknown> }>;
    }).items.every((item) => Boolean(item.browserBindings.ziniao))).toBe(true);
  });

  test("does not allow one Ziniao store to be bound to two target stores", async () => {
    const baseUrl = await startService(adapter(), adapter({
      externalStores: [{ externalStoreId: "zn-1", name: "紫鸟女鞋店" }],
    }));
    const storeIds: string[] = [];
    for (const platformStoreId of ["GS10001", "GS10002"]) {
      const response = await request(baseUrl, "/v1/stores", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": platformStoreId },
        body: JSON.stringify({ name: platformStoreId, platform: "shein-us-marketplace", platformStoreId }),
      });
      storeIds.push((await response.json() as { storeId: string }).storeId);
    }
    expect((await request(baseUrl, `/v1/stores/${storeIds[0]}/browser-bindings/ziniao`, {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ externalStoreId: "zn-1" }),
    })).status).toBe(200);
    const duplicate = await request(baseUrl, `/v1/stores/${storeIds[1]}/browser-bindings/ziniao`, {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ externalStoreId: "zn-1" }),
    });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ code: "browser_store_already_bound" });
  });

  test("waits for an active browser action before changing provider settings", async () => {
    let release!: () => void;
    const active = new Promise<void>((resolve) => { release = resolve; });
    const cloak = adapter();
    cloak.connect = vi.fn(async () => { await active; return "connected" as const; });
    const baseUrl = await startService(cloak);
    const created = await request(baseUrl, "/v1/stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "wait-store" },
      body: JSON.stringify({ name: "女鞋店", platform: "shein-us-marketplace", platformStoreId: "GS10001" }),
    });
    const { storeId } = await created.json() as { storeId: string };
    const connecting = request(baseUrl, `/v1/stores/${storeId}/connect`, { method: "POST" });
    await vi.waitFor(() => expect(cloak.connect).toHaveBeenCalled());
    let switched = false;
    const switching = request(baseUrl, "/v1/browser-settings", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ activeProvider: "cloak" }),
    }).then((response) => { switched = true; return response; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(switched).toBe(false);
    release();
    await expect(switching).resolves.toMatchObject({ status: 200 });
    await connecting;
  });

  test("reports another store's session as an identity mismatch, not a login problem", async () => {
    const cloak = adapter();
    cloak.connect = vi.fn(async () => "store_mismatch" as const);
    const baseUrl = await startService(cloak);
    const created = await request(baseUrl, "/v1/stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "GS10999" },
      body: JSON.stringify({ name: "女鞋-999", platform: "shein-us-marketplace", platformStoreId: "GS10999" }),
    });
    const { storeId } = await created.json() as { storeId: string };

    const connected = await request(baseUrl, `/v1/stores/${storeId}/connect`, { method: "POST" });
    expect(connected.status).toBe(409);
    expect(await connected.json()).toMatchObject({ code: "store_identity_mismatch", retryable: false });
    expect((await (await request(baseUrl, "/v1/stores")).json() as {
      items: Array<{ storeId: string; connectionStatus: string }>;
    }).items.find((store) => store.storeId === storeId)?.connectionStatus).toBe("needs_login");
  });

  test("mirrors a connection result reported by the publishing service", async () => {
    const baseUrl = await startService(adapter());
    const created = await request(baseUrl, "/v1/stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "GS10005" },
      body: JSON.stringify({
        name: "女鞋-005",
        platform: "shein-us-marketplace",
        platformStoreId: "GS10005",
      }),
    });
    expect(created.status).toBe(201);
    const { storeId } = await created.json() as { storeId: string };

    const updated = await request(baseUrl, `/v1/stores/${storeId}/connection-status`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "connected" }),
    });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toEqual({ storeId, status: "connected" });

    const listed = await request(baseUrl, "/v1/stores");
    const { items } = await listed.json() as {
      items: Array<{ storeId: string; connectionStatus: string }>;
    };
    expect(items.find((store) => store.storeId === storeId)?.connectionStatus).toBe("connected");
  });

  test("marks a connected store as needing login when a publication step loses its session", async () => {
    const cloak = {
      ...adapter(),
      runPublicationStep: vi.fn(async () => ({
        state: "connection_required" as const,
        verified: false as const,
        reason: "The SHEIN store session needs login.",
      })),
    };
    const baseUrl = await startService(cloak);
    const created = await request(baseUrl, "/v1/stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "lost-login" },
      body: JSON.stringify({
        name: "女鞋-失效店", platform: "shein-us-marketplace", platformStoreId: "GS10006",
      }),
    });
    const { storeId } = await created.json() as { storeId: string };
    expect((await request(baseUrl, `/v1/stores/${storeId}/connect`, { method: "POST" })).status).toBe(200);

    const step = await request(baseUrl, `/v1/stores/${storeId}/publication-steps/editor_binding`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        attemptId: "attempt-login",
        revisionId: "revision-login",
        productCode: "PRODUCT-LOGIN",
        categoryId: "2859",
        content: {},
        submissionMode: "manual",
      }),
    });
    expect(await step.json()).toMatchObject({
      state: "connection_required",
      reason: "The SHEIN store session needs login.",
    });

    const listed = await request(baseUrl, "/v1/stores");
    const { items } = await listed.json() as {
      items: Array<{ storeId: string; connectionStatus: string }>;
    };
    expect(items.find((store) => store.storeId === storeId)?.connectionStatus).toBe("needs_login");
  });

  test("rejects an unsupported connection status and an unknown store", async () => {
    const baseUrl = await startService(adapter());
    const created = await request(baseUrl, "/v1/stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "GS10006" },
      body: JSON.stringify({
        name: "女鞋-006",
        platform: "shein-us-marketplace",
        platformStoreId: "GS10006",
      }),
    });
    const { storeId } = await created.json() as { storeId: string };

    const unsupported = await request(baseUrl, `/v1/stores/${storeId}/connection-status`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "publishing" }),
    });
    expect(unsupported.status).toBe(422);

    const unknown = await request(baseUrl, "/v1/stores/missing-store/connection-status", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "connected" }),
    });
    expect(unknown.status).toBe(404);
  });

  test("returns the complete browser execution identity from a publication step", async () => {
    const cloak = adapter();
    const runPublicationStep = vi.fn(async (input: Record<string, unknown>) => ({
      state: "verified" as const,
      verified: true as const,
      binding: {
        externalStoreId: String(input.externalStoreId),
        platformStoreId: String(input.platformStoreId),
        targetId: "target-A",
        revisionId: String(input.revisionId),
        productCode: String(input.productCode),
      },
    }));
    Object.assign(cloak, { runPublicationStep });
    const baseUrl = await startService(cloak);
    const created = await request(baseUrl, "/v1/stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "step-store" },
      body: JSON.stringify({
        name: "女鞋步骤店", platform: "shein-us-marketplace", platformStoreId: "GS10007",
      }),
    });
    const { storeId } = await created.json() as { storeId: string };

    const response = await request(baseUrl, `/v1/stores/${storeId}/publication-steps/editor_binding`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        attemptId: "attempt-1",
        revisionId: "revision-1",
        productCode: "PRODUCT-1",
        categoryId: "2859",
        content: {},
        submissionMode: "manual",
      }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      state: "verified",
      identity: {
        storeId,
        attemptId: "attempt-1",
        step: "editor_binding",
        externalStoreId: storeId,
        platformStoreId: "GS10007",
        targetId: "target-A",
        revisionId: "revision-1",
        productCode: "PRODUCT-1",
      },
    });
    expect(runPublicationStep).toHaveBeenCalledWith(expect.objectContaining({
      storeId,
      attemptId: "attempt-1",
      step: "editor_binding",
      revisionId: "revision-1",
      productCode: "PRODUCT-1",
    }));
  });

  test("rejects a verified publication step with a different execution identity", async () => {
    const cloak = adapter();
    Object.assign(cloak, {
      runPublicationStep: vi.fn(async () => ({
        state: "verified" as const,
        verified: true as const,
        identity: {
          storeId: "other-store",
          attemptId: "attempt-1",
          step: "editor_binding" as const,
          externalStoreId: "other-external-store",
          platformStoreId: "GS10008",
          targetId: "target-B",
          revisionId: "other-revision",
          productCode: "PRODUCT-1",
        },
      })),
    });
    const baseUrl = await startService(cloak);
    const created = await request(baseUrl, "/v1/stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "identity-result" },
      body: JSON.stringify({
        name: "身份结果店", platform: "shein-us-marketplace", platformStoreId: "GS10008",
      }),
    });
    const { storeId } = await created.json() as { storeId: string };

    const response = await request(baseUrl, `/v1/stores/${storeId}/publication-steps/editor_binding`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        attemptId: "attempt-1",
        revisionId: "revision-1",
        productCode: "PRODUCT-1",
        categoryId: "2859",
        content: {},
        submissionMode: "manual",
      }),
    });

    expect(await response.json()).toMatchObject({
      state: "identity_mismatch",
      verified: false,
      identity: {
        storeId,
        externalStoreId: storeId,
        targetId: "target-B",
        revisionId: "revision-1",
      },
      expectedIdentity: {
        storeId,
        externalStoreId: storeId,
        targetId: "target-B",
        revisionId: "revision-1",
      },
      observedIdentity: {
        storeId: "other-store",
        externalStoreId: "other-external-store",
        targetId: "target-B",
        revisionId: "other-revision",
      },
    });
  });

  test("expires an upload challenge through HTTP so another store can upload", async () => {
    let now = new Date("2026-09-14T10:00:00.000Z");
    const editorIdentities = new Map<string, { revisionId: string; productCode: string }>();
    let uploadCount = 0;
    const commandCalls: string[][] = [];
    const run = vi.fn(async (args: string[]) => {
      commandCalls.push(args);
      if (args[0] === "store" && args[1] === "list") {
        return { ok: true, data: [
          { id: "zn-1", name: "紫鸟一店" },
          { id: "zn-2", name: "紫鸟二店" },
        ] };
      }
      if (args[0] === "store") return { ok: true, data: { reused: false } };
      const externalStoreId = args[args.indexOf("--store-id") + 1] ?? "";
      const targetId = externalStoreId === "zn-1" ? "target-A" : "target-B";
      if (args[1] === "upload") {
        uploadCount += 1;
        return uploadCount === 1
          ? { ok: true, data: {
            confirmationRequired: true,
            confirmationToken: "secret-old-token",
            confirmationMessage: "确认店铺一上传",
          } }
          : { ok: true, data: { confirmationRequired: false, attached: true } };
      }
      const script = String(args[args.indexOf("--script") + 1] ?? "");
      if (script.includes("bodyText: document.body")) {
        const platformStoreId = externalStoreId === "zn-1" ? "GS10011" : "GS10012";
        return pageResponse({
          url: "https://sellerhub.shein.com/#/spmp/commoditiesInfo?id=1",
          bodyText: `${platformStoreId} 已选分类 女士单鞋`,
          ...(editorIdentities.get(externalStoreId) ?? { revisionId: "", productCode: "" }),
        }, targetId);
      }
      if (script.includes("dataset.commerceAssistantRevisionId =")) {
        const revision = /commerceAssistantRevisionId = "([^"]*)"/.exec(script)?.[1] ?? "";
        const productCode = /commerceAssistantProductCode = "([^"]*)"/.exec(script)?.[1] ?? "";
        editorIdentities.set(externalStoreId, { revisionId: revision, productCode });
        return pageResponse({ marked: true }, targetId);
      }
      if (script.includes("commerceAssistantRevisionId")) {
        return pageResponse(editorIdentities.get(externalStoreId) ?? {
          revisionId: "", productCode: "",
        }, targetId);
      }
      if (script.includes("hasAttributeForm")) {
        return pageResponse({ ok: true, hasAttributeForm: true }, targetId);
      }
      if (script.includes("location.href")) {
        const platformStoreId = externalStoreId === "zn-1" ? "GS10011" : "GS10012";
        return pageResponse({
          url: "https://sellerhub.shein.com/#/spmp/commoditiesInfo?id=1",
          bodyText: `${platformStoreId} 已选分类 女士单鞋`,
        }, targetId);
      }
      if (script.includes("data-commerce-assistant-tab")) {
        return pageResponse({ found: true, active: true }, targetId);
      }
      // 媒体表必须按颜色身份可读：上传前先定位行，再回读槽位数量。
      if (script.includes("#media_info")) {
        return pageResponse({
          state: "read",
          rows: [{ color: "米白色", counts: [0, 0, 0, 1, 1] }],
        }, targetId);
      }
      if (script.includes("attachedMedia")) return pageResponse({ attachedMedia: [] }, targetId);
      return pageResponse({}, targetId);
    });
    const ziniao = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0, now: () => now });
    const baseUrl = await startService(adapter(), ziniao);
    const stores: string[] = [];
    for (const [index, platformStoreId] of ["GS10011", "GS10012"].entries()) {
      const created = await request(baseUrl, "/v1/stores", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": `expiry-${index}` },
        body: JSON.stringify({ name: `店铺-${index}`, platform: "shein-us-marketplace", platformStoreId }),
      });
      const { storeId } = await created.json() as { storeId: string };
      stores.push(storeId);
      await request(baseUrl, `/v1/stores/${storeId}/browser-bindings/ziniao`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ externalStoreId: `zn-${index + 1}` }),
      });
    }
    await request(baseUrl, "/v1/browser-settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ activeProvider: "ziniao" }),
    });
    const stepBody = (index: number) => ({
      attemptId: `attempt-${index}`,
      revisionId: `revision-${index}`,
      productCode: `PRODUCT-${index}`,
      categoryId: "2859",
      content: {
        variantAxes: [{
          axisCode: "color",
          values: [{ valueId: `color-${index}`, sourceLabel: "米白色" }],
        }],
        media: [{ assetRef: `/data/product-${index}.jpg`, colorValueId: `color-${index}`, sourceRole: "sku" }],
      },
      submissionMode: "manual",
    });
    for (const index of [0, 1]) {
      const bound = await request(
        baseUrl,
        `/v1/stores/${stores[index]}/publication-steps/editor_binding`,
        {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify(stepBody(index)),
        },
      );
      expect(bound.status).toBe(200);
    }
    const firstUpload = await request(
      baseUrl,
      `/v1/stores/${stores[0]}/publication-steps/media_upload`,
      {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(stepBody(0)),
      },
    );
    const challenge = await firstUpload.json() as {
      state: string; challenge: { challengeId: string; expiresAt: string };
    };
    expect(challenge.state).toBe("authorization_required");

    now = new Date("2026-09-14T10:10:01.000Z");
    const secondUpload = await request(
      baseUrl,
      `/v1/stores/${stores[1]}/publication-steps/media_upload`,
      {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(stepBody(1)),
      },
    );
    // 闸门释放后第二个店铺的上传确实执行了（mock 不模拟页面的裁剪弹窗，
    // 所以这里只断言不再是「尚未实现」的占位缺口）。
    const secondBody = await secondUpload.json() as { state: string; mismatches?: string[] };
    expect(secondBody.state).toBe("mismatch");
    expect(JSON.stringify(secondBody)).not.toContain("slot-order-and-crop-verification-required");
    expect(uploadCount).toBe(2);

    const expired = await request(
      baseUrl,
      `/v1/stores/${stores[0]}/browser-authorizations/${challenge.challenge.challengeId}/confirm`,
      { method: "POST" },
    );
    expect(await expired.json()).toMatchObject({ state: "mismatch" });
    expect(commandCalls.some((args) => args.includes("secret-old-token"))).toBe(false);
  });

  test("keeps known execution identity in a public browser error", async () => {
    const cloak = adapter();
    Object.assign(cloak, {
      runPublicationStep: vi.fn(async () => {
        throw new StoreRequestError(
          "store_identity_mismatch",
          "The fixed target changed.",
          409,
          {
            expectedIdentity: { targetId: "target-A" },
            observedIdentity: { targetId: "target-B" },
          },
        );
      }),
    });
    const baseUrl = await startService(cloak);
    const created = await request(baseUrl, "/v1/stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "identity-error" },
      body: JSON.stringify({
        name: "身份错误店", platform: "shein-us-marketplace", platformStoreId: "GS10013",
      }),
    });
    const { storeId } = await created.json() as { storeId: string };
    const response = await request(baseUrl, `/v1/stores/${storeId}/publication-steps/editor_binding`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        attemptId: "attempt-error",
        revisionId: "revision-error",
        productCode: "PRODUCT-ERROR",
        categoryId: "2859",
        content: {},
        submissionMode: "manual",
      }),
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "store_identity_mismatch",
      retryable: false,
      identity: {
        storeId,
        attemptId: "attempt-error",
        step: "editor_binding",
        externalStoreId: storeId,
        platformStoreId: "GS10013",
        revisionId: "revision-error",
        productCode: "PRODUCT-ERROR",
      },
      expectedIdentity: { targetId: "target-A" },
      observedIdentity: { targetId: "target-B" },
    });
  });

  test("executes submission and status sync through the publication-step contract", async () => {
    const submit = vi.fn(async (input: {
      storeId: string; attemptId: string; externalStoreId?: string;
      platformStoreId: string; revisionId?: string; productCode?: string;
    }) => ({
      state: "platform_processing" as const,
      platformProductId: "platform-product-1",
      identity: {
        storeId: input.storeId,
        attemptId: input.attemptId,
        step: "automatic_submission" as const,
        externalStoreId: input.externalStoreId ?? input.storeId,
        platformStoreId: input.platformStoreId,
        targetId: "target-A",
        revisionId: input.revisionId ?? "",
        productCode: input.productCode ?? "",
      },
    }));
    const syncStatus = vi.fn(async (input: {
      storeId: string; attemptId?: string; externalStoreId?: string;
      platformStoreId: string; revisionId?: string; productCode?: string;
    }) => ({
      state: "published" as const,
      platformProductId: "platform-product-1",
      identity: {
        storeId: input.storeId,
        attemptId: input.attemptId ?? "",
        step: "status_sync" as const,
        externalStoreId: input.externalStoreId ?? input.storeId,
        platformStoreId: input.platformStoreId,
        targetId: "target-B",
        revisionId: input.revisionId ?? "",
        productCode: input.productCode ?? "",
      },
    }));
    const cloak = { ...adapter(), submit, syncStatus };
    const baseUrl = await startService(cloak);
    const created = await request(baseUrl, "/v1/stores", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "terminal-steps" },
      body: JSON.stringify({
        name: "终点步骤店", platform: "shein-us-marketplace", platformStoreId: "GS10014",
      }),
    });
    const { storeId } = await created.json() as { storeId: string };
    const body = {
      attemptId: "attempt-1",
      revisionId: "revision-1",
      productCode: "PRODUCT-1",
      categoryId: "2859",
      content: {
        title: { value: "Women boots" },
        skus: [{ enabled: true, storeSku: "BOOT-1" }],
      },
      submissionMode: "automatic",
      platformProductId: "platform-product-1",
      submittedAt: "2026-09-14T10:00:00.000Z",
    };

    const submitted = await request(
      baseUrl,
      `/v1/stores/${storeId}/publication-steps/automatic_submission`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    );
    expect(await submitted.json()).toMatchObject({
      state: "platform_processing",
      platformProductId: "platform-product-1",
      identity: {
        storeId,
        attemptId: "attempt-1",
        step: "automatic_submission",
        targetId: "target-A",
        revisionId: "revision-1",
        productCode: "PRODUCT-1",
      },
    });

    const synced = await request(
      baseUrl,
      `/v1/stores/${storeId}/publication-steps/status_sync`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    );
    expect(await synced.json()).toMatchObject({
      state: "published",
      identity: { storeId, attemptId: "attempt-1", step: "status_sync", targetId: "target-B" },
    });
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({
      attemptId: "attempt-1", revisionId: "revision-1", productCode: "PRODUCT-1",
    }));
    expect(syncStatus).toHaveBeenCalledWith(expect.objectContaining({
      attemptId: "attempt-1", storeSkus: ["BOOT-1"], title: "Women boots",
    }));
  });
});

function adapter(options: { externalStores?: Array<{ externalStoreId: string; name: string }> } = {}): StoreAdapter {
  return {
    connect: vi.fn(async () => "connected" as const),
    openPublishingPage: vi.fn(async () => ({ verified: true })),
    ...(options.externalStores
      ? { listExternalStores: vi.fn(async () => options.externalStores!) }
      : {}),
  };
}

async function startService(adapter: StoreAdapter, ziniao?: StoreAdapter): Promise<string> {
  const dataDir = await mkdtemp(join(tmpdir(), "store-service-"));
  const service = await createStoreService({
    dataDir,
    token: "store-secret",
    adapters: { "shein-us-marketplace": adapter },
    ...(ziniao ? { providerAdapters: {
      ziniao: { "shein-us-marketplace": ziniao },
    } } : {}),
  });
  const baseUrl = await listen(service.server);
  resources.push({
    close: async () => {
      await close(service.server);
      await service.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  });
  return baseUrl;
}

function request(baseUrl: string, path: string, init?: RequestInit) {
  return fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: "Bearer store-secret", ...init?.headers },
  });
}

function pageResponse(value: unknown, targetId: string) {
  return { ok: true, data: { result: JSON.stringify(value), targetId } };
}
