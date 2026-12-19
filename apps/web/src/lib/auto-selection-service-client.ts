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
  candidates: AutoSelectionCandidateRecord[];
  strategyPacks: StrategyPackSummary[];
}> {
  try {
    const [kwRes, runsRes, candRes, packsRes] = await Promise.all([
      selectionServiceFetch("/v1/auto-selection/keywords?category=women_shoes"),
      selectionServiceFetch("/v1/auto-selection/runs?limit=15"),
      selectionServiceFetch("/v1/auto-selection/candidates?limit=60"),
      selectionServiceFetch("/v2/radar/strategy-packs").catch(() => null),
    ]);
    if (!kwRes.ok || !runsRes.ok || !candRes.ok) {
      throw new Error("Auto selection endpoints unavailable.");
    }
    const [keywords, runsBody, candBody, packsBody] = await Promise.all([
      kwRes.json() as Promise<AutoSelectionKeywordsOverview>,
      runsRes.json() as Promise<{ items?: AutoSelectionRunRecord[] }>,
      candRes.json() as Promise<{ items?: AutoSelectionCandidateRecord[] }>,
      packsRes && packsRes.ok
        ? packsRes.json() as Promise<{ items?: Array<{ id: string; config?: StrategyPackSummary }> }>
        : Promise.resolve({ items: [] }),
    ]);
    const strategyPacks = Array.isArray(packsBody.items)
      ? packsBody.items
          .map((entry) => entry.config ?? (entry as unknown as StrategyPackSummary))
          .filter((pack): pack is StrategyPackSummary => Boolean(pack && typeof pack.id === "string" && typeof pack.categoryCode === "string"))
      : [];
    return {
      available: true,
      keywords,
      runs: Array.isArray(runsBody.items) ? runsBody.items : [],
      candidates: Array.isArray(candBody.items) ? candBody.items : [],
      strategyPacks,
    };
  } catch {
    return {
      available: false,
      keywords: { latestSnapshot: null, localCsvSnapshot: null },
      runs: [],
      candidates: [],
      strategyPacks: [],
    };
  }
}
