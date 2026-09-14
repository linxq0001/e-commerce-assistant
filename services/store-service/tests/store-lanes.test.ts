import { describe, expect, test } from "vitest";
import { createStoreLaneQueue } from "../src/store-lanes.js";

describe("store lane queue", () => {
  test("runs one store's browser actions in arrival order", async () => {
    const lanes = createStoreLaneQueue({ pollIntervalMs: 1 });
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstMayFinish = new Promise<void>((resolve) => { releaseFirst = resolve; });

    const first = lanes.run("store-a", async () => {
      order.push("first:start");
      await firstMayFinish;
      order.push("first:end");
    });
    const second = lanes.run("store-a", async () => {
      order.push("second:start");
    });
    const third = lanes.run("store-a", async () => {
      order.push("third:start");
    });

    await new Promise((resolve) => setTimeout(resolve, 10));
    // 第二个动作在第一个动作结束前不得开始。
    expect(order).toEqual(["first:start"]);
    releaseFirst();
    await Promise.all([first, second, third]);
    expect(order).toEqual(["first:start", "first:end", "second:start", "third:start"]);
  });

  test("runs two stores at the same time", async () => {
    const lanes = createStoreLaneQueue({ pollIntervalMs: 1 });
    const started: string[] = [];
    let release!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });

    const both = Promise.all([
      lanes.run("store-a", async () => { started.push("a"); await hold; }),
      lanes.run("store-b", async () => { started.push("b"); await hold; }),
    ]);

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(started.sort()).toEqual(["a", "b"]);
    release();
    await both;
  });

  test("releases a store lane when an action rejects", async () => {
    const lanes = createStoreLaneQueue({ pollIntervalMs: 1 });
    const rejected = lanes.run("store-a", async () => {
      throw new Error("store A page crashed");
    });
    const next = lanes.run("store-a", async () => "continued");

    await expect(rejected).rejects.toThrow("store A page crashed");
    await expect(next).resolves.toBe("continued");
  });

  test("refuses new actions and waits for admitted ones while the provider switches", async () => {
    const lanes = createStoreLaneQueue({ pollIntervalMs: 1 });
    let release!: () => void;
    const running = new Promise<void>((resolve) => { release = resolve; });
    let queuedStarted = false;

    const active = lanes.run("store-a", async () => { await running; });
    const queued = lanes.run("store-a", async () => { queuedStarted = true; });
    lanes.beginProviderSwitch();
    const switchWait = lanes.waitForAdmitted();
    await expect(lanes.run("store-b", async () => "nope")).rejects.toMatchObject({
      code: "browser_provider_busy",
    });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(queuedStarted).toBe(false);
    release();
    await switchWait;
    // 排队的动作算作已接纳，切换必须等它结束。
    expect(queuedStarted).toBe(true);
    await Promise.all([active, queued]);
    lanes.endProviderSwitch();
    await expect(lanes.run("store-b", async () => "ok")).resolves.toBe("ok");
  });
});
