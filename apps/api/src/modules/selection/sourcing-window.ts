import type { SelectionVlmReviewer } from "./auto-selection-vlm.js";
import { CollectionDiscoveryAuthError, CollectionProfileBusyError, type SelectionCollectionPort } from "./ports.js";

type Enrich = NonNullable<SelectionCollectionPort["enrich1688Suppliers"]>;
type DetailRequest = {
  input: Parameters<Enrich>[0];
  result: PromiseWithResolvers<Awaited<ReturnType<Enrich>>>;
};

function limitConcurrency(limit: number) {
  const waiting: Array<() => void> = [];
  let available = limit;
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (available > 0) available--;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else available++;
    }
  };
}

// A window belongs to one run, so all requests share its size template and cache policy.
export async function runSourcingWindow<T>(options: {
  candidates: T[];
  port: SelectionCollectionPort;
  reviewer: SelectionVlmReviewer | null;
  throttleMs: number;
  isActive: () => Promise<boolean>;
  process: (
    candidate: T,
    service: SelectionCollectionPort,
    reviewer: SelectionVlmReviewer | null,
    beforeCommit: () => Promise<boolean>,
  ) => Promise<void>;
}): Promise<void> {
  const { port, reviewer, candidates, isActive } = options;
  const search = limitConcurrency(1);
  const review = limitConcurrency(3);
  let searchBlocked = false;
  const limitedReviewer: SelectionVlmReviewer | null = reviewer && {
    model: reviewer.model,
    compare: (input) => review(async () => {
      if (!await isActive()) return { status: "skipped_disabled" as const };
      return reviewer.compare(input);
    }),
  };
  let remaining = candidates.length;
  let pending: DetailRequest[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = async () => {
    clearTimeout(timer);
    timer = undefined;
    const requests = pending;
    pending = [];
    if (!requests.length) return;
    try {
      const suppliers = requests.flatMap(({ input }) => input.candidates);
      // Miaoshou deduplicates collectLinks and returns one outcome per original position.
      const response = await isActive()
        ? await port.enrich1688Suppliers!({ ...requests[0]!.input, candidates: suppliers })
        : { items: suppliers, warnings: [] };
      if (response.items.some((item) => item.detailAuthBlocked)) searchBlocked = true;
      const byId = new Map(response.items.map((item) => [item.productId, item]));
      let offset = 0;
      for (const { input, result } of requests) {
        const items = input.candidates.map((supplier) => {
          const item = response.items[offset++];
          return item?.productId === supplier.productId ? item : byId.get(supplier.productId) ?? supplier;
        });
        result.resolve({ items, warnings: response.warnings });
      }
    } catch (error) {
      if (error instanceof CollectionDiscoveryAuthError) searchBlocked = true;
      for (const { result } of requests) result.reject(error);
    }
  };

  // Preserve candidate order for supplier ownership, progress and consecutive error counts.
  let previous = Promise.resolve();
  const jobs = candidates.map(async (candidate) => {
    const turn = previous;
    const done = Promise.withResolvers<void>();
    previous = done.promise;
    let ready = false;
    const markReady = () => {
      if (ready) return;
      ready = true;
      remaining--;
      if (remaining === 0 || pending.reduce((n, req) => n + req.input.candidates.length, 0) >= 20) {
        void flush();
      }
    };
    const service: SelectionCollectionPort = {
      ...port,
      search1688ByImage: (input) => search(async () => {
        if (searchBlocked) throw new CollectionProfileBusyError("1688", "搜图队列已暂停");
        if (options.throttleMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, options.throttleMs));
        }
        if (searchBlocked || !await isActive()) {
          searchBlocked = true;
          throw new CollectionProfileBusyError("1688", "搜图队列已暂停");
        }
        try {
          const matches = await port.search1688ByImage!(input);
          if (matches.some((item) => item.detailAuthBlocked)) searchBlocked = true;
          return matches;
        } catch (error) {
          if (error instanceof CollectionDiscoveryAuthError || error instanceof CollectionProfileBusyError) {
            searchBlocked = true;
          }
          throw error;
        }
      }),
    };
    if (port.enrich1688Suppliers) {
      service.enrich1688Suppliers = (input) => {
        const result = Promise.withResolvers<Awaited<ReturnType<Enrich>>>();
        pending.push({ input, result });
        timer ??= setTimeout(() => void flush(), 30_000);
        markReady();
        return result.promise;
      };
    }
    const beforeCommit = async () => {
      markReady();
      await turn;
      return isActive();
    };
    try {
      await options.process(candidate, service, limitedReviewer, beforeCommit);
    } finally {
      markReady();
      await turn;
      done.resolve();
    }
  });
  const results = await Promise.allSettled(jobs);
  for (const result of results) {
    if (result.status === "rejected") throw result.reason;
  }
}
