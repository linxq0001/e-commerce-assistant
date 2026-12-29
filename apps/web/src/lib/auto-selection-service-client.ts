import "server-only";
import { selectionServiceFetch } from "@/lib/selection-service-client";
import type {
  AutoSelectionCandidateRecord,
  AutoSelectionKeywordsOverview,
  AutoSelectionRunRecord,
  StrategyPackSummary,
} from "@/lib/auto-selection-types";

export async function proxySelectionResponse(path: string, init?: RequestInit): Promise<Response> {
  try {
    const response = await selectionServiceFetch(path, init);
    return new Response(await response.text(), {
      status: response.status,
      headers: {
        "content-type": response.headers.get("content-type") ?? "application/json",
      },
    });
  } catch {
    return Response.json(
      { code: "selection_service_unavailable", detail: "选品服务当前不可用。" },
      { status: 503 },
    );
  }
}

export async function loadAutoSelectionInitialData(): Promise<{
  available: boolean;
  keywords: AutoSelectionKeywordsOverview;
  runs: AutoSelectionRunRecord[];
  runsTotal: number;
  runsHasMore: boolean;
  candidates: AutoSelectionCandidateRecord[];
  strategyPacks: StrategyPackSummary[];
}> {
  try {
    const [kwRes, runsRes, packsRes] = await Promise.all([
      selectionServiceFetch("/v1/auto-selection/keywords?category=women_shoes"),
      selectionServiceFetch("/v1/auto-selection/runs?limit=20"),
      selectionServiceFetch("/v2/radar/strategy-packs").catch(() => null),
    ]);
    if (!kwRes.ok || !runsRes.ok) {
      throw new Error("Auto selection endpoints unavailable.");
    }
    const [keywords, runsBody, packsBody] = await Promise.all([
      kwRes.json() as Promise<AutoSelectionKeywordsOverview>,
      runsRes.json() as Promise<{ items?: AutoSelectionRunRecord[]; total?: number; hasMore?: boolean }>,
      packsRes && packsRes.ok
        ? packsRes.json() as Promise<{ items?: Array<{ id: string; config?: StrategyPackSummary }> }>
        : Promise.resolve({ items: [] }),
    ]);
    const runs = Array.isArray(runsBody.items) ? runsBody.items : [];
    const runsTotal = typeof runsBody.total === "number" ? runsBody.total : runs.length;
    const runsHasMore = Boolean(runsBody.hasMore);
    const latestRunId = runs[0]?.runId;
    let candidates: AutoSelectionCandidateRecord[] = [];
    if (latestRunId) {
      const candRes = await selectionServiceFetch(
        `/v1/auto-selection/candidates?limit=100&runId=${encodeURIComponent(latestRunId)}`,
      );
      if (!candRes.ok) {
        throw new Error("Auto selection candidates endpoint unavailable.");
      }
      const candBody = await candRes.json() as { items?: AutoSelectionCandidateRecord[] };
      candidates = Array.isArray(candBody.items) ? candBody.items : [];
    }
    const strategyPacks = Array.isArray(packsBody.items)
      ? packsBody.items
          .map((entry) => entry.config ?? (entry as unknown as StrategyPackSummary))
          .filter((pack): pack is StrategyPackSummary => Boolean(pack && typeof pack.id === "string" && typeof pack.categoryCode === "string"))
      : [];
    return {
      available: true,
      keywords,
      runs,
      runsTotal,
      runsHasMore,
      candidates,
      strategyPacks,
    };
  } catch {
    return {
      available: false,
      keywords: { latestSnapshot: null, localCsvSnapshot: null },
      runs: [],
      runsTotal: 0,
      runsHasMore: false,
      candidates: [],
      strategyPacks: [],
    };
  }
}
