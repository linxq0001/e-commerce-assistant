import { StoreRequestError } from "./stores.js";

export interface StoreLaneQueueOptions {
  /** Provider 切换等待已接纳动作排空的最长时间。 */
  waitTimeoutMs?: number;
  pollIntervalMs?: number;
}

export interface StoreLaneQueue {
  /** 在目标店铺的通道里按 FIFO 执行一个浏览器动作；不同店铺互不阻塞。 */
  run<T>(storeId: string, action: () => Promise<T>): Promise<T>;
  /** 抬起 provider 切换准入屏障；屏障期间到达的新动作立即得到 provider-busy。 */
  beginProviderSwitch(): void;
  endProviderSwitch(): void;
  /** 等待已接纳（运行中或排队中）的动作全部结束。 */
  waitForAdmitted(): Promise<void>;
}

/**
 * 每个应用店铺一条 FIFO 通道。动作在等待通道前就计入“已接纳”，
 * 因此 provider 切换既能等到运行中的动作，也能等到已经排队的动作。
 * 通道在最后一个动作结束后立即释放，长时间运行的服务不会保留空闲对象。
 */
export function createStoreLaneQueue(options: StoreLaneQueueOptions = {}): StoreLaneQueue {
  const waitTimeoutMs = options.waitTimeoutMs
    ?? Number(process.env.STORE_BROWSER_SWITCH_WAIT_MS ?? 120_000);
  const pollIntervalMs = options.pollIntervalMs ?? 50;
  let admitted = 0;
  let switching = false;
  const lanes = new Map<string, Promise<unknown>>();

  return {
    async run<T>(storeId: string, action: () => Promise<T>): Promise<T> {
      if (switching) {
        throw new StoreRequestError(
          "browser_provider_busy",
          "The browser provider is switching.",
          409,
        );
      }
      admitted += 1;
      // 前一个动作失败不能拖垮同一店铺后面的动作，所以先吞掉它的拒绝再排下一次。
      const previous = (lanes.get(storeId) ?? Promise.resolve()).catch(() => undefined);
      const current = previous.then(() => action());
      lanes.set(storeId, current);
      try {
        return await current;
      } finally {
        admitted -= 1;
        if (lanes.get(storeId) === current) lanes.delete(storeId);
      }
    },
    beginProviderSwitch() {
      if (switching) {
        throw new StoreRequestError(
          "browser_provider_busy",
          "The browser provider is already switching.",
          409,
        );
      }
      switching = true;
    },
    endProviderSwitch() {
      switching = false;
    },
    async waitForAdmitted() {
      const deadline = Date.now() + Math.max(0, waitTimeoutMs);
      while (admitted > 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, Math.max(0, pollIntervalMs)));
      }
      if (admitted > 0) {
        throw new StoreRequestError(
          "browser_provider_busy",
          "Timed out waiting for browser work to finish.",
          409,
        );
      }
    },
  };
}
