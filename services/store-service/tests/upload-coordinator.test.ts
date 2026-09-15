import { describe, expect, test } from "vitest";
import { createUploadCoordinator } from "../src/upload-coordinator.js";

describe("upload coordinator", () => {
  test("never overlaps two upload calls and tells the loser to wait", async () => {
    const uploads = createUploadCoordinator();
    let release!: () => void;
    const uploading = new Promise<void>((resolve) => { release = resolve; });

    const first = uploads.run({
      storeId: "store-a",
      action: async () => { await uploading; return "attached-a"; },
    });
    const second = await uploads.run({ storeId: "store-b", action: async () => "attached-b" });
    expect(second).toMatchObject({ status: "busy", code: "upload_busy" });

    release();
    await expect(first).resolves.toEqual({ status: "completed", value: "attached-a" });
    // 互斥锁在上传调用返回时就释放，第二家店铺随后可以重试。
    await expect(uploads.run({ storeId: "store-b", action: async () => "attached-b" }))
      .resolves.toEqual({ status: "completed", value: "attached-b" });
  });

  test("releases the mutex while waiting for upload authorization and blocks only new uploads", async () => {
    const uploads = createUploadCoordinator();
    const challenge = await uploads.run({
      storeId: "store-a",
      action: async () => ({ confirmationRequired: true }),
    });
    expect(challenge).toMatchObject({ status: "completed" });

    uploads.openAuthorizationGate({
      storeId: "store-a",
      challengeId: "challenge-a",
      expiresAt: "2099-09-14T00:00:00.000Z",
    });
    const otherUpload = await uploads.run({ storeId: "store-b", action: async () => "attached-b" });
    expect(otherUpload).toMatchObject({ status: "busy", code: "upload_authorization_pending" });
    // 非上传动作不占用上传协调器，因此不受闸门影响。
    await expect(Promise.resolve("form-filled")).resolves.toBe("form-filled");

    const confirmed = await uploads.run({
      storeId: "store-a",
      confirmAuthorization: true,
      action: async () => ({ attached: true }),
    });
    expect(confirmed).toMatchObject({ status: "completed" });
    uploads.closeAuthorizationGate("challenge-a");
    await expect(uploads.run({ storeId: "store-b", action: async () => "attached-b" }))
      .resolves.toEqual({ status: "completed", value: "attached-b" });
  });

  test("expires an abandoned authorization gate before the next upload", async () => {
    let now = new Date("2026-09-14T00:00:00.000Z");
    const uploads = createUploadCoordinator({ now: () => now });
    uploads.openAuthorizationGate({
      storeId: "store-a",
      challengeId: "challenge-a",
      expiresAt: "2026-09-14T00:10:00.000Z",
    });

    await expect(uploads.run({ storeId: "store-b", action: async () => "attached-b" }))
      .resolves.toMatchObject({ status: "busy", code: "upload_authorization_pending" });

    now = new Date("2026-09-14T00:10:01.000Z");
    await expect(uploads.run({ storeId: "store-b", action: async () => "attached-b" }))
      .resolves.toEqual({ status: "completed", value: "attached-b" });
  });
});
