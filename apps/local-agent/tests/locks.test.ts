import { describe, expect, test } from "vitest";
import { KeyedMutex } from "../src/locks.js";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("KeyedMutex", () => {
  test("serializes concurrent work sharing the same profile key", async () => {
    const mutex = new KeyedMutex();
    const events: string[] = [];

    const first = mutex.runExclusive("profile:collection:1688", async () => {
      events.push("first:start");
      await delay(30);
      events.push("first:end");
      return "a";
    });

    const second = mutex.runExclusive("profile:collection:1688", async () => {
      events.push("second:start");
      await delay(10);
      events.push("second:end");
      return "b";
    });

    const results = await Promise.all([first, second]);
    expect(results).toEqual(["a", "b"]);
    expect(events).toEqual(["first:start", "first:end", "second:start", "second:end"]);
    expect(mutex.activeKeys()).toEqual([]);
  });

  test("allows distinct keys to execute concurrently and releases on error", async () => {
    const mutex = new KeyedMutex();
    const started: string[] = [];

    const taskA = mutex.runExclusive("store:ziniao:s1", async () => {
      started.push("s1");
      await delay(25);
      throw new Error("boom");
    });

    const taskB = mutex.runExclusive("store:ziniao:s2", async () => {
      started.push("s2");
      return "ok";
    });

    const [resA, resB] = await Promise.allSettled([taskA, taskB]);
    expect(resA.status).toBe("rejected");
    expect(resB).toEqual({ status: "fulfilled", value: "ok" });
    expect(started).toEqual(["s1", "s2"]);

    const afterError = await mutex.runExclusive("store:ziniao:s1", async () => "recovered");
    expect(afterError).toBe("recovered");
    expect(mutex.activeKeys()).toEqual([]);
  });
});
